-- ═════════════════════════════════════════════════════════════════════════
-- MTA · Migration 2 · Grants, authorization helpers and Row Level Security
-- Depends on: 20261216000100_core_schema.sql
--
-- Model: a user may touch business data only if a business_members row links
-- them to that business. Membership rows cannot be written by clients at all.
-- ═════════════════════════════════════════════════════════════════════════

-- ── Authorization helpers ────────────────────────────────────────────────
-- SECURITY DEFINER so policies on business_members (and policies that query it)
-- do not recurse into business_members' own RLS. Fixed empty search_path;
-- every reference is schema-qualified. Not reachable through the Data API.
create or replace function private.is_business_member(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.business_members m
    where m.business_id = p_business_id
      and m.user_id = (select auth.uid())
  );
$$;

create or replace function private.has_business_role(p_business_id uuid, p_role text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.business_members m
    where m.business_id = p_business_id
      and m.user_id = (select auth.uid())
      and m.role = p_role
  );
$$;

revoke all on function private.is_business_member(uuid) from public;
revoke all on function private.has_business_role(uuid, text) from public;
grant usage on schema private to authenticated;
grant execute on function private.is_business_member(uuid) to authenticated;
grant execute on function private.has_business_role(uuid, text) to authenticated;

-- ── Table privileges ─────────────────────────────────────────────────────
-- Start from zero for the API roles (Supabase grants ALL by default), then
-- grant only what the app needs. Column lists stop clients from changing
-- ownership/tenancy columns (owner_id, business_id, user_id, id, timestamps).
revoke all on
  public.profiles, public.businesses, public.business_members, public.customers,
  public.products, public.assistant_conversations, public.assistant_messages
from anon, authenticated;

grant select on public.profiles to authenticated;
grant update (full_name, phone_number, preferred_language) on public.profiles to authenticated;

grant select on public.businesses to authenticated;
grant update (business_name, business_type) on public.businesses to authenticated;

grant select on public.business_members to authenticated;  -- read-only for clients

grant select, delete on public.customers to authenticated;
grant insert (business_id, name, phone_number, notes) on public.customers to authenticated;
grant update (name, phone_number, notes) on public.customers to authenticated;

grant select, delete on public.products to authenticated;
grant insert (business_id, name, unit, selling_price_kobo, purchase_cost_kobo, quantity_in_stock, low_stock_threshold)
  on public.products to authenticated;
grant update (name, unit, selling_price_kobo, purchase_cost_kobo, quantity_in_stock, low_stock_threshold)
  on public.products to authenticated;

grant select, delete on public.assistant_conversations to authenticated;
grant insert (business_id, user_id, title) on public.assistant_conversations to authenticated;
grant update (title) on public.assistant_conversations to authenticated;

grant select on public.assistant_messages to authenticated;
grant insert (conversation_id, role, content) on public.assistant_messages to authenticated;

-- ── Enable RLS everywhere ────────────────────────────────────────────────
alter table public.profiles                enable row level security;
alter table public.businesses              enable row level security;
alter table public.business_members        enable row level security;
alter table public.customers               enable row level security;
alter table public.products                enable row level security;
alter table public.assistant_conversations enable row level security;
alter table public.assistant_messages      enable row level security;

-- ── profiles: own row only; created by trigger, never inserted by clients ─
create policy "profiles: read own" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

create policy "profiles: update own" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- ── businesses: members read, owners edit; created only via create_business() ─
create policy "businesses: members read" on public.businesses
  for select to authenticated
  using (private.is_business_member(id));

create policy "businesses: owners update" on public.businesses
  for update to authenticated
  using (private.has_business_role(id, 'owner'))
  with check (private.has_business_role(id, 'owner'));

-- ── business_members: members can see their business's membership list ──
-- No insert/update/delete policies or grants: clients can never change roles.
create policy "business_members: members read" on public.business_members
  for select to authenticated
  using (private.is_business_member(business_id));

-- ── customers ────────────────────────────────────────────────────────────
create policy "customers: members read" on public.customers
  for select to authenticated using (private.is_business_member(business_id));
create policy "customers: members insert" on public.customers
  for insert to authenticated with check (private.is_business_member(business_id));
create policy "customers: members update" on public.customers
  for update to authenticated
  using (private.is_business_member(business_id))
  with check (private.is_business_member(business_id));
create policy "customers: members delete" on public.customers
  for delete to authenticated using (private.is_business_member(business_id));

-- ── products ─────────────────────────────────────────────────────────────
create policy "products: members read" on public.products
  for select to authenticated using (private.is_business_member(business_id));
create policy "products: members insert" on public.products
  for insert to authenticated with check (private.is_business_member(business_id));
create policy "products: members update" on public.products
  for update to authenticated
  using (private.is_business_member(business_id))
  with check (private.is_business_member(business_id));
create policy "products: members delete" on public.products
  for delete to authenticated using (private.is_business_member(business_id));

-- ── assistant_conversations: your own, inside a business you belong to ───
create policy "conversations: own read" on public.assistant_conversations
  for select to authenticated
  using (user_id = (select auth.uid()) and private.is_business_member(business_id));
create policy "conversations: own insert" on public.assistant_conversations
  for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_business_member(business_id));
create policy "conversations: own update" on public.assistant_conversations
  for update to authenticated
  using (user_id = (select auth.uid()) and private.is_business_member(business_id))
  with check (user_id = (select auth.uid()) and private.is_business_member(business_id));
create policy "conversations: own delete" on public.assistant_conversations
  for delete to authenticated
  using (user_id = (select auth.uid()) and private.is_business_member(business_id));

-- ── assistant_messages: follow the conversation; clients insert role=user only ─
-- The subquery runs under assistant_conversations' RLS (no recursion: that
-- table's policies never reference assistant_messages).
create policy "messages: read via own conversation" on public.assistant_messages
  for select to authenticated
  using (exists (
    select 1 from public.assistant_conversations c
    where c.id = conversation_id and c.user_id = (select auth.uid())
  ));
create policy "messages: insert user messages into own conversation" on public.assistant_messages
  for insert to authenticated
  with check (
    role = 'user'
    and exists (
      select 1 from public.assistant_conversations c
      where c.id = conversation_id and c.user_id = (select auth.uid())
    )
  );
