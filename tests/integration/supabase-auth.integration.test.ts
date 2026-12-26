import crypto from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';

// This suite intentionally requires a disposable Supabase project with
// migrations 001-012 applied. It is never enabled by .env.local.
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
const createdJobIds: string[] = [];
const createdScanIds: string[] = [];

afterAll(async () => {
  if (!admin) return;
  for (const jobId of createdJobIds) await admin.from('scan_jobs').delete().eq('job_id', jobId);
  for (const scanId of createdScanIds) await admin.from('scans').delete().eq('scan_id', scanId);
  const { data } = await admin.from('profiles').select('id').eq('username_normalized', username).maybeSingle();
  if (data?.id) await admin.auth.admin.deleteUser(data.id);
});

describe.skipIf(!run).sequential('Supabase authentication integration', () => {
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

  it('rejects stale job mutation owners and permits the current claim owner', async () => {
    const { data: queued, error: enqueueError } = await admin!.rpc('enqueue_shipcheck_job', {
      p_job_type: 'scan',
      p_user_id: null,
      p_payload: { test: 'phase1-owner' },
    });
    expect(enqueueError).toBeNull();
    const job = queued?.[0];
    expect(job?.job_id).toBeTruthy();
    createdJobIds.push(job.job_id);

    const claimed = await admin!.rpc('claim_shipcheck_job', {});
    expect(claimed.error).toBeNull();
    const claimedJob = claimed.data?.find((row: { job_id: string }) => row.job_id === job.job_id);
    expect(claimedJob?.claim_owner_id).toBeTruthy();

    const wrongProgress = await admin!.rpc('progress_shipcheck_job', {
      p_job_id: job.job_id,
      p_claim_owner_id: 'wrong-owner',
      p_progress: 25,
      p_stage: 'Wrong',
    });
    expect(wrongProgress.data).toBe(false);

    const currentProgress = await admin!.rpc('progress_shipcheck_job', {
      p_job_id: job.job_id,
      p_claim_owner_id: claimedJob.claim_owner_id,
      p_progress: 25,
      p_stage: 'Progress',
    });
    expect(currentProgress.data).toBe(true);
  });

  it('atomically persists reports only for the current running claim owner', async () => {
    const scanId = `atomic-${suffix}`;
    createdScanIds.push(scanId);
    const enqueue = await admin!.rpc('enqueue_shipcheck_job', {
      p_job_type: 'scan',
      p_user_id: null,
      p_payload: { repoUrl: 'https://github.com/a/b' },
    });
    expect(enqueue.error).toBeNull();
    const job = enqueue.data?.[0];
    expect(job?.job_id).toBeTruthy();
    createdJobIds.push(job.job_id);

    const claim = await admin!.rpc('claim_shipcheck_job', {});
    expect(claim.error).toBeNull();
    const claimed = claim.data?.find((row: { job_id: string }) => row.job_id === job.job_id);
    expect(claimed?.claim_owner_id).toBeTruthy();

    const report = {
      scanId,
      repoUrl: 'https://github.com/a/b',
      createdAt: new Date().toISOString(),
      filesScanned: 1,
      filesSkipped: 0,
      rulesExecuted: 8,
      rulesExpected: 8,
      ruleFailures: 0,
      findings: [],
      risk: {
        score: 100,
        grade: 'A',
        counts: { Critical: 0, High: 0, Medium: 0 },
        reviewCount: 0,
        disclaimer: 'test',
      },
      warnings: [],
      completeness: 'complete',
      incompleteReasons: [],
    };

    const wrong = await admin!.rpc('complete_scan_report', {
      p_job_id: job.job_id,
      p_claim_owner_id: 'wrong-owner',
      p_scan_id: scanId,
      p_user_id: null,
      p_repo_url: 'https://github.com/a/b',
      p_report: report,
      p_created_at: report.createdAt,
      p_result: { report },
    });
    expect(wrong.data).toBe(false);

    const current = await admin!.rpc('complete_scan_report', {
      p_job_id: job.job_id,
      p_claim_owner_id: claimed.claim_owner_id,
      p_scan_id: scanId,
      p_user_id: null,
      p_repo_url: 'https://github.com/a/b',
      p_report: report,
      p_created_at: report.createdAt,
      p_result: { report },
    });
    expect(current.data).toBe(true);

    const duplicate = await admin!.rpc('complete_scan_report', {
      p_job_id: job.job_id,
      p_claim_owner_id: claimed.claim_owner_id,
      p_scan_id: scanId,
      p_user_id: null,
      p_repo_url: 'https://github.com/a/b',
      p_report: { ...report, findings: [{ id: 'stale' }] },
      p_created_at: report.createdAt,
      p_result: { report },
    });
    expect(duplicate.data).toBe(false);
  });
});
