import { NextResponse } from 'next/server';
import { z } from 'zod';
import { FirebaseAdminConfigError, getAdminAuth } from '@otp-platform/shared';
import { ensureUserAndOrganization, SESSION_COOKIE_NAME } from '@/lib/server/auth';

const SessionSchema = z.object({
  idToken: z.string().min(20),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = SessionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues }, { status: 400 });
  }

  let decoded;
  let sessionCookie;
  const expiresIn = 5 * 24 * 60 * 60 * 1000; // 5 days

  try {
    const auth = getAdminAuth();
    decoded = await auth.verifyIdToken(parsed.data.idToken, true);
    sessionCookie = await auth.createSessionCookie(parsed.data.idToken, { expiresIn });
  } catch (err) {
    if (err instanceof FirebaseAdminConfigError) {
      return NextResponse.json(
        { error: 'FIREBASE_ADMIN_CREDENTIALS_MISSING', message: err.message },
        { status: 503 }
      );
    }
    return NextResponse.json(
      { error: 'AUTH_SESSION_FAILED', message: (err as Error).message },
      { status: 401 }
    );
  }

  try {
    const org = await ensureUserAndOrganization(
      decoded.uid,
      decoded.email || '',
      (decoded.name as string) || '',
      (decoded.picture as string) || '',
      true
    );

    const response = NextResponse.json({
      authenticated: true,
      uid: decoded.uid,
      orgId: org.id,
    });

    response.cookies.set(SESSION_COOKIE_NAME, sessionCookie, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: expiresIn / 1000,
    });

    return response;
  } catch (err) {
    const msg = (err as Error).message || 'Firestore provisioning error';
    const isFirestoreDisabled =
      msg.includes('firestore.googleapis.com') || msg.includes('PERMISSION_DENIED') || msg.includes('NOT_FOUND');
    return NextResponse.json(
      {
        error: isFirestoreDisabled ? 'FIRESTORE_NOT_ENABLED' : 'FIRESTORE_ERROR',
        message: isFirestoreDisabled
          ? 'Cloud Firestore is not enabled or database (default) is not created in Firebase project coralgenz-1580e. Create Firestore in Firebase Console and retry.'
          : msg,
      },
      { status: 503 }
    );
  }
}
