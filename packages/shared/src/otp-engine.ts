import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import {
  generateNumericOtp,
  hashApiKey,
  hashOtpCode,
  hashRecipient,
  maskRecipient,
  verifyOtpCodeHash,
} from './crypto.js';
import type {
  AdminRecordDoc,
  ApiKeyDoc,
  CustomerSettingsDoc,
  EmailDeliveryJob,
  EmailDomainDoc,
  OtpChannel,
  ProjectDoc,
  SmsDeliveryJob,
  SmsSenderDoc,
} from './types.js';

export class OtpPlatformError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'OtpPlatformError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface AuthenticatedProjectContext {
  apiKey: ApiKeyDoc;
  project: ProjectDoc;
}

export async function authenticateApiKey(
  db: Firestore,
  rawKey: string,
  requiredScope: 'otp:send' | 'otp:verify',
  apiKeyPepper: string
): Promise<AuthenticatedProjectContext> {
  if (!rawKey || (!rawKey.startsWith('otp_live_') && !rawKey.startsWith('otp_test_'))) {
    throw new OtpPlatformError('INVALID_API_KEY', 'Malformed API key', 401);
  }

  const keyHash = hashApiKey(rawKey, apiKeyPepper);
  const keySnap = await db
    .collection('apiKeys')
    .where('keyHash', '==', keyHash)
    .limit(1)
    .get();

  if (keySnap.empty) {
    throw new OtpPlatformError('INVALID_API_KEY', 'API key not found', 401);
  }

  const keyDoc = keySnap.docs[0].data() as ApiKeyDoc;
  if (keyDoc.revokedAt !== null) {
    throw new OtpPlatformError('API_KEY_REVOKED', 'API key has been revoked', 401);
  }
  if (!keyDoc.scopes.includes(requiredScope)) {
    throw new OtpPlatformError('INSUFFICIENT_SCOPE', `API key lacks ${requiredScope} scope`, 403);
  }

  const projectSnap = await db.collection('projects').doc(keyDoc.projectId).get();
  if (!projectSnap.exists) {
    throw new OtpPlatformError('PROJECT_NOT_FOUND', 'Associated project does not exist', 404);
  }
  const project = projectSnap.data() as ProjectDoc;
  if (project.status !== 'active') {
    throw new OtpPlatformError('PROJECT_PAUSED', 'Project is currently paused', 403);
  }

  // Non-blocking audit update for lastUsedAt
  void db.collection('apiKeys').doc(keyDoc.id).update({
    lastUsedAt: Timestamp.now(),
  }).catch(() => undefined);

  return { apiKey: keyDoc, project };
}

export interface IssueOtpParams {
  project: ProjectDoc;
  channel: OtpChannel;
  recipient: string;
  purpose?: string;
  idempotencyKey?: string;
  emailDomainId?: string;
  allowUnverifiedRelay?: boolean;
  smsSenderId?: string;
  dltTemplateId?: string;
  otpPepper: string;
  nowMs?: number;
}

export interface IssueOtpResult {
  deduplicated: boolean;
  challengeId: string;
  deliveryId: string;
  channel: OtpChannel;
  recipientMasked: string;
  expiresAtIso: string;
  expiresInSeconds: number;
  emailJob?: EmailDeliveryJob;
  smsJob?: SmsDeliveryJob;
}

function formatUtcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function sanitizeIdPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
}

