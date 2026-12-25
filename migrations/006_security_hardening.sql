-- ShipCheck security hardening after migrations 001-005.
-- This migration is additive and fails safely before destructive integrity changes.

-- Shared reports: remove all anonymous/authenticated table access and add revocation.
alter table public.shared_reports add column if not exists revoked_at timestamptz;
alter table public.shared_reports add column if not exists token_hash text;
drop policy if exists shared_reports_public_select on public.shared_reports;

create or replace function public.cleanup_expired_shared_reports()
returns void
language sql
set search_path = ''
as $$
  delete from public.shared_reports where expires_at <= pg_catalog.now();
$$;

revoke all on function public.cleanup_expired_shared_reports() from public, anon, authenticated;
grant execute on function public.cleanup_expired_shared_reports() to service_role;

drop function if exists public.get_shipcheck_shared_report(text);

create or replace function public.get_shipcheck_shared_report(p_token text, p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report jsonb;
begin
  if p_token is null or length(p_token) < 16 or length(p_token) > 256 then
    return null;
  end if;

  select r.report into v_report
  from public.shared_reports r
  where (
      r.token_hash = p_token_hash
      or (r.token_hash is null and r.token = p_token)
    )
    and r.revoked_at is null
    and r.expires_at > pg_catalog.now()
  limit 1;

  return v_report;
end;
$$;

revoke all on function public.get_shipcheck_shared_report(text, text) from public, anon, authenticated;
grant execute on function public.get_shipcheck_shared_report(text, text) to service_role;

drop function if exists public.revoke_shipcheck_shared_report(text);

create or replace function public.revoke_shipcheck_shared_report(p_token text, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  if p_token is null or length(p_token) < 16 or length(p_token) > 256 then
    return false;
  end if;

  update public.shared_reports r
  set revoked_at = pg_catalog.now()
  from public.scans s
  where r.token = p_token
    and r.scan_id = s.scan_id
    and s.user_id = p_user_id
    and r.revoked_at is null;

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

revoke all on function public.revoke_shipcheck_shared_report(text, uuid) from public, anon, authenticated;
grant execute on function public.revoke_shipcheck_shared_report(text, uuid) to service_role;

-- Atomic username and IP rate-limit buckets. One transaction prevents partial
-- failure or separate-RPC races from bypassing either limit.
drop function if exists public.consume_shipcheck_auth_attempt(text, integer, integer);

create or replace function public.consume_shipcheck_auth_attempt(
  p_username_key text,
  p_ip_key text,
  p_username_limit integer,
  p_ip_limit integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_username_attempts integer;
  v_ip_attempts integer;
begin
  if length(p_username_key) != 64 or length(p_ip_key) != 64
     or p_username_limit < 1 or p_ip_limit < 1 or p_window_seconds < 1 then
    return false;
  end if;

  insert into public.auth_rate_limits(key_hash, attempts, reset_at, updated_at)
  values (p_username_key, 1, pg_catalog.now() + pg_catalog.make_interval(secs => p_window_seconds), pg_catalog.now())
  on conflict (key_hash) do update set
    attempts = case
      when public.auth_rate_limits.reset_at <= pg_catalog.now() then 1
      else public.auth_rate_limits.attempts + 1
    end,
    reset_at = case
      when public.auth_rate_limits.reset_at <= pg_catalog.now()
        then pg_catalog.now() + pg_catalog.make_interval(secs => p_window_seconds)
      else public.auth_rate_limits.reset_at
    end,
    updated_at = pg_catalog.now()
  returning attempts into v_username_attempts;

  insert into public.auth_rate_limits(key_hash, attempts, reset_at, updated_at)
  values (p_ip_key, 1, pg_catalog.now() + pg_catalog.make_interval(secs => p_window_seconds), pg_catalog.now())
  on conflict (key_hash) do update set
    attempts = case
      when public.auth_rate_limits.reset_at <= pg_catalog.now() then 1
      else public.auth_rate_limits.attempts + 1
    end,
    reset_at = case
      when public.auth_rate_limits.reset_at <= pg_catalog.now()
        then pg_catalog.now() + pg_catalog.make_interval(secs => p_window_seconds)
      else public.auth_rate_limits.reset_at
    end,
    updated_at = pg_catalog.now()
  returning attempts into v_ip_attempts;

  return v_username_attempts <= p_username_limit and v_ip_attempts <= p_ip_limit;
end;
$$;

revoke all on function public.consume_shipcheck_auth_attempt(text, text, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_shipcheck_auth_attempt(text, text, integer, integer, integer)
  to service_role;

create index if not exists auth_rate_limits_reset_at_idx
  on public.auth_rate_limits(reset_at);

create or replace function public.cleanup_expired_auth_rate_limits()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  delete from public.auth_rate_limits
  where reset_at <= pg_catalog.now();
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.cleanup_expired_auth_rate_limits() from public, anon, authenticated;
grant execute on function public.cleanup_expired_auth_rate_limits() to service_role;

-- Hardening existing SECURITY DEFINER functions while preserving trigger behavior.
create or replace function public.claim_shipcheck_username(p_username text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_username text := lower(btrim(p_username));
begin
  if v_user_id is null then
    raise exception 'SHIPCHECK_AUTH_REQUIRED' using errcode = '28000';
  end if;
  if v_username !~ '^[a-z0-9][a-z0-9_-]{1,38}$' then
    raise exception 'SHIPCHECK_INVALID_USERNAME' using errcode = '22023';
  end if;

  select u.email into v_email from auth.users u where u.id = v_user_id;
  if v_email is null then
    raise exception 'SHIPCHECK_AUTH_REQUIRED' using errcode = '28000';
  end if;

  insert into public.profiles(id, email, username, username_normalized)
  values (v_user_id, v_email, v_username, v_username)
  on conflict (id) do update set
    email = excluded.email,
    username = excluded.username,
    username_normalized = excluded.username_normalized,
    updated_at = pg_catalog.now();
exception when unique_violation then
  raise exception 'SHIPCHECK_USERNAME_TAKEN' using errcode = '23505';
end;
$$;

revoke all on function public.claim_shipcheck_username(text) from public, anon;
grant execute on function public.claim_shipcheck_username(text) to authenticated;

create or replace function public.handle_shipcheck_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate text;
begin
  candidate := lower(btrim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  if candidate = '' then
    return new;
  end if;
  if candidate !~ '^[a-z0-9][a-z0-9_-]{1,38}$' then
    raise exception 'SHIPCHECK_INVALID_USERNAME' using errcode = '22023';
  end if;
  insert into public.profiles(id, email, username, username_normalized)
  values (new.id, new.email, candidate, candidate)
  on conflict (id) do update set
    email = excluded.email,
    username = excluded.username,
    username_normalized = excluded.username_normalized,
    updated_at = pg_catalog.now();
  return new;
exception when unique_violation then
  raise exception 'SHIPCHECK_USERNAME_TAKEN' using errcode = '23505';
end;
$$;

create or replace function public.sync_shipcheck_profile_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles set email = new.email, updated_at = pg_catalog.now() where id = new.id;
  return new;
end;
$$;

create or replace function public.sync_shipcheck_profile_username()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate text;
begin
  candidate := lower(btrim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  if candidate = '' then
    return new;
  end if;
  if candidate !~ '^[a-z0-9][a-z0-9_-]{1,38}$' then
    raise exception 'SHIPCHECK_INVALID_USERNAME' using errcode = '22023';
  end if;
  update public.profiles
  set username = candidate, username_normalized = candidate, updated_at = pg_catalog.now()
  where id = new.id;
  return new;
exception when unique_violation then
  raise exception 'SHIPCHECK_USERNAME_TAKEN' using errcode = '23505';
end;
$$;

revoke all on function public.handle_shipcheck_user_profile() from public, anon, authenticated;
revoke all on function public.sync_shipcheck_profile_email() from public, anon, authenticated;
revoke all on function public.sync_shipcheck_profile_username() from public, anon, authenticated;

-- Profiles: normalize and preserve a consistent display/lookup username.
create or replace function public.normalize_shipcheck_profile_username()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_normalized text := lower(btrim(new.username));
begin
  if v_normalized !~ '^[a-z0-9][a-z0-9_-]{1,38}$' then
    raise exception 'SHIPCHECK_INVALID_USERNAME' using errcode = '22023';
  end if;
  new.username := v_normalized;
  new.username_normalized := v_normalized;
  return new;
end;
$$;

drop trigger if exists normalize_shipcheck_profile_username on public.profiles;
create trigger normalize_shipcheck_profile_username
before insert or update of username, username_normalized on public.profiles
for each row execute function public.normalize_shipcheck_profile_username();

revoke all on function public.normalize_shipcheck_profile_username() from public, anon, authenticated;

create or replace function public.set_shipcheck_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = pg_catalog.now();
  return new;
end;
$$;

revoke all on function public.set_shipcheck_updated_at() from public, anon, authenticated;

drop trigger if exists scans_set_updated_at on public.scans;
create trigger scans_set_updated_at
before update on public.scans
for each row execute function public.set_shipcheck_updated_at();

-- Harden background-job SECURITY DEFINER functions.
create or replace function public.enqueue_shipcheck_job(p_job_type text, p_user_id uuid, p_payload jsonb)
returns setof public.scan_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  recent_count integer;
  active_count integer;
  created_job public.scan_jobs;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(coalesce(p_user_id::text, 'anonymous'), 0));
  if p_job_type not in ('scan', 'rescan', 'explain', 'patch') then
    raise exception 'Unsupported ShipCheck job type.' using errcode = '22023';
  end if;
  if p_user_id is null then
    select count(*) into recent_count from public.scan_jobs
      where user_id is null and created_at > pg_catalog.now() - interval '1 hour';
    select count(*) into active_count from public.scan_jobs
      where user_id is null and status in ('queued', 'running');
    if recent_count >= 30 or active_count >= 5 then
      raise exception 'SHIPCHECK_RATE_LIMIT: anonymous job capacity reached.' using errcode = 'P0001';
    end if;
  else
    select count(*) into recent_count from public.scan_jobs
      where user_id = p_user_id and created_at > pg_catalog.now() - interval '1 hour';
    select count(*) into active_count from public.scan_jobs
      where user_id = p_user_id and status in ('queued', 'running');
    if recent_count >= 20 or active_count >= 3 then
      raise exception 'SHIPCHECK_RATE_LIMIT: account job limit reached.' using errcode = 'P0001';
    end if;
  end if;
  insert into public.scan_jobs(job_type, user_id, payload)
  values (p_job_type, p_user_id, coalesce(p_payload, '{}'::jsonb))
  returning * into created_job;
  return next created_job;
end;
$$;

create or replace function public.claim_shipcheck_job()
returns setof public.scan_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed public.scan_jobs;
begin
  update public.scan_jobs
  set status = 'failed', stage = 'Failed', error = 'Worker lease expired after the maximum retry count.',
      finished_at = pg_catalog.now(), updated_at = pg_catalog.now()
  where status = 'running'
    and heartbeat_at < pg_catalog.now() - interval '5 minutes'
    and attempts >= 3;

  select * into claimed
  from public.scan_jobs
  where attempts < 3
    and (
      status = 'queued'
      or (status = 'running' and coalesce(heartbeat_at, locked_at, updated_at) < pg_catalog.now() - interval '5 minutes')
    )
  order by created_at asc
  for update skip locked
  limit 1;
  if not found then return; end if;

  update public.scan_jobs
  set status = 'running', attempts = attempts + 1, locked_at = pg_catalog.now(),
      heartbeat_at = pg_catalog.now(), stage = 'Starting worker', updated_at = pg_catalog.now()
  where job_id = claimed.job_id
  returning * into claimed;
  return next claimed;
end;
$$;

create or replace function public.cleanup_shipcheck_jobs()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  deleted_count integer;
begin
  delete from public.scan_jobs
  where status in ('complete', 'failed')
    and ((user_id is null and created_at < pg_catalog.now() - interval '24 hours')
      or (user_id is not null and created_at < pg_catalog.now() - interval '30 days'));
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function public.enqueue_shipcheck_job(text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.claim_shipcheck_job() from public, anon, authenticated;
revoke all on function public.cleanup_shipcheck_jobs() from public, anon, authenticated;
grant execute on function public.enqueue_shipcheck_job(text, uuid, jsonb) to service_role;
grant execute on function public.claim_shipcheck_job() to service_role;
grant execute on function public.cleanup_shipcheck_jobs() to service_role;

-- Scan ownership integrity. Fail safely if orphaned rows already exist.
do $$
begin
  if exists (
    select 1 from public.scans s
    where s.user_id is not null
      and not exists (select 1 from auth.users u where u.id = s.user_id)
  ) then
    raise exception 'ShipCheck migration 006: orphaned scans.user_id values prevent adding the foreign key.';
  end if;
  if not exists (
    select 1
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_class t on t.oid = c.conrelid
    join pg_catalog.pg_namespace n on n.oid = t.relnamespace
    where c.contype = 'f' and n.nspname = 'public' and t.relname = 'scans'
      and c.confrelid = 'auth.users'::regclass
  ) then
    alter table public.scans
      add constraint scans_user_id_fkey foreign key (user_id) references auth.users(id) on delete cascade;
  end if;
end;
$$;
