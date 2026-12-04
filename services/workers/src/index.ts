import express, { type Request, type Response } from 'express';
import { Worker, type Job } from 'bullmq';
import {
  getAdminFirestore,
  recordAdminAlert,
  verifyInternalRequestSignature,
  type EmailDeliveryJob,
  type SmsDeliveryJob,
} from '@otp-platform/shared';
import { createQueues, createRedisConnection, QUEUE_NAMES, type DlqJobPayload } from './queues.js';
import { processEmailDeliveryJob, processSmsDeliveryJob } from './delivery-processor.js';

const redisConnection = createRedisConnection();
const { emailQueue, smsQueue, dlqQueue } = createQueues(redisConnection);
const db = getAdminFirestore();
const seenNonces = new Map<string, number>();

interface RawBodyRequest extends Request {
  rawBody?: string;
}

const dispatchDeps = {
  db,
  emailMtaApiUrl: process.env.EMAIL_MTA_API_URL || 'https://mta-internal.example.com',
  smsGatewayApiUrl: process.env.SMS_GATEWAY_API_URL || 'https://sms-internal.example.com',
  internalHmacSecret: process.env.INTERNAL_API_HMAC_SECRET || '',
};

const concurrency = Number(process.env.WORKER_CONCURRENCY || '10');

const emailWorker = new Worker<EmailDeliveryJob>(
  QUEUE_NAMES.EMAIL,
  async (job: Job<EmailDeliveryJob>) => processEmailDeliveryJob(job.data, dispatchDeps),
  { connection: createRedisConnection(), concurrency }
);

const smsWorker = new Worker<SmsDeliveryJob>(
  QUEUE_NAMES.SMS,
  async (job: Job<SmsDeliveryJob>) => processSmsDeliveryJob(job.data, dispatchDeps),
  { connection: createRedisConnection(), concurrency }
);

async function handleExhaustedJob(
  channel: 'email' | 'sms',
  job: Job<EmailDeliveryJob | SmsDeliveryJob> | undefined,
  err: Error
) {
  if (!job) return;
  const isFinal = job.attemptsMade >= (job.opts.attempts ?? 1);
  if (!isFinal) return;

  const payload: DlqJobPayload = {
    channel,
    deliveryId: job.data.deliveryId,
    orgId: job.data.orgId,
    projectId: job.data.projectId,
    errorCode: 'MAX_RETRIES_EXHAUSTED',
    errorMessage: err.message.slice(0, 240),
    failedAtIso: new Date().toISOString(),
  };

  await dlqQueue.add('dead-letter', payload, { jobId: `dlq_${job.data.deliveryId}` }).catch(() => undefined);
  await db
    .collection('deliveryRecords')
    .doc(job.data.deliveryId)
    .update({
      status: 'failed',
      processingLockId: null,
      errorCode: 'MAX_RETRIES_EXHAUSTED',
      errorMessage: err.message.slice(0, 240),
    })
    .catch(() => undefined);

  await recordAdminAlert(db, {
    category: 'dlq_exhausted',
    severity: 'critical',
    service: 'otp-workers',
    orgId: job.data.orgId,
    projectId: job.data.projectId,
    deliveryId: job.data.deliveryId,
    message: `${channel.toUpperCase()} delivery moved to DLQ after ${job.attemptsMade} attempts: ${err.message}`,
  }).catch(() => undefined);
}

emailWorker.on('failed', (job, err) => {
  void handleExhaustedJob('email', job, err);
});

smsWorker.on('failed', (job, err) => {
  void handleExhaustedJob('sms', job, err);
});

const dlqWorker = new Worker<DlqJobPayload>(
  QUEUE_NAMES.DLQ,
  async (job) => {
    console.error(JSON.stringify({ level: 'error', service: 'otp-workers', queue: 'dlq', ...job.data }));
  },
  { connection: createRedisConnection(), concurrency: 2 }
);

const healthApp = express();
healthApp.use(
  express.json({
    limit: '256kb',
    verify: (req, _res, buf) => {
      (req as RawBodyRequest).rawBody = buf.toString('utf8');
    },
  })
);

healthApp.post('/internal/queues/enqueue', async (req: RawBodyRequest, res: Response) => {
  const auth = verifyInternalRequestSignature({
    method: req.method,
    path: req.originalUrl.split('?')[0],
    body: req.rawBody ?? '',
    secret: process.env.INTERNAL_API_HMAC_SECRET || '',
    timestampHeader: req.header('x-otp-timestamp'),
    nonceHeader: req.header('x-otp-nonce'),
    signatureHeader: req.header('x-otp-signature'),
    seenNonces,
  });

  if (!auth.valid) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: auth.reason });
    return;
  }

  const body = req.body as {
    channel?: 'email' | 'sms';
    job?: EmailDeliveryJob | SmsDeliveryJob;
  };

  if (body.channel === 'email' && body.job) {
    const job = body.job as EmailDeliveryJob;
    await emailQueue.add('send-email-otp', job, { jobId: job.deliveryId });
    res.json({ enqueued: true, queue: QUEUE_NAMES.EMAIL, jobId: job.deliveryId });
    return;
  }

  if (body.channel === 'sms' && body.job) {
    const job = body.job as SmsDeliveryJob;
    await smsQueue.add('send-sms-otp', job, { jobId: job.deliveryId });
    res.json({ enqueued: true, queue: QUEUE_NAMES.SMS, jobId: job.deliveryId });
    return;
  }

  res.status(400).json({ error: 'INVALID_ENQUEUE_PAYLOAD' });
});

healthApp.get('/healthz', async (_req, res) => {
  try {
    const pong = await redisConnection.ping();
    res.json({
      status: pong === 'PONG' ? 'ok' : 'degraded',
      service: 'otp-workers',
      redis: pong,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(503).json({
      status: 'error',
      service: 'otp-workers',
      error: (err as Error).message,
    });
  }
});

const port = Number(process.env.PORT || '4300');
const healthServer = healthApp.listen(port, () => {
  console.log(JSON.stringify({ level: 'info', service: 'otp-workers', msg: `Workers & health server running on :${port}` }));
});

async function shutdown() {
  await Promise.all([emailWorker.close(), smsWorker.close(), dlqWorker.close()]);
  await redisConnection.quit();
  healthServer.close(() => process.exit(0));
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
