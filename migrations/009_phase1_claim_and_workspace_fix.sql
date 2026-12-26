-- ShipCheck Phase 1: database-authoritative workspace release and job claim ownership.

alter table public.scan_jobs
  add column if not exists claim_owner_id text;

create index if not exists scan_jobs_claim_owner_idx
  on public.scan_jobs(job_id, claim_owner_id);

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
    and heartbeat_at < pg_catalog.now() - interval '5 minutes'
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
    and status = 'running';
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
    and status = 'running';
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
    and status = 'running';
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
    and status = 'running';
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
    and attempts < 3;
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.verify_and_release_shipcheck_workspace(p_scan_id text, p_owner_id text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  delete from public.shipcheck_workspace_leases
  where scan_id = p_scan_id
    and owner_id = p_owner_id;
  get diagnostics v_deleted = row_count;
  return v_deleted = 1;
end;
$$;

create or replace function public.reclaim_expired_shipcheck_workspace(p_scan_id text, p_owner_id text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  delete from public.shipcheck_workspace_leases
  where scan_id = p_scan_id
    and owner_id = p_owner_id
    and lease_until <= pg_catalog.now();
  get diagnostics v_deleted = row_count;
  return v_deleted = 1;
end;
$$;

revoke all on function public.claim_shipcheck_job() from public, anon, authenticated;
revoke all on function public.heartbeat_shipcheck_job(uuid, text) from public, anon, authenticated;
revoke all on function public.progress_shipcheck_job(uuid, text, integer, text) from public, anon, authenticated;
revoke all on function public.complete_shipcheck_job(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.fail_shipcheck_job(uuid, text, text) from public, anon, authenticated;
revoke all on function public.defer_shipcheck_job(uuid, text) from public, anon, authenticated;
revoke all on function public.verify_and_release_shipcheck_workspace(text, text) from public, anon, authenticated;
revoke all on function public.reclaim_expired_shipcheck_workspace(text, text) from public, anon, authenticated;

grant execute on function public.claim_shipcheck_job() to service_role;
grant execute on function public.heartbeat_shipcheck_job(uuid, text) to service_role;
grant execute on function public.progress_shipcheck_job(uuid, text, integer, text) to service_role;
grant execute on function public.complete_shipcheck_job(uuid, text, jsonb) to service_role;
grant execute on function public.fail_shipcheck_job(uuid, text, text) to service_role;
grant execute on function public.defer_shipcheck_job(uuid, text) to service_role;
grant execute on function public.verify_and_release_shipcheck_workspace(text, text) to service_role;
grant execute on function public.reclaim_expired_shipcheck_workspace(text, text) to service_role;
