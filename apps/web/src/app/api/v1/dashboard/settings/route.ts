import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { getAdminFirestore } from '@otp-platform/shared';
import { getAuthenticatedSessionFromRequest } from '@/lib/server/auth';

const SettingsSchema = z.object({
  defaultSenderFirstName: z.string().trim().min(1, 'First name is required').max(80).default('Coralgenz'),
  defaultSenderLastName: z.string().trim().max(80).optional().default(''),
  webhookUrl: z
    .string()
    .trim()
    .max(500)
    .optional()
    .default('')
    .refine((v) => v === '' || /^https?:\/\/.+/.test(v), 'Invalid webhook URL'),
  alertEmail: z
    .string()
    .trim()
    .max(254)
    .optional()
    .default('')
    .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Invalid alert email'),
  defaultCountryCode: z.string().trim().max(6).optional().default('+91'),
  dltEntityId: z.string().trim().max(32).optional().default(''),
});

export async function PUT(request: Request) {
  try {
    const session = await getAuthenticatedSessionFromRequest(request);
    if (!session) {
      return NextResponse.json({ error: 'UNAUTHORIZED', message: 'Session expired' }, { status: 401 });
    }
    if (session.orgRole !== 'owner' && session.orgRole !== 'admin') {
      return NextResponse.json({ error: 'FORBIDDEN', message: 'Insufficient permissions' }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const parsed = SettingsSchema.safeParse(body);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid settings';
      return NextResponse.json({ error: 'VALIDATION_ERROR', message: msg, issues: parsed.error.issues }, { status: 400 });
    }

    const db = getAdminFirestore();
    await db.collection('customerSettings').doc(session.orgId).set(
      {
        orgId: session.orgId,
        defaultSenderFirstName: parsed.data.defaultSenderFirstName,
        defaultSenderLastName: parsed.data.defaultSenderLastName,
        webhookUrl: parsed.data.webhookUrl,
        alertEmail: parsed.data.alertEmail,
        defaultCountryCode: parsed.data.defaultCountryCode,
        dltEntityId: parsed.data.dltEntityId,
        updatedAt: Timestamp.now(),
      },
      { merge: true }
    );

    return NextResponse.json({
      saved: true,
      defaultSenderFirstName: parsed.data.defaultSenderFirstName,
      defaultSenderLastName: parsed.data.defaultSenderLastName,
    });
  } catch (err) {
    return NextResponse.json(
      { error: 'SETTINGS_SAVE_FAILED', message: (err as Error).message },
      { status: 500 }
    );
  }
}
