-- Phase E remediation:
-- 1. Enforce lease freshness (5-minute heartbeat window) on all owner-guarded
--    job mutation RPCs so an expired worker cannot revive or mutate its lease.
-- 2. Align claim_shipcheck_job dead-job expiry with coalesce(heartbeat_at, locked_at, updated_at).
-- 3. Make post-write conflict checks in complete_scan_report / complete_rescan_report
--    raise an exception so any impossible mismatch strictly rolls back public.scans.
-- 4. Drop direct authenticated INSERT/UPDATE policies on scans and batches so writes
--    go exclusively through service-role RPCs (keeping SELECT own policies).

drop policy if exists scans_insert_own on public.scans;
drop policy if exists scans_update_own on public.scans;
drop policy if exists batches_insert_own on public.batches;
drop policy if exists batches_update_own on public.batches;

create or replace function public.claim_shipcheck_job()
returns setof public.scan_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed public.scan_jobs;
  v_claim_owner text := pg_catalog.gen_random_uuid()::text;
begin
  update public.scan_jobs
  set status = 'failed',
      stage = 'Failed',
      error = 'Worker lease expired after the maximum retry count.',
      claim_owner_id = null,
      finished_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  where status = 'running'
    and coalesce(heartbeat_at, locked_at, updated_at) < pg_catalog.now() - interval '5 minutes'
    and attempts >= 3;

  select * into claimed
  from public.scan_jobs
  where attempts < 3
    and (
      status = 'queued'
      or (
        status = 'running'
        and coalesce(heartbeat_at, locked_at, updated_at) < pg_catalog.now() - interval '5 minutes'
      )
    )
  order by created_at asc
  for update skip locked
  limit 1;

  if not found then
    return;
  end if;

  update public.scan_jobs
  set status = 'running',
      attempts = attempts + 1,
      claim_owner_id = v_claim_owner,
      locked_at = pg_catalog.now(),
      heartbeat_at = pg_catalog.now(),
      stage = 'Starting worker',
      updated_at = pg_catalog.now()
  where job_id = claimed.job_id
  returning * into claimed;

  return next claimed;
end;
$$;

