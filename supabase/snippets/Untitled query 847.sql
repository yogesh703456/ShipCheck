-- ShipCheck Phase 2 follow-up. Discontinue raw share-token storage for new
-- shares and add bounded dual-key HMAC rate-limit rotation.

create unique index if not exists shared_reports_token_hash_idx
  on public.shared_reports(token_hash)
  where token_hash is not null;

drop function if exists public.get_shipcheck_shared_report(text, text);

create or replace function public.get_shipcheck_shared_report(p_token text, p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report jsonb;
  v_shared_id text;
begin
  if p_token is null or length(p_token) > 256 then
    return null;
  end if;
  if p_token_hash is null or length(p_token_hash) != 64 then
    return null;
  end if;

  select r.token, r.report
    into v_shared_id, v_report
  from public.shared_reports r
  where r.token_hash = p_token_hash
     or (r.token_hash is null and r.token = p_token)
  limit 1;

  if v_report is null then
    return null;
  end if;

  if v_shared_id is not null then
    update public.shared_reports
    set token_hash = p_token_hash
    where token = v_shared_id
      and token_hash is null
      and revoked_at is null
      and expires_at > pg_catalog.now();
  end if;

  select r.report into v_report
  from public.shared_reports r
  where (r.token_hash = p_token_hash
      or (r.token_hash is null and r.token = p_token))
    and r.revoked_at is null
    and r.expires_at > pg_catalog.now()
  limit 1;

  return v_report;
end;
$$;

revoke all on function public.get_shipcheck_shared_report(text, text) from public, anon, authenticated;
grant execute on function public.get_shipcheck_shared_report(text, text) to service_role;

drop function if exists public.revoke_shipcheck_shared_report(text, uuid);

create or replace function public.revoke_shipcheck_shared_report(p_token text, p_token_hash text, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  if p_token is null or p_token_hash is null
     or length(p_token_hash) != 64 or length(p_token) > 256 then
    return false;
  end if;

  update public.shared_reports r
  set revoked_at = pg_catalog.now()
  from public.scans s
  where r.scan_id = s.scan_id
    and s.user_id = p_user_id
    and (r.token_hash = p_token_hash
      or (r.token_hash is null and r.token = p_token))
    and r.revoked_at is null;

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

revoke all on function public.revoke_shipcheck_shared_report(text, text, uuid) from public, anon, authenticated;
grant execute on function public.revoke_shipcheck_shared_report(text, text, uuid) to service_role;

drop function if exists public.consume_shipcheck_auth_attempt(text, text, integer, integer, integer);

create or replace function public.consume_shipcheck_auth_attempt(
  p_username_key text,
  p_ip_key text,
  p_username_previous_key text,
  p_ip_previous_key text,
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
  v_username_previous_attempts integer := 0;
  v_ip_previous_attempts integer := 0;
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

  if p_username_previous_key is not null
     and length(p_username_previous_key) = 64
     and p_username_previous_key <> p_username_key then
    select attempts into v_username_previous_attempts
    from public.auth_rate_limits
    where key_hash = p_username_previous_key
      and reset_at > pg_catalog.now();
    v_username_previous_attempts := coalesce(v_username_previous_attempts, 0);
  end if;

  if p_ip_previous_key is not null
     and length(p_ip_previous_key) = 64
     and p_ip_previous_key <> p_ip_key then
    select attempts into v_ip_previous_attempts
    from public.auth_rate_limits
    where key_hash = p_ip_previous_key
      and reset_at > pg_catalog.now();
    v_ip_previous_attempts := coalesce(v_ip_previous_attempts, 0);
  end if;

  return (v_username_attempts + v_username_previous_attempts) <= p_username_limit
     and (v_ip_attempts + v_ip_previous_attempts) <= p_ip_limit;
end;
$$;

revoke all on function public.consume_shipcheck_auth_attempt(text, text, text, text, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_shipcheck_auth_attempt(text, text, text, text, integer, integer, integer)
  to service_role;
