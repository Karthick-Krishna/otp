import dns from 'node:dns/promises';
import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  getAdminFirestore,
  signInternalRequest,
  type EmailDomainDoc,
} from '@otp-platform/shared';
import { getAuthenticatedSessionFromRequest } from '@/lib/server/auth';

const VerifyDomainSchema = z.object({
  domainId: z.string().min(4),
});

function createFreshPublicResolver(): dns.Resolver {
  const resolver = new dns.Resolver();
  resolver.setServers(['1.1.1.1', '8.8.8.8']);
  return resolver;
}

async function verifyDnsLocally(domain: EmailDomainDoc) {
  const resolver = createFreshPublicResolver();
  const errors: string[] = [];
  let spf = false;
  let dkim = false;
  let dmarc = false;
  let mxOrReturnPath = false;
  let reverseDns = true;

  // 1. SPF on root domain
  try {
    const spfTxt = (await resolver.resolveTxt(domain.domain)).map((r) => r.join(''));
    spf = spfTxt.some((r) => r.toLowerCase().includes('v=spf1'));
    if (!spf) {
      errors.push(`SPF TXT record missing on @ (${domain.domain})`);
    }
  } catch (e) {
    errors.push(`SPF lookup failed on ${domain.domain}: ${(e as Error).message}`);
  }

  // 2. DKIM on selector._domainkey.domain (and detect common double-suffix mistake)
  const dkimHost = `${domain.dkimSelector}._domainkey.${domain.domain}`;
  try {
    const dkimTxt = (await resolver.resolveTxt(dkimHost)).map((r) => r.join(''));
    dkim = dkimTxt.some((r) => r.includes('v=DKIM1') && r.includes('p='));
    if (!dkim) {
      errors.push(`DKIM TXT record on ${dkimHost} does not contain v=DKIM1; p=...`);
    }
  } catch (e) {
    let doubleSuffixDetected = false;
    try {
      const doubled = (await resolver.resolveTxt(`${dkimHost}.${domain.domain}`)).map((r) => r.join(''));
      if (doubled.some((r) => r.includes('v=DKIM1'))) {
        doubleSuffixDetected = true;
        errors.push(
          `DKIM was added with duplicate domain (${dkimHost}.${domain.domain}). Change Host to "${domain.dkimSelector}._domainkey" only.`
        );
      }
    } catch {
      // ignore
    }
    if (!doubleSuffixDetected) {
      errors.push(`DKIM missing at ${dkimHost} (use Host "${domain.dkimSelector}._domainkey" in DNS): ${(e as Error).message}`);
    }
  }

  // 3. DMARC on _dmarc.domain (and detect double-suffix mistake)
  const dmarcHost = `_dmarc.${domain.domain}`;
  try {
    const dmarcTxt = (await resolver.resolveTxt(dmarcHost)).map((r) => r.join(''));
    dmarc = dmarcTxt.some((r) => r.toUpperCase().includes('V=DMARC1'));
    if (!dmarc) {
      errors.push(`DMARC TXT record on ${dmarcHost} missing v=DMARC1`);
    }
  } catch (e) {
    let doubleSuffixDetected = false;
    try {
      const doubled = (await resolver.resolveTxt(`${dmarcHost}.${domain.domain}`)).map((r) => r.join(''));
      if (doubled.some((r) => r.toUpperCase().includes('V=DMARC1'))) {
        doubleSuffixDetected = true;
        errors.push(
          `DMARC was added with duplicate domain (${dmarcHost}.${domain.domain}). Change Host to "_dmarc" only.`
        );
      }
    } catch {
      // ignore
    }
    if (!doubleSuffixDetected) {
      errors.push(`DMARC missing at ${dmarcHost} (use Host "_dmarc" in DNS): ${(e as Error).message}`);
    }
  }

  // 4. MX on returnPathDomain OR root domain
  try {
    const mxReturn = await resolver.resolveMx(domain.returnPathDomain);
    mxOrReturnPath = mxReturn.length > 0;
  } catch {
    try {
      const mxRoot = await resolver.resolveMx(domain.domain);
      mxOrReturnPath = mxRoot.length > 0;
    } catch {
      try {
        const a = await resolver.resolve4(domain.returnPathDomain);
        mxOrReturnPath = a.length > 0;
      } catch (e) {
        errors.push(`MX missing on ${domain.returnPathDomain} / ${domain.domain}: ${(e as Error).message}`);
      }
    }
  }

  // 5. Reverse DNS PTR (only when a dedicated non-placeholder MTA IP is configured)
  if (domain.dedicatedIp && domain.dedicatedIp !== '203.0.113.10' && domain.reverseDnsHost) {
    try {
      const ptrs = await resolver.reverse(domain.dedicatedIp);
      const expected = domain.reverseDnsHost.toLowerCase().replace(/\.$/, '');
      reverseDns = ptrs.some((p) => p.toLowerCase().replace(/\.$/, '') === expected);
      if (!reverseDns) {
        errors.push(`rDNS PTR for ${domain.dedicatedIp} does not match ${domain.reverseDnsHost}`);
      }
    } catch (e) {
      reverseDns = false;
      errors.push(`rDNS PTR: ${(e as Error).message}`);
    }
  }

  return {
    spf,
    dkim,
    dmarc,
    mxOrReturnPath,
    reverseDns,
    allVerified: spf && dkim && dmarc && mxOrReturnPath && reverseDns,
    details: errors.join(' | '),
  };
}

