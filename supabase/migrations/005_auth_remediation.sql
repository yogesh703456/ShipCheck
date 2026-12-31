-- Safe remediation: no existing user receives a generated username. Existing
-- authenticated users explicitly claim one through the function below.
create or replace function public.claim_shipcheck_username(p_username text)
returns void language plpgsql security definer set search_path = public, auth as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_username text := lower(trim(p_username));
begin
  if v_user_id is null then raise exception 'SHIPCHECK_AUTH_REQUIRED' using errcode = '28000'; end if;
  if v_username !~ '^[a-z0-9][a-z0-9_-]{1,38}$' then raise exception 'SHIPCHECK_INVALID_USERNAME' using errcode = '22023'; end if;
  select email into v_email from auth.users where id = v_user_id;
  if v_email is null then raise exception 'SHIPCHECK_AUTH_REQUIRED' using errcode = '28000'; end if;
  insert into public.profiles(id, email, username, username_normalized)
  values (v_user_id, v_email, v_username, v_username)
  on conflict (id) do update set email = excluded.email, username = excluded.username,
    username_normalized = excluded.username_normalized, updated_at = now();
exception when unique_violation then
  raise exception 'SHIPCHECK_USERNAME_TAKEN' using errcode = '23505';
end;
$$;

-- Shared, atomic limits for serverless username login. Keys are opaque hashes
-- produced by the application; no IP address or username is stored here.
create table if not exists public.auth_rate_limits (
  key_hash text primary key,
  attempts integer not null check (attempts >= 0),
  reset_at timestamptz not null,
  updated_at timestamptz not null default now()
);
alter table public.auth_rate_limits enable row level security;

create or replace function public.consume_shipcheck_auth_attempt(p_key_hash text, p_limit integer, p_window_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_attempts integer;
begin
  if length(p_key_hash) != 64 or p_limit < 1 or p_window_seconds < 1 then
    raise exception 'SHIPCHECK_INVALID_RATE_LIMIT_ARGUMENT' using errcode = '22023';
  end if;
  insert into public.auth_rate_limits(key_hash, attempts, reset_at, updated_at)
  values (p_key_hash, 1, now() + make_interval(secs => p_window_seconds), now())
  on conflict (key_hash) do update set
    attempts = case when public.auth_rate_limits.reset_at <= now() then 1 else public.auth_rate_limits.attempts + 1 end,
    reset_at = case when public.auth_rate_limits.reset_at <= now() then now() + make_interval(secs => p_window_seconds) else public.auth_rate_limits.reset_at end,
    updated_at = now()
  returning attempts into v_attempts;
  return v_attempts <= p_limit;
end;
$$;

-- Trigger functions do not need direct RPC access. Keep the claim function
-- restricted to signed-in users and the limiter restricted to server code.
revoke all on function public.handle_shipcheck_user_profile() from public, anon, authenticated;
revoke all on function public.sync_shipcheck_profile_email() from public, anon, authenticated;
revoke all on function public.sync_shipcheck_profile_username() from public, anon, authenticated;
revoke all on function public.claim_shipcheck_username(text) from public, anon;
grant execute on function public.claim_shipcheck_username(text) to authenticated;
revoke all on function public.consume_shipcheck_auth_attempt(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_shipcheck_auth_attempt(text, integer, integer) to service_role;
