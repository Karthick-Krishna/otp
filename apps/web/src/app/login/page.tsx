'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { getRedirectResult, signInWithPopup, signInWithRedirect } from 'firebase/auth';
import {
  getFirebaseClientAnalytics,
  getFirebaseClientAuth,
  googleAuthProvider,
  isFirebaseClientConfigured,
} from '@/lib/firebase-client';

export default function LoginPage() {
  const router = useRouter();
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function establishServerSession(idToken: string) {
    const res = await fetch('/api/auth/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(data.message || 'Failed to establish secure server session');
    }
    router.replace('/dashboard');
  }

  useEffect(() => {
    void getFirebaseClientAnalytics();

    if (!isFirebaseClientConfigured()) return;
    const auth = getFirebaseClientAuth();
    void getRedirectResult(auth)
      .then(async (result) => {
        if (result?.user) {
          setSubmitting(true);
          setStatusMessage('Completing Google sign-in...');
          const idToken = await result.user.getIdToken();
          await establishServerSession(idToken);
        }
      })
      .catch((err: unknown) => {
        setErrorMessage((err as Error).message);
      })
      .finally(() => {
        setSubmitting(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleGoogleSignIn() {
    setErrorMessage('');
    setStatusMessage('');

    if (!isFirebaseClientConfigured()) {
      setErrorMessage('Firebase client configuration is missing.');
      return;
    }

    setSubmitting(true);
    try {
      const auth = getFirebaseClientAuth();
      const credential = await signInWithPopup(auth, googleAuthProvider);
      setStatusMessage('Verifying Google session with server...');
      const idToken = await credential.user.getIdToken();
      await establishServerSession(idToken);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        const auth = getFirebaseClientAuth();
        await signInWithRedirect(auth, googleAuthProvider);
        return;
      }
      setErrorMessage((err as Error).message);
      setSubmitting(false);
    }
  }

  return (
    <div>
      <header className="site-header">
        <div className="container site-header-inner">
          <Link href="/" className="brand">
            OTP Mail &amp; SMS Cloud
          </Link>
          <nav aria-label="Primary">
            <ul className="nav-links">
              <li>
                <Link href="/">Overview</Link>
              </li>
              <li>
                <Link href="/login" aria-current="page">
                  Sign in
                </Link>
              </li>
            </ul>
          </nav>
        </div>
      </header>

      <main className="container" style={{ paddingBlock: '3.5rem', maxInlineSize: '30rem' }}>
        <section className="card" style={{ padding: '2rem' }}>
          <h1 style={{ marginTop: 0, marginBottom: '0.5rem' }}>Sign in with Google</h1>
          <p className="hint" style={{ marginBlockEnd: '1.75rem' }}>
            Every account gets an isolated workspace stored securely in Cloud Firestore with
            HttpOnly server sessions.
          </p>

          {errorMessage && (
            <p role="alert" style={{ color: 'var(--danger)', fontWeight: 600, marginBlockEnd: '1rem' }}>
              {errorMessage}
            </p>
          )}
          {statusMessage && (
            <p role="status" style={{ color: 'var(--text-muted)', marginBlockEnd: '1rem' }}>
              {statusMessage}
            </p>
          )}

          <button
            type="button"
            className="btn btn-primary"
            style={{ inlineSize: '100%' }}
            onClick={handleGoogleSignIn}
            disabled={submitting}
          >
            {submitting ? 'Signing in...' : 'Continue with Google'}
          </button>
        </section>
      </main>
    </div>
  );
}
