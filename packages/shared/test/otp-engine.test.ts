import test from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  createOtpChallengeTransaction,
  OtpPlatformError,
  verifyOtpChallengeTransaction,
} from '../dist/otp-engine.js';
import type { ProjectDoc } from '../dist/types.js';

function createInMemoryFirestore() {
  const store = new Map<string, Record<string, unknown>>();

  const makeDocRef = (col: string, id: string) => ({
    path: `${col}/${id}`,
    id,
  });

  const db = {
    collection: (col: string) => ({
      doc: (id: string) => makeDocRef(col, id),
    }),
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const pendingWrites: Array<{ path: string; data: Record<string, unknown>; merge?: boolean }> = [];
      const tx = {
        get: async (ref: { path: string }) => {
          const data = store.get(ref.path);
          return {
            exists: Boolean(data),
            data: () => (data ? { ...data } : undefined),
          };
        },
        set: (ref: { path: string }, data: Record<string, unknown>, opts?: { merge?: boolean }) => {
          pendingWrites.push({ path: ref.path, data, merge: opts?.merge });
        },
        update: (ref: { path: string }, data: Record<string, unknown>) => {
          pendingWrites.push({ path: ref.path, data, merge: true });
        },
      };
      const result = await fn(tx);
      for (const w of pendingWrites) {
        if (w.merge && store.has(w.path)) {
          store.set(w.path, { ...store.get(w.path)!, ...w.data });
        } else {
          store.set(w.path, { ...w.data });
        }
      }
      return result;
    },
  };

  return { db: db as unknown as Firestore, store };
}

const PEPPER = 'test_otp_pepper_minimum_16_chars';

function seedProject(store: Map<string, Record<string, unknown>>): ProjectDoc {
  const now = Timestamp.now();
  const project: ProjectDoc = {
    id: 'prj_test',
    orgId: 'org_test',
    name: 'Test Project',
    environment: 'production',
    status: 'active',
    otpConfig: {
      codeLength: 6,
      ttlSeconds: 300,
      maxAttempts: 3,
      rateLimitPerHour: 2,
    },
    defaultEmailDomainId: 'dom_verified',
    defaultSmsSenderId: 'snd_india',
    createdAt: now,
    updatedAt: now,
  };
  store.set('projects/prj_test', project as unknown as Record<string, unknown>);
  store.set('emailDomains/dom_verified', {
    id: 'dom_verified',
    orgId: 'org_test',
    domain: 'auth.example.com',
    verificationStatus: 'verified',
  });
  store.set('smsSenders/snd_india', {
    id: 'snd_india',
    orgId: 'org_test',
    senderId: 'OTPMAL',
    countryCode: '+91',
    dltPrincipalEntityId: '1101590000000000001',
    dltHeaderId: 'OTPMAL',
    dltTemplates: [
      {
        templateId: '1107160000000000001',
        name: 'Login OTP',
        contentPattern: 'Your OTP is {#var#}',
        approved: true,
      },
    ],
    routeCategory: 'transactional',
    smppConnectionId: 'smpp_airtel_1',
    maxTps: 20,
    status: 'active',
  });
  return project;
}

test('Issue OTP supports idempotency, rate limiting, and atomic verification + lockout', async () => {
  const { db, store } = createInMemoryFirestore();
  const project = seedProject(store);
  const baseNow = 1_700_000_000_000;

  // 1. Issue OTP with idempotency key
  const first = await createOtpChallengeTransaction(db, {
    project,
    channel: 'email',
    recipient: 'user@example.com',
    idempotencyKey: 'idem-1',
    otpPepper: PEPPER,
    nowMs: baseNow,
  });
  assert.equal(first.deduplicated, false);
  assert.ok(first.emailJob?.otpCode);

  // 2. Duplicate idempotency key returns same challenge without incrementing rate limit
  const dup = await createOtpChallengeTransaction(db, {
    project,
    channel: 'email',
    recipient: 'user@example.com',
    idempotencyKey: 'idem-1',
    otpPepper: PEPPER,
    nowMs: baseNow + 1000,
  });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.challengeId, first.challengeId);

  // 3. Second distinct OTP succeeds; third exceeds rateLimitPerHour (2)
  const second = await createOtpChallengeTransaction(db, {
    project,
    channel: 'email',
    recipient: 'user@example.com',
    otpPepper: PEPPER,
    nowMs: baseNow + 2000,
  });
  assert.equal(second.deduplicated, false);

  await assert.rejects(
    () =>
      createOtpChallengeTransaction(db, {
        project,
        channel: 'email',
        recipient: 'user@example.com',
        otpPepper: PEPPER,
        nowMs: baseNow + 3000,
      }),
    (err: unknown) => err instanceof OtpPlatformError && err.code === 'RATE_LIMIT_EXCEEDED'
  );

  // 4. Verify wrong code increments attempts and locks after maxAttempts (3)
  const wrongCode = first.emailJob!.otpCode === '999999' ? '888888' : '999999';
  const a1 = await verifyOtpChallengeTransaction(db, {
    projectId: project.id,
    challengeId: first.challengeId,
    code: wrongCode,
    otpPepper: PEPPER,
    nowMs: baseNow + 5000,
  });
  assert.equal(a1.verified, false);
  assert.equal(a1.reason, 'invalid_code');
  assert.equal(a1.attemptsRemaining, 2);

  const a2 = await verifyOtpChallengeTransaction(db, {
    projectId: project.id,
    challengeId: first.challengeId,
    code: wrongCode,
    otpPepper: PEPPER,
    nowMs: baseNow + 6000,
  });
  assert.equal(a2.attemptsRemaining, 1);

  const a3 = await verifyOtpChallengeTransaction(db, {
    projectId: project.id,
    challengeId: first.challengeId,
    code: wrongCode,
    otpPepper: PEPPER,
    nowMs: baseNow + 7000,
  });
  assert.equal(a3.reason, 'max_attempts_exceeded');
  assert.equal(a3.attemptsRemaining, 0);

  // 5. Verify correct code on second challenge succeeds and cannot be replayed
  const ok = await verifyOtpChallengeTransaction(db, {
    projectId: project.id,
    challengeId: second.challengeId,
    code: second.emailJob!.otpCode,
    otpPepper: PEPPER,
    nowMs: baseNow + 8000,
  });
  assert.equal(ok.verified, true);

  const replay = await verifyOtpChallengeTransaction(db, {
    projectId: project.id,
    challengeId: second.challengeId,
    code: second.emailJob!.otpCode,
    otpPepper: PEPPER,
    nowMs: baseNow + 9000,
  });
  assert.equal(replay.verified, false);
  assert.equal(replay.reason, 'already_verified');
});

test('SMS issuance validates DLT template approval', async () => {
  const { db, store } = createInMemoryFirestore();
  const project = seedProject(store);
  await assert.rejects(
    () =>
      createOtpChallengeTransaction(db, {
        project,
        channel: 'sms',
        recipient: '+919876543210',
        dltTemplateId: 'unapproved_template',
        otpPepper: PEPPER,
      }),
    (err: unknown) => err instanceof OtpPlatformError && err.code === 'DLT_TEMPLATE_UNAPPROVED'
  );
});
