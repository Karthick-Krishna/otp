import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyDomainDnsRecords } from '../dist/dns-verifier.js';
import { computeReputationScore } from '../dist/server.js';

test('DNS verifier validates SPF, DKIM, DMARC, Return-Path, and PTR records', async () => {
  const mockResolver = {
    resolveTxt: async (host: string) => {
      if (host === 'auth.example.com') return [['v=spf1 ip4:203.0.113.10 -all']];
      if (host === 's1._domainkey.auth.example.com') return [['v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A']];
      if (host === '_dmarc.auth.example.com') return [['v=DMARC1; p=quarantine; rua=mailto:dmarc@example.com']];
      return [];
    },
    resolveMx: async () => [{ exchange: 'mx.auth.example.com', priority: 10 }],
    resolve4: async () => ['203.0.113.10'],
    reverse: async () => ['mail1.auth.example.com'],
  };

  const res = await verifyDomainDnsRecords(
    {
      domain: 'auth.example.com',
      dkimSelector: 's1',
      returnPathDomain: 'bounce.auth.example.com',
      dedicatedIp: '203.0.113.10',
      expectedReverseDnsHost: 'mail1.auth.example.com',
    },
    mockResolver
  );

  assert.equal(res.spf, true);
  assert.equal(res.dkim, true);
  assert.equal(res.dmarc, true);
  assert.equal(res.mxOrReturnPath, true);
  assert.equal(res.reverseDns, true);
  assert.equal(res.allVerified, true);
});

test('Reputation score penalizes high bounce and complaint rates', () => {
  assert.equal(computeReputationScore({ sentCount: 1000, bounceCount: 0, complaintCount: 0 }), 100);
  const degraded = computeReputationScore({ sentCount: 1000, bounceCount: 50, complaintCount: 5 });
  assert.ok(degraded < 70);
});
