import test from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase-admin/firestore';
import type { SmsSenderDoc, SmppConnectionDoc } from '@otp-platform/shared';
import { validateAndBuildDltPayload } from '../dist/dlt.js';
import { parseSmppDlrPayload } from '../dist/dlr-parser.js';
import { TpsRateLimiter } from '../dist/rate-limiter.js';
import { selectAuthorizedSmscRoute } from '../dist/smpp-manager.js';

const mockConn: SmppConnectionDoc = {
  id: 'smpp_airtel',
  name: 'Airtel Primary',
  operatorName: 'Airtel India',
  host: 'smpp.operator.example',
  port: 2776,
  useTls: true,
  systemId: 'esme_sys',
  passwordEncrypted: 'enc',
  systemType: 'OTP',
  bindMode: 'transceiver',
  interfaceVersion: '3.4',
  maxTps: 10,
  priority: 1,
  countryPrefixes: ['+91'],
  dltTlvTags: { peIdTag: 0x1400, templateIdTag: 0x1401, telemarketerIdTag: 0x1402 },
  telemarketerId: '1102000000000000001',
  enabled: true,
  updatedAt: Timestamp.now(),
};

const mockSender: SmsSenderDoc = {
  id: 'snd_1',
  orgId: 'org_1',
  senderId: 'OTPMAL',
  countryCode: '+91',
  dltPrincipalEntityId: '1101590000000000001',
  dltHeaderId: 'OTPMAL',
  dltTemplates: [
    {
      templateId: '1107160000000000001',
      name: 'Login OTP',
      contentPattern: 'Your OTP is {#var#}. Valid for {#var#} minutes.',
      approved: true,
    },
  ],
  routeCategory: 'transactional',
  smppConnectionId: 'smpp_airtel',
  maxTps: 10,
  status: 'active',
  createdAt: Timestamp.now(),
  updatedAt: Timestamp.now(),
};

test('Indian DLT validation renders template and attaches PE/Template/TM TLVs', () => {
  const res = validateAndBuildDltPayload({
    recipientPhone: '+919876543210',
    sender: mockSender,
    connection: mockConn,
    dltTemplateId: '1107160000000000001',
    otpCode: '482910',
    expiresInSeconds: 300,
    purpose: 'login',
  });
  assert.equal(res.valid, true);
  assert.equal(res.renderedMessage, 'Your OTP is 482910. Valid for 5 minutes.');
  assert.equal(res.tlvParameters?.length, 3);
  assert.equal(res.tlvParameters?.[0].tag, 0x1400);
  assert.equal(res.tlvParameters?.[1].tag, 0x1401);
});

test('SMPP DLR parser extracts messageId and DELIVRD status', () => {
  const parsed = parseSmppDlrPayload(
    'id:ABC998877 sub:001 dlvrd:001 submit date:2612041410 done date:2612041411 stat:DELIVRD err:000 text:Your OTP'
  );
  assert.ok(parsed);
  assert.equal(parsed.messageId, 'ABC998877');
  assert.equal(parsed.delivered, true);
  assert.equal(parsed.finalFailure, false);
});

test('TPS rate limiter enforces burst capacity', () => {
  const limiter = new TpsRateLimiter(2, 1000);
  assert.equal(limiter.tryConsume(1000), true);
  assert.equal(limiter.tryConsume(1000), true);
  assert.equal(limiter.tryConsume(1000), false);
  assert.equal(limiter.tryConsume(1600), true);
});

test('Route selection fails closed when no SMSC is bound', () => {
  const selected = selectAuthorizedSmscRoute([{ config: mockConn, bound: false }], 'smpp_airtel', '+919876543210');
  assert.equal(selected, null);
});
