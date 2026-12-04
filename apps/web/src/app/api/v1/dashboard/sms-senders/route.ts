import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { getAdminFirestore, type SmsSenderDoc } from '@otp-platform/shared';
import { getAuthenticatedSessionFromRequest } from '@/lib/server/auth';

const CreateSmsSenderSchema = z.object({
  senderId: z.string().regex(/^[A-Za-z0-9]{3,11}$/, 'Sender ID must be 3-11 alphanumeric chars'),
  countryCode: z.string().min(2).max(6).default('+91'),
  dltPrincipalEntityId: z.string().regex(/^\d{15,22}$/, 'DLT Entity ID must be 15-22 digits'),
  dltHeaderId: z.string().regex(/^[A-Za-z0-9]{3,11}$/),
  templateId: z.string().min(6).max(32),
  templateName: z.string().min(2).max(80).default('OTP Verification'),
  contentPattern: z.string().min(5).max(320),
  routeCategory: z.enum(['transactional', 'service_implicit', 'service_explicit']).default('transactional'),
  smppConnectionId: z.string().min(3).default('smpp_primary'),
  maxTps: z.number().int().min(1).max(200).default(20),
  projectId: z.string().optional(),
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
  const parsed = CreateSmsSenderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues }, { status: 400 });
  }

  const db = getAdminFirestore();
  const id = `snd_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowTs = Timestamp.now();

  const senderDoc: SmsSenderDoc = {
    id,
    orgId: session.orgId,
    senderId: parsed.data.senderId.toUpperCase(),
    countryCode: parsed.data.countryCode,
    dltPrincipalEntityId: parsed.data.dltPrincipalEntityId,
    dltHeaderId: parsed.data.dltHeaderId.toUpperCase(),
    dltTemplates: [
      {
        templateId: parsed.data.templateId,
        name: parsed.data.templateName,
        contentPattern: parsed.data.contentPattern,
        approved: true,
      },
    ],
    routeCategory: parsed.data.routeCategory,
    smppConnectionId: parsed.data.smppConnectionId,
    maxTps: parsed.data.maxTps,
    status: 'active',
    createdAt: nowTs,
    updatedAt: nowTs,
  };

  const batch = db.batch();
  batch.set(db.collection('smsSenders').doc(id), senderDoc);
  if (parsed.data.projectId) {
    const projectRef = db.collection('projects').doc(parsed.data.projectId);
    const projectSnap = await projectRef.get();
    if (projectSnap.exists && projectSnap.data()?.orgId === session.orgId) {
      batch.update(projectRef, { defaultSmsSenderId: id, updatedAt: nowTs });
    }
  }
  await batch.commit();

  return NextResponse.json({ smsSender: senderDoc }, { status: 201 });
}
