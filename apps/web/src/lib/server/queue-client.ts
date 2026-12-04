import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import {
  signInternalRequest,
  type EmailDeliveryJob,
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

export async function enqueueEmailDeliveryJob(
  job: EmailDeliveryJob
): Promise<{ mode: 'worker-api' | 'redis-direct'; jobId: string }> {
  const workerEnqueueUrl = process.env.WORKER_ENQUEUE_URL;
  const hmacSecret = process.env.INTERNAL_API_HMAC_SECRET || '';

  if (workerEnqueueUrl) {
    const path = '/internal/queues/enqueue';
    const body = JSON.stringify({ channel: 'email', job });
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

  const redis = getRedis();
  if (!redis) {
    throw new Error('Neither WORKER_ENQUEUE_URL nor REDIS_URL is configured');
  }

  const queue = new Queue('otp-email-delivery', {
    connection: redis,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 500,
      removeOnFail: 1000,
    },
  });

  try {
    await queue.add('send-email-otp', job, { jobId: job.deliveryId });
    return { mode: 'redis-direct', jobId: job.deliveryId };
  } finally {
    await queue.close();
  }
}
