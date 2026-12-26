-- Atomic owner-verified report persistence and job completion.

drop function if exists public.defer_shipcheck_job(uuid, integer);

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
    return false;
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
    return false;
  end if;

  return true;
end;
$$;

revoke all on function public.complete_scan_report(uuid, text, text, uuid, text, jsonb, timestamptz, jsonb)
  from public, anon, authenticated;
revoke all on function public.complete_rescan_report(uuid, text, text, uuid, jsonb, jsonb)
  from public, anon, authenticated;

grant execute on function public.complete_scan_report(uuid, text, text, uuid, text, jsonb, timestamptz, jsonb)
  to service_role;
grant execute on function public.complete_rescan_report(uuid, text, text, uuid, jsonb, jsonb)
  to service_role;
