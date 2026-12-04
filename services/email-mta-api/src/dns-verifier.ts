import dns from 'node:dns/promises';

export interface DnsVerificationInput {
  domain: string;
  dkimSelector: string;
  expectedDkimPublicKeySubstr?: string;
  returnPathDomain: string;
  dedicatedIp?: string;
  expectedReverseDnsHost?: string;
}

export interface DnsVerificationResult {
  spf: boolean;
  dkim: boolean;
  dmarc: boolean;
  mxOrReturnPath: boolean;
  reverseDns: boolean;
  allVerified: boolean;
  details: {
    spfRecords: string[];
    dkimRecords: string[];
    dmarcRecords: string[];
    returnPathRecords: string[];
    ptrRecords: string[];
    errors: string[];
  };
}

export async function verifyDomainDnsRecords(
  input: DnsVerificationInput,
  resolver: Pick<typeof dns, 'resolveTxt' | 'resolveMx' | 'resolve4' | 'reverse'> = dns
): Promise<DnsVerificationResult> {
  const errors: string[] = [];
  let spfRecords: string[] = [];
  let dkimRecords: string[] = [];
  let dmarcRecords: string[] = [];
  let returnPathRecords: string[] = [];
  let ptrRecords: string[] = [];

  try {
    const txts = await resolver.resolveTxt(input.domain);
    spfRecords = txts.map((chunks) => chunks.join(''));
  } catch (err) {
    errors.push(`SPF lookup failed for ${input.domain}: ${(err as Error).message}`);
  }
  const spf = spfRecords.some((rec) => {
    if (!rec.toLowerCase().includes('v=spf1')) return false;
    if (input.dedicatedIp) {
      return rec.includes(input.dedicatedIp) || rec.includes('include:');
    }
    return true;
  });

  const dkimHost = `${input.dkimSelector}._domainkey.${input.domain}`;
  try {
    const txts = await resolver.resolveTxt(dkimHost);
    dkimRecords = txts.map((chunks) => chunks.join(''));
  } catch (err) {
    errors.push(`DKIM lookup failed for ${dkimHost}: ${(err as Error).message}`);
  }
  const dkim = dkimRecords.some((rec) => {
    const hasPrefix = rec.includes('v=DKIM1') && rec.includes('p=');
    if (!hasPrefix) return false;
    if (input.expectedDkimPublicKeySubstr) {
      return rec.includes(input.expectedDkimPublicKeySubstr);
    }
    return true;
  });

  const dmarcHost = `_dmarc.${input.domain}`;
  try {
    const txts = await resolver.resolveTxt(dmarcHost);
    dmarcRecords = txts.map((chunks) => chunks.join(''));
  } catch (err) {
    errors.push(`DMARC lookup failed for ${dmarcHost}: ${(err as Error).message}`);
  }
  const dmarc = dmarcRecords.some((rec) => rec.toUpperCase().includes('V=DMARC1'));

  let mxOrReturnPath = false;
  try {
    const mx = await resolver.resolveMx(input.returnPathDomain);
    if (mx.length > 0) {
      returnPathRecords = mx.map((m) => `${m.priority} ${m.exchange}`);
      mxOrReturnPath = true;
    }
  } catch {
    try {
      const a = await resolver.resolve4(input.returnPathDomain);
      if (a.length > 0) {
        returnPathRecords = a;
        mxOrReturnPath = true;
      }
    } catch (err) {
      errors.push(`Return-Path lookup failed for ${input.returnPathDomain}: ${(err as Error).message}`);
    }
  }

  let reverseDns = false;
  if (input.dedicatedIp && input.expectedReverseDnsHost) {
    try {
      ptrRecords = await resolver.reverse(input.dedicatedIp);
      const expected = input.expectedReverseDnsHost.toLowerCase().replace(/\.$/, '');
      reverseDns = ptrRecords.some((p) => p.toLowerCase().replace(/\.$/, '') === expected);
    } catch (err) {
      errors.push(`PTR lookup failed for ${input.dedicatedIp}: ${(err as Error).message}`);
    }
  } else {
    reverseDns = true;
  }

  const allVerified = spf && dkim && dmarc && mxOrReturnPath && reverseDns;
  return {
    spf,
    dkim,
    dmarc,
    mxOrReturnPath,
    reverseDns,
    allVerified,
    details: {
      spfRecords,
      dkimRecords,
      dmarcRecords,
      returnPathRecords,
      ptrRecords,
      errors,
    },
  };
}
