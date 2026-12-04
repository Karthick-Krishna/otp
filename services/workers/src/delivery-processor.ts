import { randomUUID } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  recordAdminAlert,
  signInternalRequest,
  type DeliveryAttemptLog,
  type DeliveryRecordDoc,
  type EmailDeliveryJob,
  type EmailDomainDoc,
  type ProjectDoc,
  type SmsDeliveryJob,
  type SmsSenderDoc,
} from '@otp-platform/shared';

export interface SignedDispatchDeps {
  db: Firestore;
  emailMtaApiUrl: string;
  smsGatewayApiUrl: string;
  internalHmacSecret: string;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}

interface InternalGatewayResponse {
  accepted?: boolean;
  messageId?: string;
  route?: string;
  error?: string;
  retryable?: boolean;
  message?: string;
}

const LOCK_LEASE_MS = 45_000;

async function acquireDeliveryLease(
  db: Firestore,
  deliveryId: string,
  lockId: string,
  nowMs: number
): Promise<{ acquired: boolean; reason?: string; attemptNumber: number }> {
  const ref = db.collection('deliveryRecords').doc(deliveryId);
  const nowTs = Timestamp.fromMillis(nowMs);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      return { acquired: false, reason: 'DELIVERY_RECORD_NOT_FOUND', attemptNumber: 0 };
    }
    const rec = snap.data() as DeliveryRecordDoc;

    if (rec.status === 'sent' || rec.status === 'delivered') {
      return { acquired: false, reason: `ALREADY_${rec.status.toUpperCase()}`, attemptNumber: rec.attempts };
    }

    if (
      rec.status === 'processing' &&
      rec.processingLockId &&
      nowMs - rec.updatedAt.toMillis() < LOCK_LEASE_MS
    ) {
      return { acquired: false, reason: 'LOCK_HELD_BY_OTHER_WORKER', attemptNumber: rec.attempts };
    }

    const nextAttempt = (rec.attempts ?? 0) + 1;
    tx.update(ref, {
      status: 'processing',
      processingLockId: lockId,
      attempts: nextAttempt,
      updatedAt: nowTs,
    });

    return { acquired: true, attemptNumber: nextAttempt };
  });
}

async function callSignedInternalEndpoint(params: {
  baseUrl: string;
  path: string;
  payload: unknown;
  secret: string;
  fetchFn: typeof fetch;
}): Promise<{ ok: boolean; status: number; data: InternalGatewayResponse }> {
  const body = JSON.stringify(params.payload);
  const headers = signInternalRequest({
    method: 'POST',
    path: params.path,
    body,
    secret: params.secret,
  });

  const url = `${params.baseUrl.replace(/\/$/, '')}${params.path}`;
  const resp = await params.fetchFn(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body,
    signal: AbortSignal.timeout(12_000),
  });

  let data: InternalGatewayResponse = {};
  try {
    data = (await resp.json()) as InternalGatewayResponse;
  } catch {
    data = { error: `HTTP_${resp.status}`, retryable: resp.status >= 500, message: resp.statusText };
  }
  return { ok: resp.ok, status: resp.status, data };
}

