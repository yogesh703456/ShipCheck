import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { isUsername, normalizeUsername } from '@/lib/usernames';
import { getTrustedClientIp, hashPreviousRateLimitKeys, hashRateLimitKey } from '@/lib/security';
import { readBoundedJson, requireSameOrigin } from '@/lib/auth';

const Schema = z.object({ username: z.string().min(2).max(39), password: z.string().min(1).max(256) });
const INVALID = 'Invalid username or password.';

export async function POST(request: NextRequest) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const body = await readBoundedJson(request, 16_384);
  if (body.response) return body.response;
  const parsed = Schema.safeParse(body.data);
  if (!parsed.success || !isUsername(parsed.data.username)) return NextResponse.json({ error: INVALID }, { status: 401 });
  const admin = createAdminClient();
  try {
    const limit = await admin.rpc('consume_shipcheck_auth_attempt', {
      p_username_key: hashRateLimitKey('username', normalizeUsername(parsed.data.username)),
      p_ip_key: hashRateLimitKey('ip', getTrustedClientIp(request)),
      p_username_previous_key: hashPreviousRateLimitKeys('username', normalizeUsername(parsed.data.username)),
      p_ip_previous_key: hashPreviousRateLimitKeys('ip', getTrustedClientIp(request)),
      p_username_limit: 5,
      p_ip_limit: 10,
      p_window_seconds: 60,
    });
    if (limit.error) throw new Error('rate limiter unavailable');
    if (!limit.data) return NextResponse.json({ error: 'Too many attempts. Wait a minute and try again.' }, { status: 429 });
  } catch {
    return NextResponse.json({ error: 'Sign-in is temporarily unavailable. Please try again later.' }, { status: 503 });
  }
  // Server-only: neither existence nor the resolved email is returned.
  const { data: profile } = await admin.from('profiles').select('email').eq('username_normalized', normalizeUsername(parsed.data.username)).maybeSingle();
  if (!profile?.email) return NextResponse.json({ error: INVALID }, { status: 401 });
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email: profile.email, password: parsed.data.password });
  if (error || !data.user) return NextResponse.json({ error: INVALID }, { status: 401 });
  return NextResponse.json({ ok: true });
}
