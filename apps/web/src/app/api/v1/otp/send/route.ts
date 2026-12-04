import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  authenticateApiKey,
  createOtpChallengeTransaction,
  getAdminFirestore,
  OtpPlatformError,
  recordAdminAlert,
} from '@otp-platform/shared';
import { dispatchEmailDirectSmtp } from '@/lib/server/direct-email';
import { enqueueDeliveryJob } from '@/lib/server/queue-client';

const SendOtpSchema = z.discriminatedUnion('channel', [
  z.object({
    channel: z.literal('email'),
    recipient: z.string().email(),
    purpose: z.string().min(1).max(64).optional(),
    emailDomainId: z.string().min(3).optional(),
    idempotencyKey: z.string().min(4).max(128).optional(),
  }),
  z.object({
    channel: z.literal('sms'),
    recipient: z.string().regex(/^\+[1-9]\d{7,14}$/, 'Phone must be E.164 format (+91...)'),
    purpose: z.string().min(1).max(64).optional(),
    smsSenderId: z.string().min(3).optional(),
    dltTemplateId: z.string().min(6).max(32).optional(),
    idempotencyKey: z.string().min(4).max(128).optional(),
  }),
]);

export async function POST(request: Request) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'MISSING_API_KEY' }, { status: 401 });
  }
  const rawKey = authHeader.slice(7).trim();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = SendOtpSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues }, { status: 400 });
  }

  const apiKeyPepper = process.env.API_KEY_HASH_PEPPER || '';
  const otpPepper = process.env.OTP_HASH_PEPPER || '';
  const db = getAdminFirestore();

  try {
    const { project } = await authenticateApiKey(db, rawKey, 'otp:send', apiKeyPepper);
    const idempotencyKey =
      request.headers.get('idempotency-key')?.trim() || parsed.data.idempotencyKey;

    const allowUnverifiedRelay =
      !process.env.WORKER_ENQUEUE_URL &&
      !process.env.REDIS_URL &&
      Boolean(process.env.SMTP_HOST || process.env.DEFAULT_SMTP_HOST);

    const txResult = await createOtpChallengeTransaction(db, {
      project,
      channel: parsed.data.channel,
      recipient: parsed.data.recipient,
      purpose: parsed.data.purpose,
      idempotencyKey,
      emailDomainId: parsed.data.channel === 'email' ? parsed.data.emailDomainId : undefined,
      allowUnverifiedRelay,
      smsSenderId: parsed.data.channel === 'sms' ? parsed.data.smsSenderId : undefined,
      dltTemplateId: parsed.data.channel === 'sms' ? parsed.data.dltTemplateId : undefined,
      otpPepper,
    });

    let deliveryState: 'queued' | 'sent' = 'queued';
    let providerRoute: string | undefined;
    let smtpResponse: string | undefined;

    if (!txResult.deduplicated) {
      const hasQueueBridge = Boolean(process.env.WORKER_ENQUEUE_URL || process.env.REDIS_URL);

      if (hasQueueBridge) {
        try {
          if (txResult.emailJob) {
            await enqueueDeliveryJob('email', txResult.emailJob);
          } else if (txResult.smsJob) {
            await enqueueDeliveryJob('sms', txResult.smsJob);
          }
        } catch (enqueueErr) {
          await db.collection('deliveryRecords').doc(txResult.deliveryId).update({
            status: 'enqueue_failed',
            errorCode: 'QUEUE_ENQUEUE_ERROR',
            errorMessage: (enqueueErr as Error).message.slice(0, 240),
            updatedAt: Timestamp.now(),
          });
          await recordAdminAlert(db, {
            category: 'worker_failure',
            severity: 'critical',
            service: 'web-api',
            orgId: project.orgId,
            projectId: project.id,
            deliveryId: txResult.deliveryId,
            message: `Failed to enqueue OTP delivery to BullMQ: ${(enqueueErr as Error).message}`,
          });
          return NextResponse.json(
            { error: 'QUEUE_UNAVAILABLE', message: 'Delivery queue temporarily unavailable' },
            { status: 503 }
          );
        }
      } else if (txResult.emailJob) {
        // Standalone deployment (e.g. Vercel without separate Redis VPS): dispatch via
        // customer's encrypted custom domain SMTP or server DEFAULT_SMTP_*
        try {
          const directRes = await dispatchEmailDirectSmtp(txResult.emailJob);
          deliveryState = 'sent';
          providerRoute = directRes.route;
          smtpResponse = directRes.smtpResponse;
        } catch (smtpErr) {
          const msg = (smtpErr as Error).message;
          await db.collection('deliveryRecords').doc(txResult.deliveryId).update({
            status: 'failed',
            errorCode: 'EMAIL_TRANSPORT_ERROR',
            errorMessage: msg.slice(0, 240),
            updatedAt: Timestamp.now(),
          });
          return NextResponse.json(
            { error: 'EMAIL_TRANSPORT_UNAVAILABLE', message: msg },
            { status: 422 }
          );
        }
      } else {
        await db.collection('deliveryRecords').doc(txResult.deliveryId).update({
          status: 'enqueue_failed',
          errorCode: 'SMS_QUEUE_UNCONFIGURED',
          errorMessage: 'Configure WORKER_ENQUEUE_URL or REDIS_URL to dispatch SMS via SMPP gateway',
          updatedAt: Timestamp.now(),
        });
        return NextResponse.json(
          {
            error: 'SMS_QUEUE_UNAVAILABLE',
            message: 'Configure WORKER_ENQUEUE_URL or REDIS_URL to dispatch SMS via your SMPP Gateway VPS',
          },
          { status: 503 }
        );
      }
    }

    const senderName = txResult.emailJob
      ? [txResult.emailJob.senderFirstName, txResult.emailJob.senderLastName].filter(Boolean).join(' ').trim()
      : undefined;

    return NextResponse.json(
      {
        challengeId: txResult.challengeId,
        deliveryId: txResult.deliveryId,
        channel: txResult.channel,
        recipientMasked: txResult.recipientMasked,
        expiresAt: txResult.expiresAtIso,
        expiresInSeconds: txResult.expiresInSeconds,
        deduplicated: txResult.deduplicated,
        status: deliveryState,
        ...(senderName ? { senderName } : {}),
        ...(providerRoute ? { route: providerRoute } : {}),
        ...(smtpResponse ? { smtpResponse } : {}),
      },
      { status: txResult.deduplicated ? 200 : deliveryState === 'sent' ? 200 : 202 }
    );
  } catch (err) {
    if (err instanceof OtpPlatformError) {
      return NextResponse.json({ error: err.code, message: err.message }, { status: err.statusCode });
    }
    return NextResponse.json({ error: 'INTERNAL_ERROR', message: (err as Error).message }, { status: 500 });
  }
}
