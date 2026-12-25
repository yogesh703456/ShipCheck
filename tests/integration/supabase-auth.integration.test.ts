import crypto from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';

// This suite intentionally requires a disposable Supabase project with
// migrations 001-007 applied. It is never enabled by .env.local.
const enabled = process.env.RUN_SUPABASE_INTEGRATION === '1';
const url = process.env.SUPABASE_TEST_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const run = enabled && Boolean(url && anonKey && serviceKey);
const suffix = crypto.randomBytes(8).toString('hex');
const email = `shipcheck-auth-${suffix}@example.test`;
const username = `shipcheck_${suffix}`;
const password = 'Shipcheck9Pass';
const admin = run ? createClient(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
const client = run ? createClient(url!, anonKey!) : null;

afterAll(async () => {
  if (!admin) return;
  const { data } = await admin.from('profiles').select('id').eq('username_normalized', username).maybeSingle();
  if (data?.id) await admin.auth.admin.deleteUser(data.id);
});

describe.skipIf(!run)('Supabase authentication integration', () => {
  it('registers, rejects duplicate username/email, and supports email login', async () => {
    const signup = await client!.auth.signUp({ email, password, options: { data: { username } } });
    expect(signup.error).toBeNull();
    expect(signup.data.user).toBeTruthy();
    // Immediate login is an approved production requirement: this assertion
    // deliberately fails if Confirm Email remains enabled in the test project.
    expect(signup.data.session).toBeTruthy();

    const byEmail = await client!.auth.signInWithPassword({ email, password });
    expect(byEmail.error).toBeNull();
    expect(byEmail.data.session).toBeTruthy();

    const duplicateEmail = await client!.auth.signUp({ email, password, options: { data: { username: `other_${suffix}` } } });
    expect(duplicateEmail.error || duplicateEmail.data.user?.identities?.length === 0).toBeTruthy();

    const duplicateUsername = await client!.auth.signUp({ email: `other-${suffix}@example.test`, password, options: { data: { username } } });
    expect(duplicateUsername.error).toBeTruthy();
  });

  it('enforces private profile RLS and shared atomic rate limits', async () => {
    const profileRead = await client!.from('profiles').select('email').eq('username_normalized', username);
    expect(profileRead.error).toBeNull();
    expect(profileRead.data).toEqual([]);

    const usernameKey = crypto.createHash('sha256').update(`username:test:${suffix}`).digest('hex');
    const ipKey = crypto.createHash('sha256').update(`ip:test:${suffix}`).digest('hex');
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const result = await admin!.rpc('consume_shipcheck_auth_attempt', {
        p_username_key: usernameKey,
        p_ip_key: ipKey,
        p_username_previous_key: null,
        p_ip_previous_key: null,
        p_username_limit: 5,
        p_ip_limit: 5,
        p_window_seconds: 60,
      });
      expect(result.error).toBeNull();
      expect(result.data).toBe(true);
    }
    const blocked = await admin!.rpc('consume_shipcheck_auth_attempt', {
      p_username_key: usernameKey,
      p_ip_key: ipKey,
      p_username_previous_key: null,
      p_ip_previous_key: null,
      p_username_limit: 5,
      p_ip_limit: 5,
      p_window_seconds: 60,
    });
    expect(blocked.data).toBe(false);

    const ipOnly = crypto.createHash('sha256').update(`ip:partial:${suffix}`).digest('hex');
    const allowedUsername = crypto.createHash('sha256').update(`username:partial:${suffix}`).digest('hex');
    const partial = await admin!.rpc('consume_shipcheck_auth_attempt', {
      p_username_key: allowedUsername,
      p_ip_key: ipOnly,
      p_username_previous_key: null,
      p_ip_previous_key: null,
      p_username_limit: 1,
      p_ip_limit: 1,
      p_window_seconds: 60,
    });
    expect(partial.data).toBe(true);
  });

  it('accepts a password recovery request without exposing account existence', async () => {
    const recovery = await client!.auth.resetPasswordForEmail(email, { redirectTo: 'http://localhost:3000/auth/callback?next=/auth/reset-password' });
    expect(recovery.error).toBeNull();
  });
});
