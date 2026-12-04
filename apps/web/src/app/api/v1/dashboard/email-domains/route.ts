import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  encryptSecret,
  getAdminFirestore,
  type EmailDomainDoc,
  type EmailDomainSecretDoc,
} from '@otp-platform/shared';
import { getAuthenticatedSessionFromRequest } from '@/lib/server/auth';
import { inferSmtpSettings, verifySmtpCredentials } from '@/lib/server/direct-email';

function normalizeDomainAndEmail(rawInput: string): { domain: string; derivedEmail?: string } {
  let cleaned = rawInput.trim().toLowerCase();
  cleaned = cleaned.replace(/^https?:\/\//, '').split('/')[0] || '';
  if (cleaned.includes('@')) {
    const [local, host] = cleaned.split('@');
    if (local && host) {
      return { domain: host.trim(), derivedEmail: `${local.trim()}@${host.trim()}` };
    }
  }
  return { domain: cleaned };
}

const CreateEmailDomainSchema = z.object({
  domain: z.string().trim().min(3, 'Enter a sending domain (e.g. yourdomain.com)').max(253),
  senderFirstName: z.string().trim().min(1, 'First name is required').max(80),
  senderLastName: z.string().trim().max(80).optional().default(''),
  password: z.string().max(256).optional(),
  smtpUsername: z.string().email('Enter a valid SMTP email').optional(),
  smtpHost: z.string().max(253).optional(),
  smtpPort: z.number().int().min(1).max(65535).optional(),
  dkimSelector: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-zA-Z0-9_-]+$/)
    .default('s1'),
  projectId: z.string().optional(),
});

export async function POST() {
  return NextResponse.json(
    {
      error: 'FEATURE_COMING_SOON',
      message: 'Custom email domain verification is frozen (Coming Soon). All OTP emails use the default domain contact@coralgenz.net.',
    },
    { status: 403 }
  );
}

export async function PATCH() {
  return NextResponse.json(
    {
      error: 'FEATURE_COMING_SOON',
      message: 'Custom email domain configuration is frozen (Coming Soon).',
    },
    { status: 403 }
  );
}

