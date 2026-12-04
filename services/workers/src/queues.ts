import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { EmailDeliveryJob, SmsDeliveryJob } from '@otp-platform/shared';

export const QUEUE_NAMES = {
  EMAIL: 'otp-email-delivery',
  SMS: 'otp-sms-delivery',
  DLQ: 'delivery-dlq',
} as const;

export function createRedisConnection(): Redis {
  const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
}

export interface DlqJobPayload {
  channel: 'email' | 'sms';
  deliveryId: string;
  orgId: string;
  projectId: string;
  errorCode: string;
  errorMessage: string;
  failedAtIso: string;
}

export function createQueues(connection: Redis) {
  const defaultJobOptions = {
    attempts: 5,
    backoff: {
      type: 'exponential' as const,
      delay: 2000,
    },
    removeOnComplete: 500,
    removeOnFail: 1000,
  };

  return {
    emailQueue: new Queue<EmailDeliveryJob>(QUEUE_NAMES.EMAIL, {
      connection,
      defaultJobOptions,
    }),
    smsQueue: new Queue<SmsDeliveryJob>(QUEUE_NAMES.SMS, {
      connection,
      defaultJobOptions,
    }),
    dlqQueue: new Queue<DlqJobPayload>(QUEUE_NAMES.DLQ, {
      connection,
      defaultJobOptions: { removeOnComplete: 2000 },
    }),
  };
}
