import { NextResponse } from 'next/server';
import { FirebaseAdminConfigError, getAdminFirestore } from '@otp-platform/shared';
import { getAuthenticatedSessionFromRequest } from '@/lib/server/auth';

function toMillis(ts: unknown): number {
  if (ts && typeof (ts as { toMillis?: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return 0;
}

export async function GET(request: Request) {
  let session;
  try {
    session = await getAuthenticatedSessionFromRequest(request);
  } catch (err) {
    if (err instanceof FirebaseAdminConfigError) {
      return NextResponse.json(
        { error: 'FIREBASE_ADMIN_CREDENTIALS_MISSING', message: err.message },
        { status: 503 }
      );
    }
    throw err;
  }
  if (!session) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }

  const db = getAdminFirestore();
  // Query by orgId (single-field automatic index) and sort in memory so dashboard
  // works immediately even before composite indexes finish building.
  const [
    orgSnap,
    projectsSnap,
    keysSnap,
    domainsSnap,
    sendersSnap,
    deliveriesSnap,
    analyticsSnap,
    settingsSnap,
  ] = await Promise.all([
    db.collection('organizations').doc(session.orgId).get(),
    db.collection('projects').where('orgId', '==', session.orgId).get(),
    db.collection('apiKeys').where('orgId', '==', session.orgId).get(),
    db.collection('emailDomains').where('orgId', '==', session.orgId).get(),
    db.collection('smsSenders').where('orgId', '==', session.orgId).get(),
    db.collection('deliveryRecords').where('orgId', '==', session.orgId).limit(100).get(),
    db.collection('usageAnalytics').where('orgId', '==', session.orgId).limit(60).get(),
    db.collection('customerSettings').doc(session.orgId).get(),
  ]);

  const projects = projectsSnap.docs
    .map((d) => d.data())
    .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));

  // Explicitly strip keyHash before sending API key metadata to the browser
  const apiKeys = keysSnap.docs
    .map((doc) => doc.data())
    .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt))
    .map((data) => ({
      id: data.id,
      projectId: data.projectId,
      name: data.name,
      keyPrefix: data.keyPrefix,
      environment: data.environment,
      scopes: data.scopes,
      revokedAt: data.revokedAt ? data.revokedAt.toDate().toISOString() : null,
      lastUsedAt: data.lastUsedAt ? data.lastUsedAt.toDate().toISOString() : null,
      createdAt: data.createdAt ? data.createdAt.toDate().toISOString() : null,
    }));

  const emailDomains = domainsSnap.docs
    .map((d) => d.data())
    .filter((d) => !d.hiddenFromUsers && !d.isSystemDefault && d.id !== 'dom_default_coralgenz')
    .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));

  const smsSenders = sendersSnap.docs
    .map((d) => d.data())
    .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));

  const deliveries = deliveriesSnap.docs
    .map((doc) => doc.data())
    .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt))
    .slice(0, 50)
    .map((d) => ({
      id: d.id,
      projectId: d.projectId,
      challengeId: d.challengeId,
      channel: d.channel,
      recipientMasked: d.recipientMasked,
      status: d.status,
      attempts: d.attempts,
      providerMessageId: d.providerMessageId,
      providerRoute: d.providerRoute,
      errorCode: d.errorCode,
      errorMessage: d.errorMessage,
      createdAt: d.createdAt ? d.createdAt.toDate().toISOString() : null,
      updatedAt: d.updatedAt ? d.updatedAt.toDate().toISOString() : null,
    }));

  const analytics = analyticsSnap.docs
    .map((d) => d.data())
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
    .slice(0, 30);

  const defaultFromEmail =
    process.env.SMTP_FROM_EMAIL ||
    process.env.DEFAULT_FROM_EMAIL ||
    process.env.SMTP_USER ||
    'contact@coralgenz.net';

  return NextResponse.json({
    session,
    defaultFromEmail,
    organization: orgSnap.data() ?? null,
    projects,
    apiKeys,
    emailDomains,
    smsSenders,
    deliveries,
    analytics,
    settings: settingsSnap.data() ?? null,
  });
}
