import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  generateApiKey,
  getAdminFirestore,
  hashApiKey,
  type ApiKeyDoc,
  type ProjectDoc,
} from '@otp-platform/shared';
import { getAuthenticatedSessionFromRequest } from '@/lib/server/auth';

const CreateApiKeySchema = z.object({
  projectId: z.string().min(4),
  name: z.string().min(2).max(80),
  scopes: z.array(z.enum(['otp:send', 'otp:verify'])).min(1).default(['otp:send', 'otp:verify']),
});

export async function POST(request: Request) {
  const session = await getAuthenticatedSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }
  if (session.orgRole !== 'owner' && session.orgRole !== 'admin') {
    return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const parsed = CreateApiKeySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues }, { status: 400 });
  }

  const db = getAdminFirestore();
  const projectSnap = await db.collection('projects').doc(parsed.data.projectId).get();
  if (!projectSnap.exists || (projectSnap.data() as ProjectDoc).orgId !== session.orgId) {
    return NextResponse.json({ error: 'PROJECT_NOT_FOUND' }, { status: 404 });
  }
  const project = projectSnap.data() as ProjectDoc;

  const apiKeyPepper = process.env.API_KEY_HASH_PEPPER || '';
  if (apiKeyPepper.length < 16) {
    return NextResponse.json(
      { error: 'SERVER_CONFIG_ERROR', message: 'API_KEY_HASH_PEPPER must be configured (min 16 chars)' },
      { status: 503 }
    );
  }

  const { rawKey, keyPrefix } = generateApiKey(project.environment);
  const keyHash = hashApiKey(rawKey, apiKeyPepper);
  const id = `key_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowTs = Timestamp.now();

  const doc: ApiKeyDoc = {
    id,
    orgId: session.orgId,
    projectId: project.id,
    name: parsed.data.name.trim(),
    keyPrefix,
    keyHash,
    environment: project.environment,
    scopes: parsed.data.scopes,
    revokedAt: null,
    lastUsedAt: null,
    createdByUid: session.uid,
    createdAt: nowTs,
  };

  await db.collection('apiKeys').doc(id).set(doc);

  // Return rawKey exactly once upon creation; never stored in plaintext or returned again
  return NextResponse.json(
    {
      apiKey: {
        id: doc.id,
        projectId: doc.projectId,
        name: doc.name,
        keyPrefix: doc.keyPrefix,
        environment: doc.environment,
        scopes: doc.scopes,
        rawKey,
      },
    },
    { status: 201 }
  );
}

const RevokeSchema = z.object({
  keyId: z.string().min(4),
});

export async function DELETE(request: Request) {
  const session = await getAuthenticatedSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }
  if (session.orgRole !== 'owner' && session.orgRole !== 'admin') {
    return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const parsed = RevokeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues }, { status: 400 });
  }

  const db = getAdminFirestore();
  const ref = db.collection('apiKeys').doc(parsed.data.keyId);
  const snap = await ref.get();
  if (!snap.exists || (snap.data() as ApiKeyDoc).orgId !== session.orgId) {
    return NextResponse.json({ error: 'NOT_FOUND' }, { status: 404 });
  }

  await ref.update({ revokedAt: Timestamp.now() });
  return NextResponse.json({ revoked: true });
}
