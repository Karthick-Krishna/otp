import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { Timestamp } from 'firebase-admin/firestore';
import {
  getAdminAuth,
  getAdminFirestore,
  type CustomerSettingsDoc,
  type OrganizationDoc,
  type ProjectDoc,
  type UserDoc,
} from '@otp-platform/shared';

export const SESSION_COOKIE_NAME =
  process.env.NODE_ENV === 'production' ? '__Host-session' : 'otp_session';

export interface AuthenticatedSession {
  uid: string;
  email: string;
  displayName: string;
  firstName: string;
  lastName: string;
  photoURL: string;
  orgId: string;
  orgRole: 'owner' | 'admin' | 'member';
}

function splitDisplayName(displayName: string, email: string): { firstName: string; lastName: string } {
  const clean = displayName.trim();
  if (clean) {
    const parts = clean.split(/\s+/);
    return {
      firstName: parts[0].slice(0, 80),
      lastName: parts.slice(1).join(' ').slice(0, 80),
    };
  }
  const local = (email.split('@')[0] || 'User').slice(0, 80);
  return { firstName: local, lastName: '' };
}

export async function getAuthenticatedSessionFromRequest(
  request?: Request
): Promise<AuthenticatedSession | null> {
  const auth = getAdminAuth();
  let uid: string | null = null;
  let email = '';
  let displayName = '';
  let photoURL = '';

  // 1. Check Authorization: Bearer <Firebase ID Token>
  const authHeader = request?.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const idToken = authHeader.slice(7).trim();
    if (idToken) {
      try {
        const decoded = await auth.verifyIdToken(idToken, true);
        uid = decoded.uid;
        email = decoded.email || '';
        displayName = (decoded.name as string) || '';
        photoURL = (decoded.picture as string) || '';
      } catch {
        return null;
      }
    }
  }

  // 2. Fallback to secure HttpOnly Firebase session cookie
  if (!uid) {
    const cookieStore = await cookies();
    const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (!sessionCookie) return null;
    try {
      const decoded = await auth.verifySessionCookie(sessionCookie, true);
      uid = decoded.uid;
      email = decoded.email || '';
      displayName = (decoded.name as string) || '';
      photoURL = (decoded.picture as string) || '';
    } catch {
      return null;
    }
  }

  const org = await ensureUserAndOrganization(uid, email, displayName, photoURL, false);
  const { firstName, lastName } = splitDisplayName(displayName, email);
  return {
    uid,
    email,
    displayName: displayName || email.split('@')[0] || 'Customer',
    firstName,
    lastName,
    photoURL,
    orgId: org.id,
    orgRole: org.memberRoles[uid] || 'member',
  };
}

export async function ensureUserAndOrganization(
  uid: string,
  email: string,
  displayName: string,
  photoURL = '',
  recordLogin = true
): Promise<OrganizationDoc> {
  const db = getAdminFirestore();
  const userRef = db.collection('users').doc(uid);
  const nowTs = Timestamp.now();
  const { firstName, lastName } = splitDisplayName(displayName, email);

  const userSnap = await userRef.get();
  if (userSnap.exists) {
    const userDoc = userSnap.data() as UserDoc;
    if (recordLogin) {
      await userRef.update({
        email: email || userDoc.email,
        displayName: (displayName || userDoc.displayName).slice(0, 120),
        firstName: userDoc.firstName ?? firstName,
        lastName: userDoc.lastName ?? lastName,
        photoURL: photoURL || userDoc.photoURL || '',
        lastLoginAt: nowTs,
        updatedAt: nowTs,
      }).catch(() => undefined);
    }

    if (userDoc.orgIds.length > 0) {
      const orgId = userDoc.orgIds[0];
      const orgSnap = await db.collection('organizations').doc(orgId).get();
      if (orgSnap.exists) {
        // Ensure every org has at least one default project so users are never blocked
        const prjSnap = await db.collection('projects').where('orgId', '==', orgId).limit(1).get();
        if (prjSnap.empty) {
          const defaultPrjId = `prj_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
          const defaultProject: ProjectDoc = {
            id: defaultPrjId,
            orgId,
            name: 'Default Project',
            environment: 'production',
            status: 'active',
            otpConfig: {
              codeLength: 6,
              ttlSeconds: 300,
              maxAttempts: 5,
              rateLimitPerHour: 20,
            },
            defaultEmailDomainId: null,
            defaultSmsSenderId: null,
            createdAt: nowTs,
            updatedAt: nowTs,
          };
          await db.collection('projects').doc(defaultPrjId).set(defaultProject);
        }
        return orgSnap.data() as OrganizationDoc;
      }
    }
  }

  const orgId = `org_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const orgName = displayName ? `${displayName} Workspace` : email ? `${email.split('@')[0]} Workspace` : 'My Workspace';
  const defaultPrjId = `prj_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

  const newOrg: OrganizationDoc = {
    id: orgId,
    name: orgName.slice(0, 100),
    ownerUid: uid,
    memberUids: [uid],
    memberRoles: { [uid]: 'owner' },
    plan: 'starter',
    status: 'active',
    createdAt: nowTs,
    updatedAt: nowTs,
  };

  const newSettings: CustomerSettingsDoc = {
    orgId,
    defaultSenderFirstName: 'Coralgenz',
    defaultSenderLastName: 'Verification',
    webhookUrl: '',
    alertEmail: email || '',
    defaultCountryCode: '+91',
    dltEntityId: '',
    updatedAt: nowTs,
  };

  const defaultProject: ProjectDoc = {
    id: defaultPrjId,
    orgId,
    name: 'Default Project',
    environment: 'production',
    status: 'active',
    otpConfig: {
      codeLength: 6,
      ttlSeconds: 300,
      maxAttempts: 5,
      rateLimitPerHour: 20,
    },
    defaultEmailDomainId: null,
    defaultSmsSenderId: null,
    createdAt: nowTs,
    updatedAt: nowTs,
  };

  await db.runTransaction(async (tx) => {
    const freshUser = await tx.get(userRef);
    if (freshUser.exists && ((freshUser.data() as UserDoc).orgIds?.length ?? 0) > 0) {
      return;
    }
    tx.set(db.collection('organizations').doc(orgId), newOrg);
    tx.set(db.collection('customerSettings').doc(orgId), newSettings);
    tx.set(db.collection('projects').doc(defaultPrjId), defaultProject);
    tx.set(userRef, {
      uid,
      email: email || `${uid}@users.local`,
      displayName: (displayName || email.split('@')[0] || 'Customer').slice(0, 120),
      firstName,
      lastName,
      photoURL,
      role: 'customer',
      orgIds: [orgId],
      lastLoginAt: nowTs,
      createdAt: nowTs,
      updatedAt: nowTs,
    } satisfies UserDoc);
  });

  const resolved = await userRef.get();
  const resolvedUser = resolved.data() as UserDoc;
  const orgSnap = await db.collection('organizations').doc(resolvedUser.orgIds[0]).get();
  return orgSnap.data() as OrganizationDoc;
}
