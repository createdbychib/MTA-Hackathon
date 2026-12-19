-- ═════════════════════════════════════════════════════════════════════════
-- MTA · Migration 3 · Profile and business provisioning
-- Depends on: 20261216000100_core_schema.sql, 20261216000200_security.sql
--
-- 1. A trigger on auth.users creates the profile row at sign-up. It works the
--    same whether or not email confirmation is enabled, because it runs when
--    Supabase Auth creates the user, not when a session exists.
-- 2. public.create_business() is the ONLY way to create a business. It runs in
--    one transaction, derives the owner from the JWT (never from the client),
--    and is idempotent: repeated or concurrent calls return the same business.
-- ═════════════════════════════════════════════════════════════════════════

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, left(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), 120))
  on conflict (id) do nothing;
  return new;
end;
$$;
revoke all on function private.handle_new_user() from public;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- Backfill profiles for users who signed up before this migration.
insert into public.profiles (id, full_name)
select u.id, left(btrim(coalesce(u.raw_user_meta_data ->> 'full_name', '')), 120)
from auth.users u
on conflict (id) do nothing;

-- ── Business onboarding RPC ──────────────────────────────────────────────
create or replace function public.create_business(
  p_full_name     text,
  p_business_name text,
  p_business_type text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid           uuid := (select auth.uid());
  v_full_name     text := btrim(coalesce(p_full_name, ''));
  v_business_name text := btrim(coalesce(p_business_name, ''));
  v_business_type text := nullif(btrim(coalesce(p_business_type, '')), '');
  v_business_id   uuid;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if char_length(v_full_name) not between 1 and 120 then
    raise exception 'Please enter your name (up to 120 characters).' using errcode = '22023';
  end if;
  if char_length(v_business_name) not between 1 and 120 then
    raise exception 'Please enter your business name (up to 120 characters).' using errcode = '22023';
  end if;
  if v_business_type is not null and char_length(v_business_type) > 80 then
    raise exception 'Business type must be 80 characters or fewer.' using errcode = '22023';
  end if;

  -- Serialize onboarding per user so double-submits cannot create two businesses.
  perform pg_advisory_xact_lock(hashtextextended('mta.create_business:' || v_uid::text, 0));

  -- Upsert the profile (covers users created before the trigger existed).
  insert into public.profiles (id, full_name)
  values (v_uid, v_full_name)
  on conflict (id) do update set full_name = excluded.full_name;

  -- Idempotent: an existing owned business is returned, not duplicated.
  select m.business_id into v_business_id
  from public.business_members m
  where m.user_id = v_uid and m.role = 'owner'
  order by m.created_at
  limit 1;

  if v_business_id is not null then
    return v_business_id;
  end if;

  insert into public.businesses (owner_id, business_name, business_type)
  values (v_uid, v_business_name, v_business_type)
  returning id into v_business_id;

  insert into public.business_members (business_id, user_id, role)
  values (v_business_id, v_uid, 'owner');

  return v_business_id;
end;
$$;

revoke all on function public.create_business(text, text, text) from public, anon;
grant execute on function public.create_business(text, text, text) to authenticated;

comment on function public.create_business(text, text, text) is
  'Onboarding: creates the caller''s business and owner membership atomically. Idempotent.';