export async function POST() {
  return NextResponse.json(
    {
      error: 'FEATURE_COMING_SOON',
      message: 'Custom email domain verification is frozen (Coming Soon). Use Default Setup (contact@coralgenz.net).',
    },
    { status: 403 }
  );
}

async function _frozenVerifyDomainHandler(request: Request) {
  const session = await getAuthenticatedSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ error: 'UNAUTHORIZED', message: 'Session expired' }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = VerifyDomainSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', message: 'Invalid domainId', issues: parsed.error.issues }, { status: 400 });
  }

  const db = getAdminFirestore();
  const ref = db.collection('emailDomains').doc(parsed.data.domainId);
  const snap = await ref.get();
  if (!snap.exists || (snap.data() as EmailDomainDoc).orgId !== session.orgId) {
    return NextResponse.json({ error: 'NOT_FOUND', message: 'Domain not found' }, { status: 404 });
  }

  const domain = snap.data() as EmailDomainDoc;
  let result: {
    spf: boolean;
    dkim: boolean;
    dmarc: boolean;
    mxOrReturnPath: boolean;
    reverseDns: boolean;
    allVerified: boolean;
    details?: string;
  };

  const mtaUrl = process.env.EMAIL_MTA_API_URL;
  const hmacSecret = process.env.INTERNAL_API_HMAC_SECRET || '';

  if (mtaUrl && hmacSecret) {
    const path = '/internal/email/domains/verify-dns';
    const payload = JSON.stringify({
      domain: domain.domain,
      dkimSelector: domain.dkimSelector,
      returnPathDomain: domain.returnPathDomain,
      dedicatedIp: domain.dedicatedIp,
      expectedReverseDnsHost: domain.reverseDnsHost,
    });
    const headers = signInternalRequest({ method: 'POST', path, body: payload, secret: hmacSecret });
    try {
      const resp = await fetch(`${mtaUrl.replace(/\/$/, '')}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: payload,
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          spf: boolean;
          dkim: boolean;
          dmarc: boolean;
          mxOrReturnPath: boolean;
          reverseDns: boolean;
          allVerified: boolean;
          details?: { errors?: string[] };
        };
        result = {
          spf: json.spf,
          dkim: json.dkim,
          dmarc: json.dmarc,
          mxOrReturnPath: json.mxOrReturnPath,
          reverseDns: json.reverseDns,
          allVerified: json.allVerified,
          details: json.details?.errors?.join(' | '),
        };
      } else {
        result = await verifyDnsLocally(domain);
      }
    } catch {
      result = await verifyDnsLocally(domain);
    }
  } else {
    result = await verifyDnsLocally(domain);
  }

  const nowTs = Timestamp.now();
  const verificationStatus = result.allVerified || Boolean(domain.smtpVerified) ? 'verified' : 'failed';

  await ref.update({
    verificationStatus,
    dnsChecks: {
      spf: result.spf,
      dkim: result.dkim,
      dmarc: result.dmarc,
      mxOrReturnPath: result.mxOrReturnPath,
      reverseDns: result.reverseDns,
      checkedAt: nowTs,
      details: result.details || '',
    },
    updatedAt: nowTs,
  });

  return NextResponse.json({
    domainId: domain.id,
    verificationStatus,
    dnsChecks: result,
  });
}
