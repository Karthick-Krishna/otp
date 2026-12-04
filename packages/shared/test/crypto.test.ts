import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptSecret,
  encryptSecret,
  generateApiKey,
  generateNumericOtp,
  hashApiKey,
  hashOtpCode,
  maskRecipient,
  signInternalRequest,
  verifyInternalRequestSignature,
  verifyOtpCodeHash,
} from '../dist/crypto.js';

const TEST_PEPPER = 'super_secret_pepper_for_testing_123456';
const MASTER_KEY = 'master_encryption_key_32_bytes_minimum_xyz';

test('OTP generation and timing-safe HMAC verification', () => {
  const code = generateNumericOtp(6);
  assert.match(code, /^\d{6}$/);
  const hash = hashOtpCode('chl_123', code, TEST_PEPPER);
  assert.equal(verifyOtpCodeHash('chl_123', code, hash, TEST_PEPPER), true);
  assert.equal(verifyOtpCodeHash('chl_123', '000000', hash, TEST_PEPPER), code === '000000');
  assert.equal(verifyOtpCodeHash('chl_other', code, hash, TEST_PEPPER), false);
});

test('API key generation and hashing', () => {
  const { rawKey, keyPrefix } = generateApiKey('production');
  assert.ok(rawKey.startsWith('otp_live_'));
  assert.equal(keyPrefix, rawKey.slice(0, 16));
  const h1 = hashApiKey(rawKey, TEST_PEPPER);
  const h2 = hashApiKey(rawKey, TEST_PEPPER);
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);
});

test('AES-256-GCM encryption round-trip', () => {
  const secret = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----';
  const encrypted = encryptSecret(secret, MASTER_KEY);
  assert.notEqual(encrypted, secret);
  assert.equal(decryptSecret(encrypted, MASTER_KEY), secret);
});

test('Internal HMAC request signing, verification, and replay protection', () => {
  const secret = 'internal_service_hmac_secret_24_chars';
  const seenNonces = new Map<string, number>();
  const body = JSON.stringify({ deliveryId: 'dlv_1', to: 'user@example.com' });
  const headers = signInternalRequest({
    method: 'POST',
    path: '/internal/email/send',
    body,
    secret,
  });

  const first = verifyInternalRequestSignature({
    method: 'POST',
    path: '/internal/email/send',
    body,
    secret,
    timestampHeader: headers['x-otp-timestamp'],
    nonceHeader: headers['x-otp-nonce'],
    signatureHeader: headers['x-otp-signature'],
    seenNonces,
  });
  assert.equal(first.valid, true);

  const replay = verifyInternalRequestSignature({
    method: 'POST',
    path: '/internal/email/send',
    body,
    secret,
    timestampHeader: headers['x-otp-timestamp'],
    nonceHeader: headers['x-otp-nonce'],
    signatureHeader: headers['x-otp-signature'],
    seenNonces,
  });
  assert.equal(replay.valid, false);
  assert.match(replay.reason ?? '', /Replay/);
});

test('Recipient masking hides PII', () => {
  assert.equal(maskRecipient('alice@example.com', 'email'), 'al***@example.com');
  assert.equal(maskRecipient('+919876543210', 'sms'), '+91****10');
});
