import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

function safeInternalPath(value: string | null) {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/dashboard';
  return value;
}

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code');
  const tokenHash = request.nextUrl.searchParams.get('token_hash');
  const rawType = request.nextUrl.searchParams.get('type');
  const allowedOtpTypes = ['recovery', 'email', 'signup', 'invite', 'magiclink', 'email_change'] as const;
  const type = allowedOtpTypes.find((candidate) => candidate === rawType);
  const next = safeInternalPath(request.nextUrl.searchParams.get('next'));
  const supabase = await createClient();

  if (!code && !tokenHash) {
    const destination = next === '/auth/reset-password' ? '/auth/forgot-password' : '/login';
    const url = new URL(destination, request.url);
    url.searchParams.set('error', 'auth_callback');
    return NextResponse.redirect(url);
  }

  let error: Error | null = null;
  if (code) {
    const result = await supabase.auth.exchangeCodeForSession(code);
    error = result.error;
  } else if (tokenHash && type) {
    const result = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    error = result.error;
  } else {
    error = new Error('Unsupported or missing authentication token type.');
  }

  if (error) {
    const destination = next === '/auth/reset-password' ? '/auth/forgot-password' : '/login';
    const url = new URL(destination, request.url);
    url.searchParams.set('error', 'auth_callback');
    return NextResponse.redirect(url);
  }
  return NextResponse.redirect(new URL(next, request.url));
}
