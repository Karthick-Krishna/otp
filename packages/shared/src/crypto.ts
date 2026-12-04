import { createCipheriv, createDecipheriv, createHmac, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export function generateNumericOtp(length = 6): string {
  if (length < 4 || length > 8) {
    throw new Error('OTP length must be between 4 and 8 digits');
  }
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += String(randomInt(0, 10));
  }
  return code;
}

export function hashOtpCode(challengeId: string, otpCode: string, pepper: string): string {
  if (!pepper || pepper.length < 16) {
    throw new Error('OTP_HASH_PEPPER must be configured and at least 16 characters');
  }
  return createHmac('sha256', pepper)
    .update(`${challengeId}:${otpCode}`)
    .digest('hex');
}

export function verifyOtpCodeHash(challengeId: string, submittedCode: string, expectedHashHex: string, pepper: string): boolean {
  const actualHex = hashOtpCode(challengeId, submittedCode, pepper);
  const actualBuf = Buffer.from(actualHex, 'hex');
  const expectedBuf = Buffer.from(expectedHashHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function hashRecipient(recipient: string, pepper: string): string {
  return createHmac('sha256', pepper)
    .update(recipient.trim().toLowerCase())
    .digest('hex');
}

export function maskRecipient(recipient: string, channel: 'email' | 'sms'): string {
  const trimmed = recipient.trim();
  if (channel === 'email') {
    const [local, domain] = trimmed.split('@');
    if (!local || !domain) return '***';
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}***@${domain}`;
  }
  if (trimmed.length <= 4) return '****';
  return `${trimmed.slice(0, 3)}****${trimmed.slice(-2)}`;
}

export function generateApiKey(environment: 'sandbox' | 'production'): {
  rawKey: string;
  keyPrefix: string;
} {
  const prefix = environment === 'production' ? 'otp_live_' : 'otp_test_';
  const token = randomBytes(24).toString('base64url');
  const rawKey = `${prefix}${token}`;
  return {
    rawKey,
    keyPrefix: rawKey.slice(0, 16),
  };
}

export function hashApiKey(rawKey: string, pepper: string): string {
  if (!pepper || pepper.length < 16) {
    throw new Error('API_KEY_HASH_PEPPER must be configured and at least 16 characters');
  }
  return createHmac('sha256', pepper).update(rawKey).digest('hex');
}

function deriveEncryptionKey(masterKey: string): Buffer {
  if (!masterKey || masterKey.length < 32) {
    throw new Error('ENCRYPTION_MASTER_KEY must be at least 32 characters');
  }
  return createHash('sha256').update(masterKey).digest();
}

export function encryptSecret(plaintext: string, masterKey: string): string {
  const key = deriveEncryptionKey(masterKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptSecret(ciphertext: string, masterKey: string): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted secret envelope');
  }
  const [ivB64, tagB64, payloadB64] = parts;
  const key = deriveEncryptionKey(masterKey);
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const payload = Buffer.from(payloadB64, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(payload), decipher.final()]);
  return decrypted.toString('utf8');
}

export interface SignedRequestHeaders {
  'x-otp-timestamp': string;
  'x-otp-nonce': string;
  'x-otp-signature': string;
}

export function signInternalRequest(params: {
  method: string;
  path: string;
  body: string;
  secret: string;
  timestampMs?: number;
  nonce?: string;
}): SignedRequestHeaders {
  if (!params.secret || params.secret.length < 24) {
    throw new Error('INTERNAL_API_HMAC_SECRET must be at least 24 characters');
  }
  const timestamp = String(params.timestampMs ?? Date.now());
  const nonce = params.nonce ?? randomBytes(16).toString('hex');
  const bodyHash = createHash('sha256').update(params.body).digest('hex');
  const canonical = `${timestamp}\n${nonce}\n${params.method.toUpperCase()}\n${params.path}\n${bodyHash}`;
  const signature = createHmac('sha256', params.secret).update(canonical).digest('hex');
  return {
    'x-otp-timestamp': timestamp,
    'x-otp-nonce': nonce,
    'x-otp-signature': signature,
  };
}

export function verifyInternalRequestSignature(params: {
  method: string;
  path: string;
  body: string;
  secret: string;
  timestampHeader: string | undefined;
  nonceHeader: string | undefined;
  signatureHeader: string | undefined;
  maxClockSkewMs?: number;
  seenNonces?: Map<string, number>;
}): { valid: boolean; reason?: string } {
  const {
    method,
    path,
    body,
    secret,
    timestampHeader,
    nonceHeader,
    signatureHeader,
    maxClockSkewMs = 300_000,
    seenNonces,
  } = params;

  if (!secret || secret.length < 24) {
    return { valid: false, reason: 'Server HMAC secret not configured' };
  }
  if (!timestampHeader || !nonceHeader || !signatureHeader) {
    return { valid: false, reason: 'Missing authentication signature headers' };
  }
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts)) {
    return { valid: false, reason: 'Invalid timestamp header' };
  }
  const now = Date.now();
  if (Math.abs(now - ts) > maxClockSkewMs) {
    return { valid: false, reason: 'Request timestamp outside allowed window' };
  }
  if (nonceHeader.length < 16 || nonceHeader.length > 128) {
    return { valid: false, reason: 'Invalid nonce' };
  }
  if (seenNonces) {
    for (const [k, exp] of seenNonces.entries()) {
      if (exp < now) seenNonces.delete(k);
    }
    if (seenNonces.has(nonceHeader)) {
      return { valid: false, reason: 'Replay detected (duplicate nonce)' };
    }
  }

  const bodyHash = createHash('sha256').update(body).digest('hex');
  const canonical = `${timestampHeader}\n${nonceHeader}\n${method.toUpperCase()}\n${path}\n${bodyHash}`;
  const expectedHex = createHmac('sha256', secret).update(canonical).digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(signatureHeader, 'hex');

  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    return { valid: false, reason: 'Invalid HMAC signature' };
  }

  if (seenNonces) {
    seenNonces.set(nonceHeader, now + maxClockSkewMs);
  }
  return { valid: true };
}
