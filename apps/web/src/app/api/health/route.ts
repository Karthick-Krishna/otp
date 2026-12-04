import { NextResponse } from 'next/server';
import { getAdminAuth, getAdminFirestore, hasFirebaseAdminCredentials } from '@otp-platform/shared';

export async function GET() {
  const adminConfigured = hasFirebaseAdminCredentials();
  let authOk = false;
  let firestoreOk = false;
  let firestoreError: string | null = null;

  if (adminConfigured) {
    try {
      await getAdminAuth().listUsers(1);
      authOk = true;
    } catch {
      authOk = false;
    }
    try {
      await getAdminFirestore().collection('users').limit(1).get();
      firestoreOk = true;
    } catch (err) {
      firestoreOk = false;
      firestoreError = (err as Error).message;
    }
  }

  return NextResponse.json({
    status: authOk && firestoreOk ? 'ok' : 'degraded',
    service: 'otp-platform-web',
    firebaseProjectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || 'coralgenz-1580e',
    firebaseAdminConfigured: adminConfigured,
    firebaseAuthConnected: authOk,
    firestoreConnected: firestoreOk,
    ...(firestoreError ? { firestoreError } : {}),
    timestamp: new Date().toISOString(),
  });
}
