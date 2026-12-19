-- ═════════════════════════════════════════════════════════════════════════
-- MTA · Migration 1 · Core schema
-- Tables: profiles, businesses, business_members, customers, products,
--         assistant_conversations, assistant_messages
-- Depends on: Supabase auth schema (auth.users).
-- RLS and grants are applied in 20261216000200_security.sql.
--
-- Deliberate ON DELETE choices:
--   * Business-owned data (customers, products, conversations) uses RESTRICT
--     so deleting a business can never silently wipe trader records.
--   * Future ledger tables will also use RESTRICT (never CASCADE).
--   * profiles / memberships follow their auth user (CASCADE), but a user who
--     owns a business cannot be deleted (businesses.owner_id RESTRICT).
-- ═════════════════════════════════════════════════════════════════════════

-- Internal helpers live in a schema that is NOT exposed through the Data API.
create schema if not exists private;
revoke all on schema private from public;

create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function private.set_updated_at() from public;

-- ── profiles ─────────────────────────────────────────────────────────────
create table public.profiles (
  id                 uuid primary key references auth.users (id) on delete cascade,
  full_name          text not null default ''
                       check (char_length(full_name) <= 120),
  phone_number       text
                       check (phone_number is null or phone_number ~ '^\+?[0-9][0-9 ()-]{6,19}$'),
  preferred_language text not null default 'en'
                       check (preferred_language in ('en', 'pcm', 'yo')),  -- English, Nigerian Pidgin, Yoruba
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
comment on table public.profiles is 'One row per Supabase Auth user. Created automatically by the on_auth_user_created trigger.';

-- ── businesses ───────────────────────────────────────────────────────────
create table public.businesses (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references auth.users (id) on delete restrict,
  business_name text not null
                  check (char_length(btrim(business_name)) between 1 and 120),
  business_type text
                  check (business_type is null or char_length(btrim(business_type)) between 1 and 80),
  currency      char(3) not null default 'NGN'
                  check (currency = 'NGN'),  -- widen only when multi-currency is designed
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index businesses_owner_id_idx on public.businesses (owner_id);
comment on table public.businesses is 'A trader''s shop. Access is granted through business_members, never through owner_id alone.';

-- ── business_members ─────────────────────────────────────────────────────
-- The single source of truth for authorization. Additional roles (e.g. staff)
-- can be added later by widening the role CHECK, without redesign.
create table public.business_members (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  role        text not null check (role in ('owner')),
  created_at  timestamptz not null default now(),
  constraint business_members_business_user_key unique (business_id, user_id)
);
create index business_members_user_id_idx on public.business_members (user_id);
create unique index business_members_one_owner_idx
  on public.business_members (business_id) where role = 'owner';
comment on table public.business_members is 'User ↔ business authorization. Writable only by security-definer functions, never by clients.';

-- ── customers ────────────────────────────────────────────────────────────
create table public.customers (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses (id) on delete restrict,
  name         text not null check (char_length(btrim(name)) between 1 and 120),
  phone_number text check (phone_number is null or phone_number ~ '^\+?[0-9][0-9 ()-]{6,19}$'),
  notes        text check (notes is null or char_length(notes) <= 1000),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
-- Leading business_id serves RLS checks; lower(name) serves search.
create index customers_business_id_name_idx on public.customers (business_id, lower(name));
comment on table public.customers is 'A business''s customers. Balances are NOT stored here; they are derived from the ledger.';

-- ── products ─────────────────────────────────────────────────────────────
create table public.products (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references public.businesses (id) on delete restrict,
  name                text not null check (char_length(btrim(name)) between 1 and 120),
  unit                text check (unit is null or char_length(btrim(unit)) between 1 and 30),
  selling_price_kobo  bigint check (selling_price_kobo is null or selling_price_kobo >= 0),
  purchase_cost_kobo  bigint check (purchase_cost_kobo is null or purchase_cost_kobo >= 0),
  quantity_in_stock   numeric(14, 3) check (quantity_in_stock is null or quantity_in_stock >= 0),
  low_stock_threshold numeric(14, 3) check (low_stock_threshold is null or low_stock_threshold >= 0),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create unique index products_business_id_name_key on public.products (business_id, lower(btrim(name)));
comment on table public.products is 'Basic product catalogue. Money is stored as integer kobo.';

-- ── assistant_conversations ──────────────────────────────────────────────
create table public.assistant_conversations (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  user_id     uuid not null references auth.users (id) on delete cascade,
  title       text check (title is null or char_length(title) <= 120),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index assistant_conversations_user_business_idx
  on public.assistant_conversations (user_id, business_id, updated_at desc);
create index assistant_conversations_business_id_idx on public.assistant_conversations (business_id);

-- ── assistant_messages ───────────────────────────────────────────────────
create table public.assistant_messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.assistant_conversations (id) on delete cascade,
  role            text not null check (role in ('user', 'assistant', 'system')),
  content         text not null check (char_length(content) between 1 and 8000),
  structured_data jsonb check (structured_data is null or jsonb_typeof(structured_data) = 'object'),
  created_at      timestamptz not null default now()
);
create index assistant_messages_conversation_created_idx
  on public.assistant_messages (conversation_id, created_at);
comment on table public.assistant_messages is 'Immutable chat log. Clients may only insert role=user; Muyiwa''s replies are written server-side.';

-- ── updated_at triggers ──────────────────────────────────────────────────
create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function private.set_updated_at();
create trigger businesses_set_updated_at before update on public.businesses
  for each row execute function private.set_updated_at();
create trigger customers_set_updated_at before update on public.customers
  for each row execute function private.set_updated_at();
create trigger products_set_updated_at before update on public.products
  for each row execute function private.set_updated_at();
create trigger assistant_conversations_set_updated_at before update on public.assistant_conversations
  for each row execute function private.set_updated_at();