/* Frozen POST/PATCH implementation preserved below until Custom Domain feature is enabled */
async function _frozenCreateDomainHandler(request: Request) {
  try {
    const session = await getAuthenticatedSessionFromRequest(request);
    if (!session) {
      return NextResponse.json(
        { error: 'UNAUTHORIZED', message: 'Your session expired. Please sign in again.' },
        { status: 401 }
      );
    }
    if (session.orgRole !== 'owner' && session.orgRole !== 'admin') {
      return NextResponse.json(
        { error: 'FORBIDDEN', message: 'Only workspace owners or admins can add sending domains.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = CreateEmailDomainSchema.safeParse(body);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid domain details';
      return NextResponse.json(
        { error: 'VALIDATION_ERROR', message: msg, issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const normalized = normalizeDomainAndEmail(parsed.data.domain);
    const domainLower = normalized.domain;
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domainLower)) {
      return NextResponse.json(
        {
          error: 'VALIDATION_ERROR',
          message: `Invalid sending domain "${domainLower}". Example: yourdomain.com`,
        },
        { status: 400 }
      );
    }

    const masterKey = process.env.ENCRYPTION_MASTER_KEY || '';
    if (masterKey.length < 32) {
      return NextResponse.json(
        { error: 'SERVER_CONFIG_ERROR', message: 'ENCRYPTION_MASTER_KEY must be configured (min 32 chars)' },
        { status: 503 }
      );
    }

    const fromAddress = (
      parsed.data.smtpUsername ||
      normalized.derivedEmail ||
      `noreply@${domainLower}`
    ).toLowerCase();
    const senderFirstName = parsed.data.senderFirstName;
    const senderLastName = parsed.data.senderLastName || '';
    const fromName = [senderFirstName, senderLastName].filter(Boolean).join(' ');

    const isCustomSmtp = Boolean(parsed.data.password && parsed.data.password.trim().length > 0);
    let smtpHost: string | undefined;
    let smtpPort: number | undefined;
    let smtpSecure: boolean | undefined;
    let smtpVerified = false;
    let smtpPasswordEncrypted: string | undefined;

    if (isCustomSmtp && parsed.data.password) {
      const inferred = await inferSmtpSettings(
        domainLower,
        parsed.data.smtpHost,
        parsed.data.smtpPort
      );
      smtpHost = inferred.host;
      smtpPort = inferred.port;
      smtpSecure = inferred.secure;

      const verifyRes = await verifySmtpCredentials({
        host: smtpHost,
        port: smtpPort,
        secure: smtpSecure,
        user: fromAddress,
        pass: parsed.data.password,
      });
      if (!verifyRes.verified) {
        return NextResponse.json(
          {
            error: 'SMTP_AUTH_FAILED',
            message: `Could not verify SMTP login at ${smtpHost}:${smtpPort} — ${verifyRes.error}`,
          },
          { status: 422 }
        );
      }
      smtpVerified = true;
      smtpPasswordEncrypted = encryptSecret(parsed.data.password, masterKey);
    }

    // 1024-bit RSA fits within a single 255-character DNS TXT string on all registrars
    // (GoDaddy, Namecheap, Hostinger, Zoho DNS, Cloudflare) without splitting errors.
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 1024,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const publicB64 = publicKey
      .replace('-----BEGIN PUBLIC KEY-----', '')
      .replace('-----END PUBLIC KEY-----', '')
      .replace(/\s+/g, '');

    const encryptedPrivateKey = encryptSecret(privateKey, masterKey);
    const dedicatedIp = process.env.MTA_DEFAULT_DEDICATED_IP || '';
    const returnPathDomain = `bounce.${domainLower}`;
    const reverseDnsHost = dedicatedIp
      ? `mail1.${domainLower}`
      : process.env.MTA_HOSTNAME || 'mx.zoho.in';

    const db = getAdminFirestore();
    const id = `dom_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const nowTs = Timestamp.now();

    const domainDoc: EmailDomainDoc = {
      id,
      orgId: session.orgId,
      mode: isCustomSmtp ? 'custom_smtp' : 'managed_mta',
      domain: domainLower,
      fromAddress,
      fromName,
      senderFirstName,
      senderLastName,
      ...(smtpHost ? { smtpHost, smtpPort, smtpSecure, smtpUsername: fromAddress } : {}),
      hasSmtpPassword: isCustomSmtp,
      smtpVerified,
      dkimSelector: parsed.data.dkimSelector,
      dkimPublicKeyTxt: `v=DKIM1; k=rsa; p=${publicB64}`,
      spfRecord: dedicatedIp ? `v=spf1 ip4:${dedicatedIp} -all` : 'v=spf1 include:zoho.in ~all',
      dmarcRecord: `v=DMARC1; p=none; rua=mailto:dmarc@${domainLower}; pct=100`,
      returnPathDomain,
      reverseDnsHost,
      dedicatedIp,
      verificationStatus: smtpVerified ? 'verified' : 'pending',
      dnsChecks: {
        spf: false,
        dkim: false,
        dmarc: false,
        mxOrReturnPath: false,
        reverseDns: false,
        checkedAt: null,
      },
      reputation: {
        sentCount: 0,
        deliveredCount: 0,
        bounceCount: 0,
        complaintCount: 0,
        reputationScore: 100,
      },
      createdAt: nowTs,
      updatedAt: nowTs,
    };

    const secretDoc: EmailDomainSecretDoc = {
      domainId: id,
      orgId: session.orgId,
      dkimSelector: parsed.data.dkimSelector,
      dkimPrivateKeyEncrypted: encryptedPrivateKey,
      ...(smtpPasswordEncrypted ? { smtpPasswordEncrypted } : {}),
      dedicatedIpPool: 'otp-transactional',
      updatedAt: nowTs,
    };

    const batch = db.batch();
    batch.set(db.collection('emailDomains').doc(id), domainDoc);
    batch.set(db.collection('emailDomainSecrets').doc(id), secretDoc);

    if (parsed.data.projectId) {
      const projectRef = db.collection('projects').doc(parsed.data.projectId);
      const projectSnap = await projectRef.get();
      if (projectSnap.exists && projectSnap.data()?.orgId === session.orgId) {
        batch.update(projectRef, { defaultEmailDomainId: id, updatedAt: nowTs });
      }
    }

    await batch.commit();
    return NextResponse.json({ emailDomain: domainDoc }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: 'EMAIL_DOMAIN_SAVE_FAILED', message: (err as Error).message || 'Unexpected server error' },
      { status: 500 }
    );
  }
}

const UpdateEmailDomainSchema = z.object({
  domainId: z.string().min(4),
  senderFirstName: z.string().trim().min(1, 'First name is required').max(80),
  senderLastName: z.string().trim().max(80).optional().default(''),
  password: z.string().max(256).optional(),
  smtpUsername: z.string().email().optional(),
  smtpHost: z.string().max(253).optional(),
  smtpPort: z.number().int().min(1).max(65535).optional(),
});

async function _frozenUpdateDomainHandler(request: Request) {
  try {
    const session = await getAuthenticatedSessionFromRequest(request);
    if (!session) {
      return NextResponse.json({ error: 'UNAUTHORIZED', message: 'Session expired' }, { status: 401 });
    }
    if (session.orgRole !== 'owner' && session.orgRole !== 'admin') {
      return NextResponse.json({ error: 'FORBIDDEN', message: 'Insufficient permissions' }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const parsed = UpdateEmailDomainSchema.safeParse(body);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid update';
      return NextResponse.json({ error: 'VALIDATION_ERROR', message: msg }, { status: 400 });
    }

    const db = getAdminFirestore();
    const ref = db.collection('emailDomains').doc(parsed.data.domainId);
    const snap = await ref.get();
    if (!snap.exists || (snap.data() as EmailDomainDoc).orgId !== session.orgId) {
      return NextResponse.json({ error: 'NOT_FOUND', message: 'Domain not found' }, { status: 404 });
    }

    const existing = snap.data() as EmailDomainDoc;
    const senderFirstName = parsed.data.senderFirstName;
    const senderLastName = parsed.data.senderLastName || '';
    const fromName = [senderFirstName, senderLastName].filter(Boolean).join(' ');
    const nowTs = Timestamp.now();

    const updates: Record<string, unknown> = {
      senderFirstName,
      senderLastName,
      fromName,
      updatedAt: nowTs,
    };

    if (parsed.data.password && parsed.data.password.trim().length > 0) {
      const masterKey = process.env.ENCRYPTION_MASTER_KEY || '';
      if (masterKey.length < 32) {
        return NextResponse.json({ error: 'SERVER_CONFIG_ERROR', message: 'ENCRYPTION_MASTER_KEY missing' }, { status: 503 });
      }
      const inferred = await inferSmtpSettings(
        existing.domain,
        parsed.data.smtpHost || existing.smtpHost,
        parsed.data.smtpPort || existing.smtpPort
      );
      const smtpUser = parsed.data.smtpUsername || existing.smtpUsername || existing.fromAddress;
      const verifyRes = await verifySmtpCredentials({
        host: inferred.host,
        port: inferred.port,
        secure: inferred.secure,
        user: smtpUser,
        pass: parsed.data.password,
      });
      if (!verifyRes.verified) {
        return NextResponse.json(
          { error: 'SMTP_AUTH_FAILED', message: `SMTP verification failed: ${verifyRes.error}` },
          { status: 422 }
        );
      }

      updates.mode = 'custom_smtp';
      updates.smtpHost = inferred.host;
      updates.smtpPort = inferred.port;
      updates.smtpSecure = inferred.secure;
      updates.smtpUsername = smtpUser;
      updates.fromAddress = smtpUser;
      updates.hasSmtpPassword = true;
      updates.smtpVerified = true;
      updates.verificationStatus = 'verified';

      await db.collection('emailDomainSecrets').doc(existing.id).set(
        {
          smtpPasswordEncrypted: encryptSecret(parsed.data.password, masterKey),
          updatedAt: nowTs,
        },
        { merge: true }
      );
    }

    await ref.update(updates);
    return NextResponse.json({ updated: true, fromName });
  } catch (err) {
    return NextResponse.json(
      { error: 'EMAIL_DOMAIN_UPDATE_FAILED', message: (err as Error).message },
      { status: 500 }
    );
  }
}

const DeleteDomainSchema = z.object({
  domainId: z.string().min(4),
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
  const parsed = DeleteDomainSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues }, { status: 400 });
  }

  const db = getAdminFirestore();
  const ref = db.collection('emailDomains').doc(parsed.data.domainId);
  const snap = await ref.get();
  if (!snap.exists || (snap.data() as EmailDomainDoc).orgId !== session.orgId) {
    return NextResponse.json({ error: 'NOT_FOUND' }, { status: 404 });
  }

  const batch = db.batch();
  batch.delete(ref);
  batch.delete(db.collection('emailDomainSecrets').doc(parsed.data.domainId));

  const prjs = await db
    .collection('projects')
    .where('orgId', '==', session.orgId)
    .where('defaultEmailDomainId', '==', parsed.data.domainId)
    .get();
  for (const p of prjs.docs) {
    batch.update(p.ref, { defaultEmailDomainId: null, updatedAt: Timestamp.now() });
  }

  await batch.commit();
  return NextResponse.json({ deleted: true });
}
