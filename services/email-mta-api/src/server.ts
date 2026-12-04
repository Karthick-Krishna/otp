import express, { type NextFunction, type Request, type Response } from 'express';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  decryptSecret,
  getAdminFirestore,
  recordAdminAlert,
  verifyInternalRequestSignature,
  type EmailDomainDoc,
  type EmailDomainSecretDoc,
} from '@otp-platform/shared';
import { verifyDomainDnsRecords } from './dns-verifier.js';
import { injectEmailToMta, MtaDeliveryError } from './mta-transport.js';

const seenNonces = new Map<string, number>();

export interface RawBodyRequest extends Request {
  rawBody?: string;
}

export function createHmacAuthMiddleware(secretProvider: () => string) {
  return (req: RawBodyRequest, res: Response, next: NextFunction): void => {
    const result = verifyInternalRequestSignature({
      method: req.method,
      path: req.originalUrl.split('?')[0],
      body: req.rawBody ?? '',
      secret: secretProvider(),
      timestampHeader: req.header('x-otp-timestamp'),
      nonceHeader: req.header('x-otp-nonce'),
      signatureHeader: req.header('x-otp-signature'),
      seenNonces,
    });

    if (!result.valid) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: result.reason });
      return;
    }
    next();
  };
}

export function computeReputationScore(stats: {
  sentCount: number;
  bounceCount: number;
  complaintCount: number;
}): number {
  if (stats.sentCount <= 0) return 100;
  const bounceRate = stats.bounceCount / stats.sentCount;
  const complaintRate = stats.complaintCount / stats.sentCount;
  const penalty = bounceRate * 400 + complaintRate * 4000;
  return Math.max(0, Math.min(100, Math.round(100 - penalty)));
}

const SendEmailSchema = z.object({
  deliveryId: z.string().min(4),
  domainId: z.string().min(4),
  orgId: z.string().min(4),
  to: z.string().email(),
  otpCode: z.string().regex(/^\d{4,8}$/),
  expiresInSeconds: z.number().int().min(30).max(3600),
  purpose: z.string().min(1).max(64).default('verification'),
  senderFirstName: z.string().max(80).optional(),
  senderLastName: z.string().max(80).optional(),
});

const VerifyDnsSchema = z.object({
  domain: z.string().min(3),
  dkimSelector: z.string().min(1),
  expectedDkimPublicKeySubstr: z.string().optional(),
  returnPathDomain: z.string().min(3),
  dedicatedIp: z.string().optional(),
  expectedReverseDnsHost: z.string().optional(),
});

const KumoEventSchema = z.object({
  events: z.array(
    z.object({
      type: z.enum(['Delivery', 'TransientFailure', 'Bounce', 'Feedback', 'Rejection']),
      deliveryId: z.string().optional(),
      domainId: z.string().optional(),
      orgId: z.string().optional(),
      recipient: z.string().email(),
      providerMessageId: z.string().optional(),
      responseCode: z.number().int().optional(),
      reason: z.string().optional(),
      bounceClassification: z.enum(['hard', 'soft', 'complaint', 'unknown']).optional(),
      timestampIso: z.string().optional(),
    })
  ),
});

