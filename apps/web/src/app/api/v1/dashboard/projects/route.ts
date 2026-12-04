import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { getAdminFirestore, type ProjectDoc } from '@otp-platform/shared';
import { getAuthenticatedSessionFromRequest } from '@/lib/server/auth';

const CreateProjectSchema = z.object({
  name: z.string().min(2).max(100),
  environment: z.enum(['sandbox', 'production']).default('production'),
  codeLength: z.number().int().min(4).max(8).default(6),
  ttlSeconds: z.number().int().min(60).max(900).default(300),
  maxAttempts: z.number().int().min(1).max(10).default(5),
  rateLimitPerHour: z.number().int().min(1).max(100).default(10),
});

export async function POST(request: Request) {
  const session = await getAuthenticatedSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }
  if (session.orgRole !== 'owner' && session.orgRole !== 'admin') {
    return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = CreateProjectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues }, { status: 400 });
  }

  const db = getAdminFirestore();
  const id = `prj_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowTs = Timestamp.now();
  const defaultDomainId = process.env.DEFAULT_EMAIL_DOMAIN_ID || 'dom_default_coralgenz';
  const defaultDomainSnap = await db.collection('emailDomains').doc(defaultDomainId).get();

  const project: ProjectDoc = {
    id,
    orgId: session.orgId,
    name: parsed.data.name.trim(),
    environment: parsed.data.environment,
    status: 'active',
    otpConfig: {
      codeLength: parsed.data.codeLength,
      ttlSeconds: parsed.data.ttlSeconds,
      maxAttempts: parsed.data.maxAttempts,
      rateLimitPerHour: parsed.data.rateLimitPerHour,
    },
    defaultEmailDomainId: defaultDomainSnap.exists ? defaultDomainId : null,
    defaultSmsSenderId: null,
    createdAt: nowTs,
    updatedAt: nowTs,
  };

  await db.collection('projects').doc(id).set(project);
  return NextResponse.json({ project }, { status: 201 });
}

const UpdateProjectSchema = z.object({
  projectId: z.string().min(4),
  defaultEmailDomainId: z.string().nullable().optional(),
  defaultSmsSenderId: z.string().nullable().optional(),
  status: z.enum(['active', 'paused']).optional(),
});

export async function PATCH(request: Request) {
  const session = await getAuthenticatedSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }
  if (session.orgRole !== 'owner' && session.orgRole !== 'admin') {
    return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const parsed = UpdateProjectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues }, { status: 400 });
  }

  const db = getAdminFirestore();
  const ref = db.collection('projects').doc(parsed.data.projectId);
  const snap = await ref.get();
  if (!snap.exists || (snap.data() as ProjectDoc).orgId !== session.orgId) {
    return NextResponse.json({ error: 'NOT_FOUND' }, { status: 404 });
  }

  const updates: Record<string, unknown> = { updatedAt: Timestamp.now() };
  if (parsed.data.defaultEmailDomainId !== undefined) {
    updates.defaultEmailDomainId = parsed.data.defaultEmailDomainId;
  }
  if (parsed.data.defaultSmsSenderId !== undefined) {
    updates.defaultSmsSenderId = parsed.data.defaultSmsSenderId;
  }
  if (parsed.data.status !== undefined) {
    updates.status = parsed.data.status;
  }

  await ref.update(updates);
  return NextResponse.json({ updated: true });
}