export async function processEmailDeliveryJob(
  jobData: EmailDeliveryJob,
  deps: SignedDispatchDeps
): Promise<{ status: 'sent' | 'skipped'; providerMessageId?: string }> {
  const nowMs = (deps.nowMs ?? Date.now)();
  const lockId = `wrk_${randomUUID().slice(0, 12)}`;
  const lease = await acquireDeliveryLease(deps.db, jobData.deliveryId, lockId, nowMs);

  if (!lease.acquired) {
    if (lease.reason === 'LOCK_HELD_BY_OTHER_WORKER') {
      throw new Error('Concurrent delivery lock held by another worker; retry shortly');
    }
    return { status: 'skipped' };
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const dlvRef = deps.db.collection('deliveryRecords').doc(jobData.deliveryId);
  const nowTs = Timestamp.fromMillis(nowMs);

  // Validate project and domain configuration in Firestore before hitting MTA
  const projectSnap = await deps.db.collection('projects').doc(jobData.projectId).get();

  if (!projectSnap.exists || (projectSnap.data() as ProjectDoc).status !== 'active') {
    await markPermanentFailure(deps.db, jobData.deliveryId, lease.attemptNumber, 'PROJECT_INACTIVE', 'Project is missing or paused', nowMs);
    throw new UnrecoverableError('Project is missing or paused');
  }

  if (jobData.domainId !== 'default') {
    const domainSnap = await deps.db.collection('emailDomains').doc(jobData.domainId).get();
    const dom = domainSnap.exists ? (domainSnap.data() as EmailDomainDoc) : null;
    const isVerified =
      dom && (dom.verificationStatus === 'verified' || (dom.mode === 'custom_smtp' && Boolean(dom.smtpVerified)));
    if (!isVerified) {
      await markPermanentFailure(deps.db, jobData.deliveryId, lease.attemptNumber, 'DOMAIN_UNVERIFIED', 'Email domain is unverified', nowMs);
      throw new UnrecoverableError('Email domain is unverified');
    }
  }

  let response: { ok: boolean; status: number; data: InternalGatewayResponse };
  try {
    response = await callSignedInternalEndpoint({
      baseUrl: deps.emailMtaApiUrl,
      path: '/internal/email/send',
      payload: {
        deliveryId: jobData.deliveryId,
        domainId: jobData.domainId,
        orgId: jobData.orgId,
        to: jobData.recipientEmail,
        otpCode: jobData.otpCode,
        expiresInSeconds: jobData.expiresInSeconds,
        purpose: jobData.purpose,
        senderFirstName: jobData.senderFirstName,
        senderLastName: jobData.senderLastName,
      },
      secret: deps.internalHmacSecret,
      fetchFn,
    });
  } catch (err) {
    const message = (err as Error).message;
    await markTransientFailure(deps.db, jobData.deliveryId, lease.attemptNumber, 'EMAIL_MTA_NETWORK_ERROR', message, nowMs);
    await recordAdminAlert(deps.db, {
      category: 'worker_failure',
      severity: 'critical',
      service: 'otp-workers',
      orgId: jobData.orgId,
      projectId: jobData.projectId,
      deliveryId: jobData.deliveryId,
      message: `Email MTA unreachable: ${message}`,
    }).catch(() => undefined);
    throw err;
  }

  if (!response.ok) {
    const errCode = response.data.error || `MTA_HTTP_${response.status}`;
    const errMsg = response.data.message || 'Email MTA rejected delivery';
    const retryable = response.data.retryable ?? response.status >= 500;

    if (!retryable) {
      await markPermanentFailure(deps.db, jobData.deliveryId, lease.attemptNumber, errCode, errMsg, nowMs);
      throw new UnrecoverableError(`${errCode}: ${errMsg}`);
    }

    await markTransientFailure(deps.db, jobData.deliveryId, lease.attemptNumber, errCode, errMsg, nowMs);
    throw new Error(`${errCode}: ${errMsg}`);
  }

  const logEntry: DeliveryAttemptLog = {
    attempt: lease.attemptNumber,
    timestampIso: new Date(nowMs).toISOString(),
    outcome: 'success',
    providerCode: 'MTA_ACCEPTED',
  };

  await dlvRef.update({
    status: 'sent',
    processingLockId: null,
    providerMessageId: response.data.messageId || null,
    providerRoute: response.data.route || 'kumomta',
    errorCode: null,
    errorMessage: null,
    sentAt: nowTs,
    updatedAt: nowTs,
    attemptLogs: FieldValue.arrayUnion(logEntry),
  });

  const dateKey = new Date(nowMs).toISOString().slice(0, 10);
  await deps.db
    .collection('usageAnalytics')
    .doc(`${jobData.projectId}_${dateKey}`)
    .set(
      {
        id: `${jobData.projectId}_${dateKey}`,
        orgId: jobData.orgId,
        projectId: jobData.projectId,
        date: dateKey,
        emailSent: FieldValue.increment(1),
        updatedAt: nowTs,
      },
      { merge: true }
    );

  return { status: 'sent', providerMessageId: response.data.messageId };
}

export async function processSmsDeliveryJob(
  jobData: SmsDeliveryJob,
  deps: SignedDispatchDeps
): Promise<{ status: 'sent' | 'skipped'; providerMessageId?: string }> {
  const nowMs = (deps.nowMs ?? Date.now)();
  const lockId = `wrk_${randomUUID().slice(0, 12)}`;
  const lease = await acquireDeliveryLease(deps.db, jobData.deliveryId, lockId, nowMs);

  if (!lease.acquired) {
    if (lease.reason === 'LOCK_HELD_BY_OTHER_WORKER') {
      throw new Error('Concurrent delivery lock held by another worker; retry shortly');
    }
    return { status: 'skipped' };
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const dlvRef = deps.db.collection('deliveryRecords').doc(jobData.deliveryId);
  const nowTs = Timestamp.fromMillis(nowMs);

  const [projectSnap, senderSnap] = await Promise.all([
    deps.db.collection('projects').doc(jobData.projectId).get(),
    deps.db.collection('smsSenders').doc(jobData.senderConfigId).get(),
  ]);

  if (!projectSnap.exists || (projectSnap.data() as ProjectDoc).status !== 'active') {
    await markPermanentFailure(deps.db, jobData.deliveryId, lease.attemptNumber, 'PROJECT_INACTIVE', 'Project is missing or paused', nowMs);
    throw new UnrecoverableError('Project is missing or paused');
  }

  if (!senderSnap.exists || (senderSnap.data() as SmsSenderDoc).status !== 'active') {
    await markPermanentFailure(deps.db, jobData.deliveryId, lease.attemptNumber, 'SMS_SENDER_INACTIVE', 'SMS sender config is inactive', nowMs);
    throw new UnrecoverableError('SMS sender config is inactive');
  }

  let response: { ok: boolean; status: number; data: InternalGatewayResponse };
  try {
    response = await callSignedInternalEndpoint({
      baseUrl: deps.smsGatewayApiUrl,
      path: '/internal/sms/send',
      payload: {
        deliveryId: jobData.deliveryId,
        orgId: jobData.orgId,
        senderConfigId: jobData.senderConfigId,
        to: jobData.recipientPhone,
        otpCode: jobData.otpCode,
        expiresInSeconds: jobData.expiresInSeconds,
        dltTemplateId: jobData.dltTemplateId,
        purpose: jobData.purpose,
      },
      secret: deps.internalHmacSecret,
      fetchFn,
    });
  } catch (err) {
    const message = (err as Error).message;
    await markTransientFailure(deps.db, jobData.deliveryId, lease.attemptNumber, 'SMS_GATEWAY_NETWORK_ERROR', message, nowMs);
    await recordAdminAlert(deps.db, {
      category: 'worker_failure',
      severity: 'critical',
      service: 'otp-workers',
      orgId: jobData.orgId,
      projectId: jobData.projectId,
      deliveryId: jobData.deliveryId,
      message: `SMS Gateway unreachable: ${message}`,
    }).catch(() => undefined);
    throw err;
  }

  if (!response.ok) {
    const errCode = response.data.error || `SMS_HTTP_${response.status}`;
    const errMsg = response.data.message || 'SMS gateway rejected delivery';
    const retryable = response.data.retryable ?? response.status >= 500;

    if (!retryable) {
      await markPermanentFailure(deps.db, jobData.deliveryId, lease.attemptNumber, errCode, errMsg, nowMs);
      throw new UnrecoverableError(`${errCode}: ${errMsg}`);
    }

    await markTransientFailure(deps.db, jobData.deliveryId, lease.attemptNumber, errCode, errMsg, nowMs);
    throw new Error(`${errCode}: ${errMsg}`);
  }

  const logEntry: DeliveryAttemptLog = {
    attempt: lease.attemptNumber,
    timestampIso: new Date(nowMs).toISOString(),
    outcome: 'success',
    providerCode: 'SMPP_SUBMITTED',
  };

  await dlvRef.update({
    status: 'sent',
    processingLockId: null,
    providerMessageId: response.data.messageId || null,
    providerRoute: response.data.route || 'smpp',
    errorCode: null,
    errorMessage: null,
    sentAt: nowTs,
    updatedAt: nowTs,
    attemptLogs: FieldValue.arrayUnion(logEntry),
  });

  const dateKey = new Date(nowMs).toISOString().slice(0, 10);
  await deps.db
    .collection('usageAnalytics')
    .doc(`${jobData.projectId}_${dateKey}`)
    .set(
      {
        id: `${jobData.projectId}_${dateKey}`,
        orgId: jobData.orgId,
        projectId: jobData.projectId,
        date: dateKey,
        smsSent: FieldValue.increment(1),
        updatedAt: nowTs,
      },
      { merge: true }
    );

  return { status: 'sent', providerMessageId: response.data.messageId };
}

async function markTransientFailure(
  db: Firestore,
  deliveryId: string,
  attempt: number,
  errorCode: string,
  errorMessage: string,
  nowMs: number
): Promise<void> {
  const nowTs = Timestamp.fromMillis(nowMs);
  const logEntry: DeliveryAttemptLog = {
    attempt,
    timestampIso: new Date(nowMs).toISOString(),
    outcome: 'transient_error',
    providerCode: errorCode,
    message: errorMessage.slice(0, 200),
  };
  await db.collection('deliveryRecords').doc(deliveryId).update({
    status: 'queued',
    processingLockId: null,
    errorCode,
    errorMessage: errorMessage.slice(0, 240),
    updatedAt: nowTs,
    attemptLogs: FieldValue.arrayUnion(logEntry),
  });
}

async function markPermanentFailure(
  db: Firestore,
  deliveryId: string,
  attempt: number,
  errorCode: string,
  errorMessage: string,
  nowMs: number
): Promise<void> {
  const nowTs = Timestamp.fromMillis(nowMs);
  const logEntry: DeliveryAttemptLog = {
    attempt,
    timestampIso: new Date(nowMs).toISOString(),
    outcome: 'permanent_error',
    providerCode: errorCode,
    message: errorMessage.slice(0, 200),
  };
  await db.collection('deliveryRecords').doc(deliveryId).update({
    status: 'failed',
    processingLockId: null,
    errorCode,
    errorMessage: errorMessage.slice(0, 240),
    updatedAt: nowTs,
    attemptLogs: FieldValue.arrayUnion(logEntry),
  });
}