export async function createOtpChallengeTransaction(
  db: Firestore,
  params: IssueOtpParams
): Promise<IssueOtpResult> {
  const nowMs = params.nowMs ?? Date.now();
  const nowTs = Timestamp.fromMillis(nowMs);
  const { project, channel, recipient, otpPepper } = params;
  const purpose = (params.purpose || 'verification').slice(0, 64);

  const recipientHash = hashRecipient(recipient, otpPepper);
  const recipientMasked = maskRecipient(recipient, channel);
  const hourWindow = Math.floor(nowMs / 3_600_000);
  const rateLimitId = `${project.id}_${channel}_${recipientHash.slice(0, 24)}_${hourWindow}`;
  const idempotencyDocId = params.idempotencyKey
    ? `${project.id}_${sanitizeIdPart(params.idempotencyKey)}`
    : null;

  const challengeId = `chl_${randomUUID().replace(/-/g, '')}`;
  const deliveryId = `dlv_${randomUUID().replace(/-/g, '')}`;
  const expiresInSeconds = project.otpConfig.ttlSeconds;
  const expiresAtMs = nowMs + expiresInSeconds * 1000;
  const expiresAtTs = Timestamp.fromMillis(expiresAtMs);
  // Firestore TTL cleanup 24 hours after expiration
  const ttlExpireTs = Timestamp.fromMillis(expiresAtMs + 86_400_000);
  const otpCode = generateNumericOtp(project.otpConfig.codeLength);
  const otpHash = hashOtpCode(challengeId, otpCode, otpPepper);
  const dateKey = formatUtcDateKey(nowMs);
  const analyticsDocId = `${project.id}_${dateKey}`;

  return db.runTransaction(async (tx: Transaction) => {
    // 1. Idempotency check inside transaction
    if (idempotencyDocId) {
      const idemRef = db.collection('idempotencyKeys').doc(idempotencyDocId);
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists) {
        const existing = idemSnap.data() as {
          challengeId: string;
          deliveryId: string;
          expiresAtMs: number;
        };
        if (existing.expiresAtMs > nowMs) {
          return {
            deduplicated: true,
            challengeId: existing.challengeId,
            deliveryId: existing.deliveryId,
            channel,
            recipientMasked,
            expiresAtIso: new Date(existing.expiresAtMs).toISOString(),
            expiresInSeconds: Math.max(1, Math.floor((existing.expiresAtMs - nowMs) / 1000)),
          };
        }
      }
    }

    // 2. Rate limiting check inside transaction
    const rateRef = db.collection('rateLimits').doc(rateLimitId);
    const rateSnap = await tx.get(rateRef);
    const currentCount = rateSnap.exists ? ((rateSnap.data()?.count as number) ?? 0) : 0;
    if (currentCount >= project.otpConfig.rateLimitPerHour) {
      throw new OtpPlatformError(
        'RATE_LIMIT_EXCEEDED',
        `Recipient hourly limit (${project.otpConfig.rateLimitPerHour}) exceeded`,
        429
      );
    }

    // 3. Validate channel-specific delivery configuration inside transaction
    let emailJob: EmailDeliveryJob | undefined;
    let smsJob: SmsDeliveryJob | undefined;

    if (channel === 'email') {
      // Custom email domain verification is frozen ("Coming Soon"); always use Default Setup (contact@coralgenz.net).
      const settingsSnap = await tx.get(db.collection('customerSettings').doc(project.orgId));
      const settings = settingsSnap.exists ? (settingsSnap.data() as CustomerSettingsDoc) : undefined;
      emailJob = {
        deliveryId,
        challengeId,
        orgId: project.orgId,
        projectId: project.id,
        domainId: 'default',
        recipientEmail: recipient.trim(),
        otpCode,
        expiresInSeconds,
        purpose,
        senderFirstName: settings?.defaultSenderFirstName || 'Coralgenz',
        senderLastName: settings?.defaultSenderLastName ?? 'Verification',
      };
    } else {
      const targetSenderId = params.smsSenderId || project.defaultSmsSenderId;
      if (!targetSenderId) {
        throw new OtpPlatformError(
          'SMS_SENDER_NOT_CONFIGURED',
          'No active SMS sender configuration assigned to project',
          422
        );
      }
      const senderSnap = await tx.get(db.collection('smsSenders').doc(targetSenderId));
      if (!senderSnap.exists) {
        throw new OtpPlatformError('SMS_SENDER_NOT_FOUND', 'Configured SMS sender not found', 404);
      }
      const sender = senderSnap.data() as SmsSenderDoc;
      if (sender.orgId !== project.orgId) {
        throw new OtpPlatformError('FORBIDDEN_SENDER', 'SMS sender does not belong to organization', 403);
      }
      if (sender.status !== 'active') {
        throw new OtpPlatformError('SMS_SENDER_INACTIVE', `SMS sender ${sender.senderId} is ${sender.status}`, 422);
      }

      const templateId = params.dltTemplateId || sender.dltTemplates.find((t) => t.approved)?.templateId || '';
      const isIndia = recipient.trim().startsWith('+91') || sender.countryCode === '+91' || sender.countryCode === 'IN';
      if (isIndia) {
        if (!sender.dltPrincipalEntityId || !templateId) {
          throw new OtpPlatformError(
            'DLT_CONFIG_REQUIRED',
            'Indian DLT requires Principal Entity ID and approved Template ID',
            422
          );
        }
        const matchedTemplate = sender.dltTemplates.find((t) => t.templateId === templateId && t.approved);
        if (!matchedTemplate) {
          throw new OtpPlatformError(
            'DLT_TEMPLATE_UNAPPROVED',
            `DLT template ${templateId} is not approved for sender ${sender.senderId}`,
            422
          );
        }
      }

      smsJob = {
        deliveryId,
        challengeId,
        orgId: project.orgId,
        projectId: project.id,
        senderConfigId: sender.id,
        recipientPhone: recipient.trim(),
        otpCode,
        expiresInSeconds,
        dltTemplateId: templateId,
        purpose,
      };
    }

    // 4. Write atomic challenge, delivery record, rate limit, idempotency, analytics
    tx.set(rateRef, {
      id: rateLimitId,
      count: currentCount + 1,
      windowStartMs: hourWindow * 3_600_000,
      ttlExpireAt: Timestamp.fromMillis((hourWindow + 2) * 3_600_000),
      updatedAt: nowTs,
    });

    tx.set(db.collection('otpChallenges').doc(challengeId), {
      id: challengeId,
      orgId: project.orgId,
      projectId: project.id,
      channel,
      recipientHash,
      recipientMasked,
      otpHash,
      attempts: 0,
      maxAttempts: project.otpConfig.maxAttempts,
      status: 'pending',
      expiresAt: expiresAtTs,
      ttlExpireAt: ttlExpireTs,
      verifiedAt: null,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    tx.set(db.collection('deliveryRecords').doc(deliveryId), {
      id: deliveryId,
      orgId: project.orgId,
      projectId: project.id,
      challengeId,
      channel,
      recipientMasked,
      status: 'queued',
      attempts: 0,
      processingLockId: null,
      providerMessageId: null,
      providerRoute: null,
      errorCode: null,
      errorMessage: null,
      idempotencyKey: params.idempotencyKey ?? null,
      attemptLogs: [],
      sentAt: null,
      deliveredAt: null,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    if (idempotencyDocId) {
      tx.set(db.collection('idempotencyKeys').doc(idempotencyDocId), {
        id: idempotencyDocId,
        projectId: project.id,
        challengeId,
        deliveryId,
        expiresAtMs,
        ttlExpireAt: ttlExpireTs,
        createdAt: nowTs,
      });
    }

    const analyticsRef = db.collection('usageAnalytics').doc(analyticsDocId);
    tx.set(
      analyticsRef,
      {
        id: analyticsDocId,
        orgId: project.orgId,
        projectId: project.id,
        date: dateKey,
        [channel === 'email' ? 'emailQueued' : 'smsQueued']: FieldValue.increment(1),
        updatedAt: nowTs,
      },
      { merge: true }
    );

    return {
      deduplicated: false,
      challengeId,
      deliveryId,
      channel,
      recipientMasked,
      expiresAtIso: new Date(expiresAtMs).toISOString(),
      expiresInSeconds,
      emailJob,
      smsJob,
    };
  });
}

export interface VerifyOtpParams {
  projectId: string;
  challengeId: string;
  code: string;
  otpPepper: string;
  nowMs?: number;
}

export interface VerifyOtpResult {
  verified: boolean;
  reason: 'verified' | 'invalid_code' | 'expired' | 'max_attempts_exceeded' | 'already_verified' | 'not_found';
  attemptsUsed: number;
  attemptsRemaining: number;
  verifiedAtIso?: string;
}

export async function verifyOtpChallengeTransaction(
  db: Firestore,
  params: VerifyOtpParams
): Promise<VerifyOtpResult> {
  const nowMs = params.nowMs ?? Date.now();
  const nowTs = Timestamp.fromMillis(nowMs);
  const challengeRef = db.collection('otpChallenges').doc(params.challengeId);

  return db.runTransaction(async (tx: Transaction) => {
    const snap = await tx.get(challengeRef);
    if (!snap.exists) {
      return {
        verified: false,
        reason: 'not_found',
        attemptsUsed: 0,
        attemptsRemaining: 0,
      };
    }

    const challenge = snap.data() as {
      id: string;
      orgId: string;
      projectId: string;
      otpHash: string;
      attempts: number;
      maxAttempts: number;
      status: 'pending' | 'verified' | 'expired' | 'locked';
      expiresAt: Timestamp;
    };

    if (challenge.projectId !== params.projectId) {
      return {
        verified: false,
        reason: 'not_found',
        attemptsUsed: 0,
        attemptsRemaining: 0,
      };
    }

    if (challenge.status === 'verified') {
      return {
        verified: false,
        reason: 'already_verified',
        attemptsUsed: challenge.attempts,
        attemptsRemaining: 0,
      };
    }

    if (challenge.status === 'locked' || challenge.attempts >= challenge.maxAttempts) {
      return {
        verified: false,
        reason: 'max_attempts_exceeded',
        attemptsUsed: challenge.attempts,
        attemptsRemaining: 0,
      };
    }

    if (challenge.status === 'expired' || nowMs > challenge.expiresAt.toMillis()) {
      tx.update(challengeRef, {
        status: 'expired',
        updatedAt: nowTs,
      });
      return {
        verified: false,
        reason: 'expired',
        attemptsUsed: challenge.attempts,
        attemptsRemaining: 0,
      };
    }

    const nextAttempts = challenge.attempts + 1;
    const isMatch = verifyOtpCodeHash(challenge.id, params.code.trim(), challenge.otpHash, params.otpPepper);

    if (!isMatch) {
      const locked = nextAttempts >= challenge.maxAttempts;
      tx.update(challengeRef, {
        attempts: nextAttempts,
        status: locked ? 'locked' : 'pending',
        updatedAt: nowTs,
      });
      return {
        verified: false,
        reason: locked ? 'max_attempts_exceeded' : 'invalid_code',
        attemptsUsed: nextAttempts,
        attemptsRemaining: Math.max(0, challenge.maxAttempts - nextAttempts),
      };
    }

    tx.update(challengeRef, {
      attempts: nextAttempts,
      status: 'verified',
      verifiedAt: nowTs,
      updatedAt: nowTs,
    });

    const dateKey = formatUtcDateKey(nowMs);
    const analyticsRef = db.collection('usageAnalytics').doc(`${challenge.projectId}_${dateKey}`);
    tx.set(
      analyticsRef,
      {
        id: `${challenge.projectId}_${dateKey}`,
        orgId: challenge.orgId,
        projectId: challenge.projectId,
        date: dateKey,
        otpVerified: FieldValue.increment(1),
        updatedAt: nowTs,
      },
      { merge: true }
    );

    return {
      verified: true,
      reason: 'verified',
      attemptsUsed: nextAttempts,
      attemptsRemaining: Math.max(0, challenge.maxAttempts - nextAttempts),
      verifiedAtIso: new Date(nowMs).toISOString(),
    };
  });
}

export async function recordAdminAlert(
  db: Firestore,
  alert: Omit<AdminRecordDoc, 'id' | 'resolved' | 'createdAt'>
): Promise<string> {
  const id = `adm_${randomUUID().replace(/-/g, '')}`;
  await db.collection('adminRecords').doc(id).set({
    id,
    ...alert,
    resolved: false,
    createdAt: Timestamp.now(),
  });
  return id;
}
