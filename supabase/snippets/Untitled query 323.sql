-- Durable job queue shared by the Vercel API and the Railway worker.
create table if not exists scan_jobs (
  job_id uuid primary key default gen_random_uuid(),
  user_id uuid null references auth.users(id) on delete cascade,
  job_type text not null check (job_type in ('scan', 'rescan', 'explain', 'patch')),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued', 'running', 'complete', 'failed')),
  progress integer not null default 0 check (progress between 0 and 100),
  stage text not null default 'Queued',
  result jsonb,
  error text,
  attempts integer not null default 0,
  locked_at timestamptz,
  heartbeat_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists scan_jobs_queue_idx on scan_jobs(status, created_at);
create index if not exists scan_jobs_user_created_idx on scan_jobs(user_id, created_at desc);

alter table scan_jobs enable row level security;
-- No client policies: only the server-side service role can read or mutate jobs.


create or replace function enqueue_shipcheck_job(p_job_type text, p_user_id uuid, p_payload jsonb)
returns setof scan_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  recent_count integer;
  active_count integer;
  created_job scan_jobs;
begin
  perform pg_advisory_xact_lock(hashtextextended(coalesce(p_user_id::text, 'anonymous'), 0));

  if p_job_type not in ('scan', 'rescan', 'explain', 'patch') then
    raise exception 'Unsupported ShipCheck job type.' using errcode = '22023';
  end if;

  if p_user_id is null then
    select count(*) into recent_count from scan_jobs
      where user_id is null and created_at > now() - interval '1 hour';
    select count(*) into active_count from scan_jobs
      where user_id is null and status in ('queued', 'running');
    if recent_count >= 30 or active_count >= 5 then
      raise exception 'SHIPCHECK_RATE_LIMIT: anonymous job capacity reached.' using errcode = 'P0001';
    end if;
  else
    select count(*) into recent_count from scan_jobs
      where user_id = p_user_id and created_at > now() - interval '1 hour';
    select count(*) into active_count from scan_jobs
      where user_id = p_user_id and status in ('queued', 'running');
    if recent_count >= 20 or active_count >= 3 then
      raise exception 'SHIPCHECK_RATE_LIMIT: account job limit reached.' using errcode = 'P0001';
    end if;
  end if;

  insert into scan_jobs(job_type, user_id, payload)
  values (p_job_type, p_user_id, coalesce(p_payload, '{}'::jsonb))
  returning * into created_job;
  return next created_job;
end;
$$;

revoke all on function enqueue_shipcheck_job(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function enqueue_shipcheck_job(text, uuid, jsonb) to service_role;

create or replace function claim_shipcheck_job()
returns setof scan_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed scan_jobs;
begin
  update scan_jobs
  set status = 'failed', stage = 'Failed', error = 'Worker lease expired after the maximum retry count.',
      finished_at = now(), updated_at = now()
  where status = 'running'
    and heartbeat_at < now() - interval '5 minutes'
    and attempts >= 3;

  select * into claimed
  from scan_jobs
  where attempts < 3
    and (
      status = 'queued'
      or (status = 'running' and coalesce(heartbeat_at, locked_at, updated_at) < now() - interval '5 minutes')
    )
  order by created_at asc
  for update skip locked
  limit 1;

  if not found then
    return;
  end if;

  update scan_jobs
  set status = 'running', attempts = attempts + 1, locked_at = now(), heartbeat_at = now(),
      stage = 'Starting worker', updated_at = now()
  where job_id = claimed.job_id
  returning * into claimed;

  return next claimed;
end;
$$;

revoke all on function claim_shipcheck_job() from public, anon, authenticated;
grant execute on function claim_shipcheck_job() to service_role;


create or replace function cleanup_shipcheck_jobs()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted_count integer;
begin
  delete from scan_jobs
  where status in ('complete', 'failed')
    and ((user_id is null and created_at < now() - interval '24 hours')
      or (user_id is not null and created_at < now() - interval '30 days'));
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function cleanup_shipcheck_jobs() from public, anon, authenticated;
grant execute on function cleanup_shipcheck_jobs() to service_role;