export function createEmailMtaApp() {
  const app = express();
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf.toString('utf8');
      },
    })
  );

  app.get('/healthz', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'email-mta-api',
      mtaMode: process.env.MTA_MODE || 'kumomta',
      timestamp: new Date().toISOString(),
    });
  });

  const authMiddleware = createHmacAuthMiddleware(
    () => process.env.INTERNAL_API_HMAC_SECRET || ''
  );

  app.post('/internal/email/domains/verify-dns', authMiddleware, async (req, res) => {
    const parsed = VerifyDnsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }

    const result = await verifyDomainDnsRecords(parsed.data);
    res.json(result);
  });

  app.post('/internal/email/send', authMiddleware, async (req, res) => {
    const parsed = SendEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }

    const input = parsed.data;
    const db = getAdminFirestore();

    // Check suppression list (hard bounces & spam complaints)
    const suppressionId = `${input.orgId}_${input.to.trim().toLowerCase()}`;
    const suppSnap = await db.collection('emailSuppressions').doc(suppressionId).get();
    if (suppSnap.exists) {
      res.status(422).json({
        error: 'RECIPIENT_SUPPRESSED',
        retryable: false,
        message: 'Recipient email is suppressed due to prior hard bounce or complaint',
      });
      return;
    }

    let fromAddress = process.env.DEFAULT_FROM_EMAIL || `noreply@${process.env.MTA_HOSTNAME || 'auth.example.com'}`;
    let fromName =
      [input.senderFirstName, input.senderLastName].filter(Boolean).join(' ').trim() ||
      'Security Verification';
    let returnPath = `bounces+${input.deliveryId}@${process.env.MTA_RETURN_PATH_DOMAIN || 'bounce.auth.example.com'}`;
    let dkimSelector = process.env.DEFAULT_DKIM_SELECTOR || 's1';
    let dkimDomain = process.env.DEFAULT_DKIM_DOMAIN || 'auth.example.com';
    let dkimPrivateKeyPem = '';
    let dedicatedIpPool = 'otp-transactional';

    if (input.domainId !== 'default') {
      const [domainSnap, secretSnap] = await Promise.all([
        db.collection('emailDomains').doc(input.domainId).get(),
        db.collection('emailDomainSecrets').doc(input.domainId).get(),
      ]);

      if (!domainSnap.exists) {
        res.status(404).json({ error: 'EMAIL_DOMAIN_NOT_FOUND', retryable: false });
        return;
      }

      const domain = domainSnap.data() as EmailDomainDoc;
      const customSmtpReady = domain.mode === 'custom_smtp' && Boolean(domain.smtpVerified);
      if (domain.verificationStatus !== 'verified' && !customSmtpReady) {
        res.status(422).json({
          error: 'EMAIL_DOMAIN_UNVERIFIED',
          retryable: false,
          message: `Domain ${domain.domain} is not verified`,
        });
        return;
      }

      fromAddress = domain.fromAddress;
      fromName =
        [input.senderFirstName ?? domain.senderFirstName, input.senderLastName ?? domain.senderLastName]
          .filter(Boolean)
          .join(' ')
          .trim() || domain.fromName;
      returnPath = `bounces+${input.deliveryId}@${domain.returnPathDomain}`;
      dkimSelector = domain.dkimSelector;
      dkimDomain = domain.domain;

      if (secretSnap.exists) {
        const secretDoc = secretSnap.data() as EmailDomainSecretDoc;
        dedicatedIpPool = secretDoc.dedicatedIpPool || dedicatedIpPool;
        if (secretDoc.dkimPrivateKeyEncrypted && process.env.ENCRYPTION_MASTER_KEY) {
          dkimPrivateKeyPem = decryptSecret(
            secretDoc.dkimPrivateKeyEncrypted,
            process.env.ENCRYPTION_MASTER_KEY
          );
        }
      }
    }

    const minutes = Math.max(1, Math.round(input.expiresInSeconds / 60));
    const subject = `Your ${input.purpose} verification code: ${input.otpCode}`;
    const textBody = [
      `Your verification code is: ${input.otpCode}`,
      '',
      `This code expires in ${minutes} minute(s). Do not share it with anyone.`,
      `Reference ID: ${input.deliveryId}`,
    ].join('\n');
    const htmlBody = `<!doctype html>
<html lang="en">
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; padding: 24px;">
    <h1 style="font-size: 20px; margin-bottom: 12px;">Verification code</h1>
    <p style="font-size: 15px; line-height: 1.5;">Use the one-time code below to complete your ${input.purpose.replace(/[<>&"]/g, '')}:</p>
    <p style="font-size: 32px; font-weight: 700; letter-spacing: 6px; margin: 20px 0; color: #1d4ed8;">${input.otpCode}</p>
    <p style="font-size: 13px; color: #475569;">Expires in ${minutes} minute(s). Reference: ${input.deliveryId}</p>
  </body>
</html>`;

    try {
      const result = await injectEmailToMta({
        deliveryId: input.deliveryId,
        domainId: input.domainId,
        orgId: input.orgId,
        fromAddress,
        fromName,
        returnPath,
        to: input.to,
        subject,
        textBody,
        htmlBody,
        dkimSelector,
        dkimDomain,
        dkimPrivateKeyPem,
        dedicatedIpPool,
      });

      res.json(result);
    } catch (err) {
      if (err instanceof MtaDeliveryError) {
        if (!err.retryable || err.code === 'KUMOMTA_UNREACHABLE') {
          await recordAdminAlert(db, {
            category: 'mta_health',
            severity: err.code === 'KUMOMTA_UNREACHABLE' ? 'critical' : 'warning',
            service: 'email-mta-api',
            orgId: input.orgId,
            deliveryId: input.deliveryId,
            message: err.message,
            metadata: { code: err.code },
          }).catch(() => undefined);
        }
        res.status(err.retryable ? 503 : 422).json({
          error: err.code,
          retryable: err.retryable,
          message: err.message,
        });
        return;
      }
      res.status(500).json({ error: 'INTERNAL_MTA_ERROR', retryable: true, message: (err as Error).message });
    }
  });

  app.post('/internal/email/webhooks/kumo', authMiddleware, async (req, res) => {
    const parsed = KumoEventSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }

    const db = getAdminFirestore();
    const nowTs = Timestamp.now();

    for (const evt of parsed.data.events) {
      if (evt.deliveryId) {
        const dlvRef = db.collection('deliveryRecords').doc(evt.deliveryId);
        if (evt.type === 'Delivery') {
          await dlvRef.update({
            status: 'delivered',
            deliveredAt: nowTs,
            updatedAt: nowTs,
          }).catch(() => undefined);
        } else if (evt.type === 'Bounce' || evt.type === 'Rejection') {
          await dlvRef.update({
            status: 'bounced',
            errorCode: evt.responseCode ? `SMTP_${evt.responseCode}` : 'MTA_BOUNCE',
            errorMessage: evt.reason ?? 'Message bounced',
            updatedAt: nowTs,
          }).catch(() => undefined);
        } else if (evt.type === 'Feedback') {
          await dlvRef.update({
            status: 'complained',
            errorCode: 'FBL_COMPLAINT',
            errorMessage: evt.reason ?? 'Recipient marked message as spam',
            updatedAt: nowTs,
          }).catch(() => undefined);
        }
      }

      if (evt.orgId && (evt.bounceClassification === 'hard' || evt.type === 'Feedback')) {
        const suppId = `${evt.orgId}_${evt.recipient.trim().toLowerCase()}`;
        await db.collection('emailSuppressions').doc(suppId).set({
          id: suppId,
          orgId: evt.orgId,
          email: evt.recipient.trim().toLowerCase(),
          reason: evt.type === 'Feedback' ? 'complaint' : 'hard_bounce',
          details: evt.reason ?? '',
          createdAt: nowTs,
        });
      }

      if (evt.domainId) {
        const domRef = db.collection('emailDomains').doc(evt.domainId);
        await db.runTransaction(async (tx) => {
          const domSnap = await tx.get(domRef);
          if (!domSnap.exists) return;
          const dom = domSnap.data() as EmailDomainDoc;
          const nextStats = {
            sentCount: dom.reputation.sentCount,
            deliveredCount: dom.reputation.deliveredCount + (evt.type === 'Delivery' ? 1 : 0),
            bounceCount: dom.reputation.bounceCount + (evt.type === 'Bounce' || evt.type === 'Rejection' ? 1 : 0),
            complaintCount: dom.reputation.complaintCount + (evt.type === 'Feedback' ? 1 : 0),
          };
          const score = computeReputationScore(nextStats);
          tx.update(domRef, {
            reputation: { ...nextStats, reputationScore: score },
            updatedAt: nowTs,
          });
        }).catch(() => undefined);
      }

      if (evt.orgId && (evt.type === 'Delivery' || evt.type === 'Bounce' || evt.type === 'Feedback')) {
        const dateKey = new Date().toISOString().slice(0, 10);
        const field =
          evt.type === 'Delivery'
            ? 'emailDelivered'
            : evt.type === 'Feedback'
              ? 'emailComplained'
              : 'emailBounced';
        await db
          .collection('usageAnalytics')
          .doc(`${evt.orgId}_${dateKey}`)
          .set(
            {
              id: `${evt.orgId}_${dateKey}`,
              orgId: evt.orgId,
              date: dateKey,
              [field]: FieldValue.increment(1),
              updatedAt: nowTs,
            },
            { merge: true }
          )
          .catch(() => undefined);
      }
    }

    res.json({ processed: parsed.data.events.length });
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || '4100');
  const app = createEmailMtaApp();
  app.listen(port, () => {
    console.log(JSON.stringify({ level: 'info', service: 'email-mta-api', msg: `Listening on :${port}` }));
  });
}
