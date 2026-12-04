import { NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME } from '@/lib/server/auth';

export async function POST() {
  const response = NextResponse.json({ authenticated: false });
  // Clear only the session cookie — avoid Clear-Site-Data "storage"/"cache" which can
  // stall/freeze open Firebase IndexedDB connections during logout navigation.
  response.cookies.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  return response;
}
