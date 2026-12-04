import test from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { processEmailDeliveryJob, processSmsDeliveryJob } from '../dist/delivery-processor.js';
import { verifyInternalRequestSignature } from '@otp-platform/shared';

function createMockDb() {
  const store = new Map<string, Record<string, unknown>>();
  const now = Timestamp.now();

  store.set('projects/prj_1', { id: 'prj_1', orgId: 'org_1', status: 'active' });
  store.set('emailDomains/dom_1', { id: 'dom_1', orgId: 'org_1', verificationStatus: 'verified' });
  store.set('smsSenders/snd_1', { id: 'snd_1', orgId: 'org_1', status: 'active' });
  store.set('deliveryRecords/dlv_1', {
    id: 'dlv_1',
    orgId: 'org_1',
    projectId: 'prj_1',
    status: 'queued',
    attempts: 0,
    processingLockId: null,
    attemptLogs: [],
    updatedAt: now,
  });
  store.set('deliveryRecords/dlv_2', {
    id: 'dlv_2',
    orgId: 'org_1',
    projectId: 'prj_1',
    status: 'queued',
    attempts: 0,
    processingLockId: null,
    attemptLogs: [],
    updatedAt: now,
  });

  const makeDocRef = (col: string, id: string) => ({
    path: `${col}/${id}`,
    id,
    get: async () => {
      const d = store.get(`${col}/${id}`);
      return { exists: Boolean(d), data: () => (d ? { ...d } : undefined) };
    },
    set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
      if (opts?.merge && store.has(`${col}/${id}`)) {
        store.set(`${col}/${id}`, { ...store.get(`${col}/${id}`)!, ...data });
      } else {
        store.set(`${col}/${id}`, { ...data });
      }
    },
    update: async (data: Record<string, unknown>) => {
      const cur = store.get(`${col}/${id}`) ?? {};
      store.set(`${col}/${id}`, { ...cur, ...data });
    },
  });

  const db = {
    collection: (col: string) => ({
      doc: (id: string) => makeDocRef(col, id),
    }),
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const writes: Array<{ path: string; data: Record<string, unknown> }> = [];
      const tx = {
        get: async (ref: { path: string }) => {
          const d = store.get(ref.path);
          return { exists: Boolean(d), data: () => (d ? { ...d } : undefined) };
        },
        update: (ref: { path: string }, data: Record<string, unknown>) => {
          writes.push({ path: ref.path, data });
        },
      };
      const out = await fn(tx);
      for (const w of writes) {
        const cur = store.get(w.path) ?? {};
        store.set(w.path, { ...cur, ...w.data });
      }
      return out;
    },
  };

  return { db: db as unknown as Firestore, store };
}

test('Email worker signs internal request, updates delivery status, and prevents duplicate dispatch', async () => {
  const { db, store } = createMockDb();
  const secret = 'internal_hmac_secret_24_chars_min';
  let dispatchCount = 0;

  const mockFetch: typeof fetch = async (_url, init) => {
    dispatchCount += 1;
    const headers = init?.headers as Record<string, string>;
    const check = verifyInternalRequestSignature({
      method: 'POST',
      path: '/internal/email/send',
      body: String(init?.body ?? ''),
      secret,
      timestampHeader: headers['x-otp-timestamp'],
      nonceHeader: headers['x-otp-nonce'],
      signatureHeader: headers['x-otp-signature'],
    });
    assert.equal(check.valid, true);
    return new Response(JSON.stringify({ accepted: true, messageId: '<msg1@auth.example.com>', route: 'kumomta' }), {
      status: 200,
    });
  };

  const first = await processEmailDeliveryJob(
    {
      deliveryId: 'dlv_1',
      challengeId: 'chl_1',
      orgId: 'org_1',
      projectId: 'prj_1',
      domainId: 'dom_1',
      recipientEmail: 'user@example.com',
      otpCode: '123456',
      expiresInSeconds: 300,
      purpose: 'login',
    },
    {
      db,
      emailMtaApiUrl: 'https://mta.internal',
      smsGatewayApiUrl: 'https://sms.internal',
      internalHmacSecret: secret,
      fetchFn: mockFetch,
    }
  );

  assert.equal(first.status, 'sent');
  assert.equal(store.get('deliveryRecords/dlv_1')?.status, 'sent');
  assert.equal(dispatchCount, 1);

  // Duplicate worker execution skips cleanly without calling MTA again
  const duplicate = await processEmailDeliveryJob(
    {
      deliveryId: 'dlv_1',
      challengeId: 'chl_1',
      orgId: 'org_1',
      projectId: 'prj_1',
      domainId: 'dom_1',
      recipientEmail: 'user@example.com',
      otpCode: '123456',
      expiresInSeconds: 300,
      purpose: 'login',
    },
    {
      db,
      emailMtaApiUrl: 'https://mta.internal',
      smsGatewayApiUrl: 'https://sms.internal',
      internalHmacSecret: secret,
      fetchFn: mockFetch,
    }
  );
  assert.equal(duplicate.status, 'skipped');
  assert.equal(dispatchCount, 1);
});

test('SMS worker retries when SMSC is unbound (503) and records transient attempt', async () => {
  const { db, store } = createMockDb();
  const secret = 'internal_hmac_secret_24_chars_min';

  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({ error: 'SMSC_NOT_BOUND', retryable: true, message: 'No SMSC bound' }),
      { status: 503 }
    );

  await assert.rejects(() =>
    processSmsDeliveryJob(
      {
        deliveryId: 'dlv_2',
        challengeId: 'chl_2',
        orgId: 'org_1',
        projectId: 'prj_1',
        senderConfigId: 'snd_1',
        recipientPhone: '+919876543210',
        otpCode: '654321',
        expiresInSeconds: 300,
        dltTemplateId: '1107160000000000001',
        purpose: 'login',
      },
      {
        db,
        emailMtaApiUrl: 'https://mta.internal',
        smsGatewayApiUrl: 'https://sms.internal',
        internalHmacSecret: secret,
        fetchFn: mockFetch,
      }
    )
  );

  assert.equal(store.get('deliveryRecords/dlv_2')?.status, 'queued');
  assert.equal(store.get('deliveryRecords/dlv_2')?.errorCode, 'SMSC_NOT_BOUND');
});
