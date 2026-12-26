import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function getCurrentUser() {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return { user: null, supabase, aal: null };
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  return { user: data.user, supabase, aal };
}

export async function requireUser(options: { mfa?: boolean } = {}) {
  const auth = await getCurrentUser();
  if (!auth.user) {
    return { user: null, supabase: auth.supabase, response: NextResponse.json({ error: 'Authentication required.' }, { status: 401 }) };
  }
  if (options.mfa !== false && auth.aal?.currentLevel === 'aal1' && auth.aal?.nextLevel === 'aal2') {
    return { user: null, supabase: auth.supabase, response: NextResponse.json({ error: 'MFA verification required.', code: 'MFA_REQUIRED' }, { status: 403 }) };
  }
  return { user: auth.user, supabase: auth.supabase, response: null };
}

export async function getOptionalUser() {
  const auth = await getCurrentUser();
  if (auth.user && auth.aal?.currentLevel === 'aal1' && auth.aal?.nextLevel === 'aal2') {
    return {
      user: null,
      response: NextResponse.json({ error: 'MFA verification required.', code: 'MFA_REQUIRED' }, { status: 403 }),
    };
  }
  return { user: auth.user, response: null };
}

export function requireSameOrigin(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (!origin) return null;
  try {
    const requestOrigin = req.nextUrl.origin;
    const configuredOrigin = process.env.NEXT_PUBLIC_APP_URL ? new URL(process.env.NEXT_PUBLIC_APP_URL).origin : requestOrigin;
    const receivedOrigin = new URL(origin).origin;
    if (receivedOrigin !== requestOrigin && receivedOrigin !== configuredOrigin) {
      return NextResponse.json({ error: 'Cross-origin request blocked.' }, { status: 403 });
    }
  } catch {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }
  return null;
}

export function requireRequestBodyLimit(req: NextRequest, maxBytes: number) {
  const contentLength = req.headers.get("content-length");
  if (!contentLength) return null;
  const parsed = Number(contentLength);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (parsed > maxBytes) {
    return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
  }
  return null;
}

export async function readBoundedJson(
  req: NextRequest,
  maxBytes: number,
): Promise<{ data: unknown; response: NextResponse | null }> {
  const headerError = requireRequestBodyLimit(req, maxBytes);
  if (headerError) return { data: null, response: headerError };

  const reader = req.body?.getReader();
  if (!reader) {
    const text = await req.text().catch(() => "");
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      return { data: null, response: NextResponse.json({ error: "Request body is too large." }, { status: 413 }) };
    }
    try {
      return { data: text ? JSON.parse(text) : null, response: null };
    } catch {
      return { data: null, response: NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }) };
    }
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { data: null, response: NextResponse.json({ error: "Request body is too large." }, { status: 413 }) };
      }
      chunks.push(value);
    }
  } catch {
    return { data: null, response: NextResponse.json({ error: "Invalid request body." }, { status: 400 }) };
  }

  try {
    const raw = Buffer.concat(chunks, total).toString("utf8");
    return { data: raw ? JSON.parse(raw) : null, response: null };
  } catch {
    return { data: null, response: NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }) };
  }
}
