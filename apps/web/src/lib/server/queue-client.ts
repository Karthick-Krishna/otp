import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import {
  signInternalRequest,
  type EmailDeliveryJob,
  type SmsDeliveryJob,
} from '@otp-platform/shared';

let sharedRedis: Redis | null = null;

function getRedis(): Redis | null {
  const url = process.env.REDIS_URL;
  if (!url) return null;
  if (!sharedRedis) {
    sharedRedis = new Redis(url, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: true,
    });
  }
  return sharedRedis;
}

async function sendEmailViaSmtp(
  job: EmailDeliveryJob
): Promise<{ mode: 'smtp-direct'; jobId: string; messageId: string }> {
  const host = process.env.SMTP_HOST?.trim();
  const port = Number(process.env.SMTP_PORT || '465');
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  const fromEmail = process.env.SMTP_FROM_EMAIL?.trim() || user || 'contact@coralgenz.net';
  const fromName = process.env.SMTP_FROM_NAME?.trim() || 'Coralgenz Verification';

  if (!host || !user || !pass) {
    throw new Error(
      'Neither WORKER_ENQUEUE_URL, REDIS_URL, nor SMTP_HOST/SMTP_USER/SMTP_PASS is configured'
    );
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
  });

  const expiryMinutes = Math.max(1, Math.round(job.expiresInSeconds / 60));
  const subject = `Your ${job.purpose} verification code: ${job.otpCode}`;
  const text = `Your verification code is ${job.otpCode}. It expires in ${expiryMinutes} minute(s). Do not share this code with anyone.`;
  const html = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e5e7eb; border-radius: 12px;">
    <h2 style="margin: 0 0 12px; color: #111827;">Verification Code</h2>
    <p style="margin: 0 0 20px; color: #4b5563;">Use the code below to complete your ${job.purpose}:</p>
    <div style="font-size: 32px; font-weight: 700; letter-spacing: 6px; padding: 16px; text-align: center; background: #f3f4f6; border-radius: 8px; color: #111827;">${job.otpCode}</div>
    <p style="margin: 20px 0 0; font-size: 13px; color: #6b7280;">This code expires in ${expiryMinutes} minute(s). If you did not request this, you can safely ignore this email.</p>
  </div>`;

  const info = await transporter.sendMail({
    from: `"${fromName}" <${fromEmail}>`,
    to: job.recipientEmail,
    subject,
    text,
    html,
    headers: {
      'X-OTP-Delivery-ID': job.deliveryId,
      'Auto-Submitted': 'auto-generated',
    },
  });

  return {
    mode: 'smtp-direct',
    jobId: job.deliveryId,
    messageId: info.messageId || `<${job.deliveryId}@coralgenz.net>`,
  };
}

export async function enqueueDeliveryJob(
  channel: 'email' | 'sms',
  job: EmailDeliveryJob | SmsDeliveryJob
): Promise<{ mode: 'worker-api' | 'redis-direct' | 'smtp-direct'; jobId: string; messageId?: string }> {
  const workerEnqueueUrl = process.env.WORKER_ENQUEUE_URL;
  const hmacSecret = process.env.INTERNAL_API_HMAC_SECRET || '';

  // Preferred for Vercel -> VPS: authenticated HTTPS bridge to VPS Workers
  if (workerEnqueueUrl) {
    const path = '/internal/queues/enqueue';
    const body = JSON.stringify({ channel, job });
    const headers = signInternalRequest({
      method: 'POST',
      path,
      body,
      secret: hmacSecret,
    });

    const target = `${workerEnqueueUrl.replace(/\/$/, '')}${path}`;
    const res = await fetch(target, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...headers,
      },
      body,
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Worker enqueue bridge failed (${res.status}): ${text}`);
    }
    return { mode: 'worker-api', jobId: job.deliveryId };
  }

  // Direct TLS Redis BullMQ enqueue
  const redis = getRedis();
  if (!redis) {
    if (channel === 'email') {
      return sendEmailViaSmtp(job as EmailDeliveryJob);
    }
    throw new Error('Neither WORKER_ENQUEUE_URL nor REDIS_URL is configured');
  }

  const queueName = channel === 'email' ? 'otp-email-delivery' : 'otp-sms-delivery';
  const queue = new Queue(queueName, {
    connection: redis,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 500,
      removeOnFail: 1000,
    },
  });

  try {
    await queue.add(channel === 'email' ? 'send-email-otp' : 'send-sms-otp', job, {
      jobId: job.deliveryId,
    });
    return { mode: 'redis-direct', jobId: job.deliveryId };
  } finally {
    await queue.close();
  }
}
