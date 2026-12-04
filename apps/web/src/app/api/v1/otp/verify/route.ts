import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  authenticateApiKey,
  getAdminFirestore,
  OtpPlatformError,
  verifyOtpChallengeTransaction,
} from '@otp-platform/shared';

const VerifyOtpSchema = z.object({
  challengeId: z.string().min(6),
  code: z.string().regex(/^\d{4,8}$/, 'OTP code must be 4-8 digits'),
});

export async function POST(request: Request) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'MISSING_API_KEY' }, { status: 401 });
  }
  const rawKey = authHeader.slice(7).trim();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = VerifyOtpSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues }, { status: 400 });
  }

  const apiKeyPepper = process.env.API_KEY_HASH_PEPPER || '';
  const otpPepper = process.env.OTP_HASH_PEPPER || '';
  const db = getAdminFirestore();

  try {
    const { project } = await authenticateApiKey(db, rawKey, 'otp:verify', apiKeyPepper);
    const result = await verifyOtpChallengeTransaction(db, {
      projectId: project.id,
      challengeId: parsed.data.challengeId,
      code: parsed.data.code,
      otpPepper,
    });

    const status = result.verified
      ? 200
      : result.reason === 'not_found'
        ? 404
        : result.reason === 'max_attempts_exceeded'
          ? 429
          : 400;

    return NextResponse.json(result, { status });
  } catch (err) {
    if (err instanceof OtpPlatformError) {
      return NextResponse.json({ error: err.code, message: err.message }, { status: err.statusCode });
    }
    return NextResponse.json({ error: 'INTERNAL_ERROR', message: (err as Error).message }, { status: 500 });
  }
}
