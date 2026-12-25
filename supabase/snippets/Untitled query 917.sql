-- Private username-to-email mapping. Passwords remain exclusively in Supabase Auth.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  username text not null,
  username_normalized text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_username_format check (username_normalized ~ '^[a-z0-9][a-z0-9_-]{1,38}$')
);
alter table public.profiles enable row level security;

create or replace function public.handle_shipcheck_user_profile()
returns trigger language plpgsql security definer set search_path = public as $$
declare candidate text;
begin
  candidate := lower(trim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  if candidate !~ '^[a-z0-9][a-z0-9_-]{1,38}$' then raise exception 'SHIPCHECK_INVALID_USERNAME' using errcode = '22023'; end if;
  insert into public.profiles(id, email, username, username_normalized)
  values (new.id, new.email, new.raw_user_meta_data ->> 'username', candidate);
  return new;
exception when unique_violation then
  raise exception 'SHIPCHECK_USERNAME_TAKEN' using errcode = '23505';
end;
$$;
drop trigger if exists shipcheck_create_profile on auth.users;
create trigger shipcheck_create_profile after insert on auth.users for each row execute function public.handle_shipcheck_user_profile();

create or replace function public.sync_shipcheck_profile_email()
returns trigger language plpgsql security definer set search_path = public as $$
begin update public.profiles set email = new.email, updated_at = now() where id = new.id; return new; end;
$$;
drop trigger if exists shipcheck_sync_profile_email on auth.users;
create trigger shipcheck_sync_profile_email after update of email on auth.users for each row when (old.email is distinct from new.email) execute function public.sync_shipcheck_profile_email();

create or replace function public.sync_shipcheck_profile_username()
returns trigger language plpgsql security definer set search_path = public as $$
declare candidate text;
begin
  candidate := lower(trim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  if candidate !~ '^[a-z0-9][a-z0-9_-]{1,38}$' then raise exception 'SHIPCHECK_INVALID_USERNAME' using errcode = '22023'; end if;
  update public.profiles set username = new.raw_user_meta_data ->> 'username', username_normalized = candidate, updated_at = now() where id = new.id;
  return new;
exception when unique_violation then
  raise exception 'SHIPCHECK_USERNAME_TAKEN' using errcode = '23505';
end;
$$;
drop trigger if exists shipcheck_sync_profile_username on auth.users;
create trigger shipcheck_sync_profile_username after update of raw_user_meta_data on auth.users for each row when (old.raw_user_meta_data ->> 'username' is distinct from new.raw_user_meta_data ->> 'username') execute function public.sync_shipcheck_profile_username();

-- Existing accounts are preserved. Assign each one a unique username before
-- enabling username login for those accounts.
