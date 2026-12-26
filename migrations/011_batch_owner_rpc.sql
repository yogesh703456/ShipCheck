-- Add a service-role-only atomic batch persistence RPC.
-- A batch ID can only be created or updated by its owning authenticated user.

create or replace function public.persist_shipcheck_batch(
  p_batch_id text,
  p_user_id uuid,
  p_username text,
  p_items jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing_user uuid;
begin
  if p_batch_id is null or length(p_batch_id) < 8 or length(p_batch_id) > 100
     or p_user_id is null
     or p_username is null or length(p_username) > 39
     or p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) > 300 then
    return false;
  end if;

  select b.user_id into v_existing_user
  from public.batches b
  where b.batch_id = p_batch_id
  for update;

  if found and v_existing_user is distinct from p_user_id then
    return false;
  end if;

  insert into public.batches(batch_id, user_id, username, items, created_at)
  values (p_batch_id, p_user_id, p_username, p_items, pg_catalog.now())
  on conflict (batch_id) do update set
    username = excluded.username,
    items = excluded.items,
    created_at = public.batches.created_at;

  return true;
end;
$$;

revoke all on function public.persist_shipcheck_batch(text, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.persist_shipcheck_batch(text, uuid, text, jsonb)
  to service_role;
