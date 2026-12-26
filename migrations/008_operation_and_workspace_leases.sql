-- Cross-replica scan operation and workspace leases.
-- All operations are atomic and fail closed. Local process locks are
-- supplementary, never the authority for cross-replica coordination.

create table if not exists public.scan_operation_locks (
  scan_id text primary key,
  owner_id text not null,
  lease_until timestamptz not null,
  renewed_at timestamptz not null default pg_catalog.now(),
  acquired_at timestamptz not null default pg_catalog.now()
);

create index if not exists scan_operation_locks_expiry_idx
  on public.scan_operation_locks(lease_until);

alter table public.scan_operation_locks enable row level security;

create table if not exists public.shipcheck_workspace_leases (
  scan_id text primary key,
  owner_id text not null,
  workspace_path text not null,
  lease_until timestamptz not null,
  renewed_at timestamptz not null default pg_catalog.now(),
  acquired_at timestamptz not null default pg_catalog.now()
);

create index if not exists shipcheck_workspace_leases_expiry_idx
  on public.shipcheck_workspace_leases(lease_until);

alter table public.shipcheck_workspace_leases enable row level security;

create or replace function public.acquire_scan_operation_lock(
  p_scan_id text,
  p_owner_id text,
  p_lease_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_acquired boolean;
begin
  if p_scan_id is null or length(p_scan_id) < 1
     or p_owner_id is null or length(p_owner_id) < 1
     or p_lease_seconds < 30 or p_lease_seconds > 3600 then
    return false;
  end if;

  insert into public.scan_operation_locks(scan_id, owner_id, lease_until, renewed_at, acquired_at)
  values (p_scan_id, p_owner_id,
          pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
          pg_catalog.now(), pg_catalog.now())
  on conflict (scan_id) do update set
    owner_id = excluded.owner_id,
    lease_until = excluded.lease_until,
    renewed_at = pg_catalog.now(),
    acquired_at = pg_catalog.now()
  where public.scan_operation_locks.owner_id = p_owner_id
     or public.scan_operation_locks.lease_until <= pg_catalog.now()
  returning true into v_acquired;

  return coalesce(v_acquired, false);
end;
$$;

create or replace function public.renew_scan_operation_lock(
  p_scan_id text,
  p_owner_id text,
  p_lease_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  if p_scan_id is null or p_owner_id is null
     or p_lease_seconds < 30 or p_lease_seconds > 3600 then
    return false;
  end if;

  update public.scan_operation_locks
  set lease_until = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
      renewed_at = pg_catalog.now()
  where scan_id = p_scan_id
    and owner_id = p_owner_id
    and lease_until > pg_catalog.now();

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.release_scan_operation_lock(
  p_scan_id text,
  p_owner_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  delete from public.scan_operation_locks
  where scan_id = p_scan_id and owner_id = p_owner_id;
  get diagnostics v_deleted = row_count;
  return v_deleted = 1;
end;
$$;

revoke all on function public.acquire_scan_operation_lock(text, text, integer)
  from public, anon, authenticated;
revoke all on function public.renew_scan_operation_lock(text, text, integer)
  from public, anon, authenticated;
revoke all on function public.release_scan_operation_lock(text, text)
  from public, anon, authenticated;
grant execute on function public.acquire_scan_operation_lock(text, text, integer) to service_role;
grant execute on function public.renew_scan_operation_lock(text, text, integer) to service_role;
grant execute on function public.release_scan_operation_lock(text, text) to service_role;

create or replace function public.acquire_shipcheck_workspace(
  p_scan_id text,
  p_owner_id text,
  p_workspace_path text,
  p_lease_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_acquired boolean;
begin
  if p_scan_id is null or p_owner_id is null or p_workspace_path is null
     or p_lease_seconds < 30 or p_lease_seconds > 3600 then
    return false;
  end if;

  insert into public.shipcheck_workspace_leases(scan_id, owner_id, workspace_path, lease_until, renewed_at, acquired_at)
  values (p_scan_id, p_owner_id, p_workspace_path,
          pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
          pg_catalog.now(), pg_catalog.now())
  on conflict (scan_id) do update set
    owner_id = excluded.owner_id,
    workspace_path = excluded.workspace_path,
    lease_until = excluded.lease_until,
    renewed_at = pg_catalog.now()
  where public.shipcheck_workspace_leases.owner_id = p_owner_id
     or public.shipcheck_workspace_leases.lease_until <= pg_catalog.now()
  returning true into v_acquired;
  return coalesce(v_acquired, false);
end;
$$;

create or replace function public.renew_shipcheck_workspace(
  p_scan_id text,
  p_owner_id text,
  p_lease_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  update public.shipcheck_workspace_leases
  set lease_until = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
      renewed_at = pg_catalog.now()
  where scan_id = p_scan_id
    and owner_id = p_owner_id
    and lease_until > pg_catalog.now();
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.verify_and_release_shipcheck_workspace(
  p_scan_id text,
  p_owner_id text
)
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

revoke all on function public.acquire_shipcheck_workspace(text, text, text, integer) from public, anon, authenticated;
revoke all on function public.renew_shipcheck_workspace(text, text, integer) from public, anon, authenticated;
revoke all on function public.verify_and_release_shipcheck_workspace(text, text) from public, anon, authenticated;
grant execute on function public.acquire_shipcheck_workspace(text, text, text, integer) to service_role;
grant execute on function public.renew_shipcheck_workspace(text, text, integer) to service_role;
grant execute on function public.verify_and_release_shipcheck_workspace(text, text) to service_role;

create or replace function public.defer_shipcheck_job(p_job_id uuid, p_attempts integer)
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
      updated_at = pg_catalog.now()
  where job_id = p_job_id
    and status = 'running'
    and attempts < 3;
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

revoke all on function public.defer_shipcheck_job(uuid, integer) from public, anon, authenticated;
grant execute on function public.defer_shipcheck_job(uuid, integer) to service_role;