create or replace function public.heartbeat_shipcheck_job(p_job_id uuid, p_claim_owner_id text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  update public.scan_jobs
  set heartbeat_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  where job_id = p_job_id
    and claim_owner_id = p_claim_owner_id
    and status = 'running'
    and heartbeat_at >= pg_catalog.now() - interval '5 minutes';
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.progress_shipcheck_job(
  p_job_id uuid,
  p_claim_owner_id text,
  p_progress integer,
  p_stage text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  update public.scan_jobs
  set progress = greatest(0, least(99, p_progress)),
      stage = p_stage,
      heartbeat_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  where job_id = p_job_id
    and claim_owner_id = p_claim_owner_id
    and status = 'running'
    and heartbeat_at >= pg_catalog.now() - interval '5 minutes';
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.complete_shipcheck_job(p_job_id uuid, p_claim_owner_id text, p_result jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  update public.scan_jobs
  set status = 'complete',
      progress = 100,
      stage = 'Complete',
      result = p_result,
      error = null,
      finished_at = pg_catalog.now(),
      updated_at = pg_catalog.now(),
      claim_owner_id = null
  where job_id = p_job_id
    and claim_owner_id = p_claim_owner_id
    and status = 'running'
    and heartbeat_at >= pg_catalog.now() - interval '5 minutes';
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.fail_shipcheck_job(p_job_id uuid, p_claim_owner_id text, p_error text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  update public.scan_jobs
  set status = 'failed',
      stage = 'Failed',
      error = substr(p_error, 1, 1000),
      finished_at = pg_catalog.now(),
      updated_at = pg_catalog.now(),
      claim_owner_id = null
  where job_id = p_job_id
    and claim_owner_id = p_claim_owner_id
    and status = 'running'
    and heartbeat_at >= pg_catalog.now() - interval '5 minutes';
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.defer_shipcheck_job(p_job_id uuid, p_claim_owner_id text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  update public.scan_jobs
  set status = 'queued',
      stage = 'Deferred: scan operation busy',
      locked_at = null,
      heartbeat_at = null,
      updated_at = pg_catalog.now(),
      claim_owner_id = null
  where job_id = p_job_id
    and claim_owner_id = p_claim_owner_id
    and status = 'running'
    and heartbeat_at >= pg_catalog.now() - interval '5 minutes'
    and attempts < 3;
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.complete_scan_report(
  p_job_id uuid,
  p_claim_owner_id text,
  p_scan_id text,
  p_user_id uuid,
  p_repo_url text,
  p_report jsonb,
  p_created_at timestamptz,
  p_result jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.scan_jobs%rowtype;
begin
  if p_job_id is null
     or p_claim_owner_id is null
     or length(p_claim_owner_id) < 1
     or p_scan_id is null
     or length(p_scan_id) < 8
     or p_repo_url is null
     or p_report is null
     or jsonb_typeof(p_report) <> 'object' then
    return false;
  end if;

  select * into v_job
  from public.scan_jobs
  where job_id = p_job_id
    and claim_owner_id = p_claim_owner_id
    and status = 'running'
    and heartbeat_at >= pg_catalog.now() - interval '5 minutes'
  for update;

  if not found then
    return false;
  end if;

  if p_user_id is not null then
    if v_job.user_id is distinct from p_user_id then
      return false;
    end if;
  elsif v_job.user_id is not null then
    return false;
  end if;

  if v_job.job_type <> 'scan' then
    return false;
  end if;
  if v_job.payload->>'repoUrl' is distinct from p_repo_url then
    return false;
  end if;

  if exists (
    select 1
    from public.scans s
    where s.scan_id = p_scan_id
      and (
        s.user_id is distinct from p_user_id
        or s.repo_url is distinct from p_repo_url
      )
  ) then
    return false;
  end if;

  insert into public.scans(scan_id, user_id, repo_url, status, report, created_at, updated_at)
  values (
    p_scan_id,
    p_user_id,
    p_repo_url,
    'complete',
    p_report,
    coalesce(p_created_at, pg_catalog.now()),
    pg_catalog.now()
  )
  on conflict (scan_id) do update set
    user_id = excluded.user_id,
    repo_url = excluded.repo_url,
    status = 'complete',
    report = excluded.report,
    updated_at = pg_catalog.now()
  where public.scans.user_id is not distinct from excluded.user_id;

  if not found then
    return false;
  end if;

  update public.scan_jobs
  set status = 'complete',
      progress = 100,
      stage = 'Complete',
      result = p_result,
      error = null,
      finished_at = pg_catalog.now(),
      updated_at = pg_catalog.now(),
      claim_owner_id = null
  where job_id = p_job_id
    and claim_owner_id = p_claim_owner_id
    and status = 'running';

  if not found then
    raise exception 'SHIPCHECK_ATOMIC_COMPLETION_CONFLICT' using errcode = '40001';
  end if;

  return true;
end;
$$;

create or replace function public.complete_rescan_report(
  p_job_id uuid,
  p_claim_owner_id text,
  p_scan_id text,
  p_user_id uuid,
  p_report jsonb,
  p_result jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.scan_jobs%rowtype;
begin
  if p_job_id is null
     or p_claim_owner_id is null
     or p_scan_id is null
     or p_report is null
     or jsonb_typeof(p_report) <> 'object' then
    return false;
  end if;

  select * into v_job
  from public.scan_jobs
  where job_id = p_job_id
    and claim_owner_id = p_claim_owner_id
    and status = 'running'
    and heartbeat_at >= pg_catalog.now() - interval '5 minutes'
  for update;

  if not found then
    return false;
  end if;

  if p_user_id is not null then
    if v_job.user_id is distinct from p_user_id then
      return false;
    end if;
  elsif v_job.user_id is not null then
    return false;
  end if;

  if v_job.job_type <> 'rescan' then
    return false;
  end if;
  if v_job.payload->>'scanId' is distinct from p_scan_id then
    return false;
  end if;

  update public.scans
  set report = p_report,
      status = 'complete',
      updated_at = pg_catalog.now()
  where scan_id = p_scan_id
    and user_id is not distinct from p_user_id;

  if not found then
    return false;
  end if;

  update public.scan_jobs
  set status = 'complete',
      progress = 100,
      stage = 'Complete',
      result = p_result,
      error = null,
      finished_at = pg_catalog.now(),
      updated_at = pg_catalog.now(),
      claim_owner_id = null
  where job_id = p_job_id
    and claim_owner_id = p_claim_owner_id
    and status = 'running';

  if not found then
    raise exception 'SHIPCHECK_ATOMIC_COMPLETION_CONFLICT' using errcode = '40001';
  end if;

  return true;
end;
$$;

revoke all on function public.claim_shipcheck_job() from public, anon, authenticated;
revoke all on function public.heartbeat_shipcheck_job(uuid, text) from public, anon, authenticated;
revoke all on function public.progress_shipcheck_job(uuid, text, integer, text) from public, anon, authenticated;
revoke all on function public.complete_shipcheck_job(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.fail_shipcheck_job(uuid, text, text) from public, anon, authenticated;
revoke all on function public.defer_shipcheck_job(uuid, text) from public, anon, authenticated;
revoke all on function public.complete_scan_report(uuid, text, text, uuid, text, jsonb, timestamptz, jsonb) from public, anon, authenticated;
revoke all on function public.complete_rescan_report(uuid, text, text, uuid, jsonb, jsonb) from public, anon, authenticated;

grant execute on function public.claim_shipcheck_job() to service_role;
grant execute on function public.heartbeat_shipcheck_job(uuid, text) to service_role;
grant execute on function public.progress_shipcheck_job(uuid, text, integer, text) to service_role;
grant execute on function public.complete_shipcheck_job(uuid, text, jsonb) to service_role;
grant execute on function public.fail_shipcheck_job(uuid, text, text) to service_role;
grant execute on function public.defer_shipcheck_job(uuid, text) to service_role;
grant execute on function public.complete_scan_report(uuid, text, text, uuid, text, jsonb, timestamptz, jsonb) to service_role;
grant execute on function public.complete_rescan_report(uuid, text, text, uuid, jsonb, jsonb) to service_role;
