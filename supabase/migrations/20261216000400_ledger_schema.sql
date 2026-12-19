-- ═════════════════════════════════════════════════════════════════════════
-- MTA · Migration 4 · Ledger schema
-- Tables: transactions, transaction_items, repayments, expenses, agent_activity
-- Depends on: migrations 1–3. Additive only: creates new objects and adds one
-- uniqueness constraint to customers. No existing data is changed.
--
-- Principles
--   * created_at uses clock_timestamp() (not transaction start time) so rows
--     written in one transaction still have a strict, meaningful order.
--   * Money is integer kobo (bigint). No floats anywhere.
--   * Balances are never stored: outstanding = total − paid at sale − repayments.
--   * Clients can only SELECT ledger rows. Every write goes through the
--     SECURITY DEFINER functions in migration 5.
--   * History is append-only. The only permitted change is a one-way,
--     audited reversal (status confirmed → reversed). Deletes are blocked.
--   * Cross-business links are impossible by construction (composite FKs).
-- ═════════════════════════════════════════════════════════════════════════

-- Lets other tables reference (business_id, id) to guarantee same-business links.
alter table public.customers
  add constraint customers_business_id_id_key unique (business_id, id);

-- ── Reporting dates in Nigerian time ─────────────────────────────────────
-- Business dates are stored as DATE in Africa/Lagos, so a sale at 23:30
-- Lagos time is never reported on the following (UTC) day.
create or replace function private.lagos_date(p_at timestamptz default now())
returns date
language sql
stable
set search_path = ''
as $$
  select (p_at at time zone 'Africa/Lagos')::date;
$$;
revoke all on function private.lagos_date(timestamptz) from public;

-- ── Per-business human-readable reference numbers (S-000001 etc.) ───────
create table private.reference_counters (
  business_id uuid not null references public.businesses (id) on delete restrict,
  kind        text not null check (kind in ('sale', 'repayment', 'expense')),
  last_value  bigint not null default 0 check (last_value >= 0),
  primary key (business_id, kind)
);

-- ── transactions (sales) ─────────────────────────────────────────────────
create table public.transactions (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references public.businesses (id) on delete restrict,
  customer_id       uuid,
  transaction_type  text not null default 'sale' check (transaction_type in ('sale')),
  reference_number  text not null,
  total_amount_kobo bigint not null check (total_amount_kobo > 0),
  amount_paid_kobo  bigint not null check (amount_paid_kobo >= 0),
  transaction_date  date not null,
  description       text check (description is null or char_length(description) <= 500),
  status            text not null default 'confirmed' check (status in ('confirmed', 'reversed')),
  reversed_at       timestamptz,
  reversed_by       uuid references auth.users (id) on delete restrict,
  reversal_reason   text check (reversal_reason is null or char_length(btrim(reversal_reason)) between 1 and 300),
  idempotency_key   uuid not null,
  created_by        uuid not null references auth.users (id) on delete restrict,
  created_at        timestamptz not null default clock_timestamp(),
  updated_at        timestamptz not null default now(),

  constraint transactions_paid_not_above_total check (amount_paid_kobo <= total_amount_kobo),
  -- Any unpaid balance must be owed by a known customer.
  constraint transactions_credit_needs_customer check (customer_id is not null or amount_paid_kobo = total_amount_kobo),
  constraint transactions_reversal_consistent check (
    (status = 'confirmed' and reversed_at is null and reversed_by is null and reversal_reason is null)
    or (status = 'reversed' and reversed_at is not null and reversed_by is not null and reversal_reason is not null)
  ),
  constraint transactions_business_reference_key unique (business_id, reference_number),
  constraint transactions_business_idempotency_key unique (business_id, idempotency_key),
  constraint transactions_business_id_id_customer_key unique (business_id, id, customer_id),
  constraint transactions_customer_same_business_fkey
    foreign key (business_id, customer_id) references public.customers (business_id, id) on delete restrict
);
create index transactions_business_date_idx on public.transactions (business_id, transaction_date desc, created_at desc);
create index transactions_customer_idx on public.transactions (customer_id) where customer_id is not null;

-- ── transaction_items ────────────────────────────────────────────────────
create table public.transaction_items (
  id              uuid primary key default gen_random_uuid(),
  transaction_id  uuid not null references public.transactions (id) on delete restrict,
  line_number     integer not null check (line_number between 1 and 50),  -- preserves entry order
  product_id      uuid references public.products (id) on delete restrict,
  description     text not null check (char_length(btrim(description)) between 1 and 200),
  quantity        numeric(14, 3) not null check (quantity > 0),
  unit_price_kobo bigint not null check (unit_price_kobo >= 0),
  line_total_kobo bigint not null check (line_total_kobo >= 0),
  created_at      timestamptz not null default clock_timestamp(),
  -- Deterministic rounding to the nearest kobo (halves round away from zero).
  constraint transaction_items_line_total_exact check (line_total_kobo = round(quantity * unit_price_kobo)),
  constraint transaction_items_transaction_line_key unique (transaction_id, line_number)
);
create index transaction_items_product_idx on public.transaction_items (product_id) where product_id is not null;

-- ── repayments ───────────────────────────────────────────────────────────
create table public.repayments (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses (id) on delete restrict,
  customer_id      uuid not null,
  transaction_id   uuid not null,
  amount_kobo      bigint not null check (amount_kobo > 0),
  payment_method   text check (payment_method is null or payment_method in ('cash', 'transfer', 'pos', 'other')),
  payment_date     date not null,
  reference_number text,  -- MTA receipt number (R-000001); always set by record_repayment
  status           text not null default 'confirmed' check (status in ('confirmed', 'reversed')),
  reversed_at      timestamptz,
  reversed_by      uuid references auth.users (id) on delete restrict,
  reversal_reason  text check (reversal_reason is null or char_length(btrim(reversal_reason)) between 1 and 300),
  idempotency_key  uuid not null,
  created_by       uuid not null references auth.users (id) on delete restrict,
  created_at       timestamptz not null default clock_timestamp(),
  updated_at       timestamptz not null default now(),

  constraint repayments_reversal_consistent check (
    (status = 'confirmed' and reversed_at is null and reversed_by is null and reversal_reason is null)
    or (status = 'reversed' and reversed_at is not null and reversed_by is not null and reversal_reason is not null)
  ),
  constraint repayments_business_reference_key unique (business_id, reference_number),
  constraint repayments_business_idempotency_key unique (business_id, idempotency_key),
  constraint repayments_customer_same_business_fkey
    foreign key (business_id, customer_id) references public.customers (business_id, id) on delete restrict,
  -- The repayment's customer must be the sale's customer, in the same business.
  constraint repayments_sale_same_business_customer_fkey
    foreign key (business_id, transaction_id, customer_id)
    references public.transactions (business_id, id, customer_id) on delete restrict
);
create index repayments_business_date_idx on public.repayments (business_id, payment_date desc, created_at desc);
create index repayments_transaction_idx on public.repayments (transaction_id);
create index repayments_customer_idx on public.repayments (customer_id);

-- ── expenses ─────────────────────────────────────────────────────────────
create table public.expenses (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses (id) on delete restrict,
  reference_number text not null,
  category         text not null check (category in (
                     'stock_purchase', 'transport', 'rent', 'electricity', 'staff', 'packaging', 'other')),
  description      text check (description is null or char_length(description) <= 500),
  amount_kobo      bigint not null check (amount_kobo > 0),
  expense_date     date not null,
  payment_method   text check (payment_method is null or payment_method in ('cash', 'transfer', 'pos', 'other')),
  status           text not null default 'confirmed' check (status in ('confirmed', 'reversed')),
  reversed_at      timestamptz,
  reversed_by      uuid references auth.users (id) on delete restrict,
  reversal_reason  text check (reversal_reason is null or char_length(btrim(reversal_reason)) between 1 and 300),
  idempotency_key  uuid not null,
  created_by       uuid not null references auth.users (id) on delete restrict,
  created_at       timestamptz not null default clock_timestamp(),
  updated_at       timestamptz not null default now(),

  constraint expenses_reversal_consistent check (
    (status = 'confirmed' and reversed_at is null and reversed_by is null and reversal_reason is null)
    or (status = 'reversed' and reversed_at is not null and reversed_by is not null and reversal_reason is not null)
  ),
  constraint expenses_business_reference_key unique (business_id, reference_number),
  constraint expenses_business_idempotency_key unique (business_id, idempotency_key)
);
create index expenses_business_date_idx on public.expenses (business_id, expense_date desc, created_at desc);

-- ── agent_activity (audit trail; Muyiwa will write here later) ───────────
create table public.agent_activity (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses (id) on delete restrict,
  user_id          uuid not null references auth.users (id) on delete restrict,
  action           text not null check (char_length(action) between 1 and 60),
  action_reference text check (action_reference is null or char_length(action_reference) <= 120),
  status           text not null check (status in ('pending', 'succeeded', 'failed', 'cancelled')),
  metadata         jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at       timestamptz not null default clock_timestamp()
);
create index agent_activity_business_created_idx on public.agent_activity (business_id, created_at desc);

-- ── Append-only guards (apply to every role, including service_role) ─────
create or replace function private.guard_ledger_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_mutable constant text[] := array['status', 'reversed_at', 'reversed_by', 'reversal_reason', 'updated_at'];
begin
  if old.status = 'confirmed' and new.status = 'reversed'
     and (to_jsonb(old) - v_mutable) = (to_jsonb(new) - v_mutable) then
    new.updated_at := now();
    return new;
  end if;
  raise exception 'Confirmed financial records cannot be edited. Reverse the record instead.'
    using errcode = '55000', hint = 'immutable_record';
end;
$$;

create or replace function private.block_ledger_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Financial history cannot be % (table %).', lower(tg_op), tg_table_name
    using errcode = '55000', hint = 'immutable_record';
end;
$$;
revoke all on function private.guard_ledger_update() from public;
revoke all on function private.block_ledger_change() from public;

create trigger transactions_guard_update before update on public.transactions
  for each row execute function private.guard_ledger_update();
create trigger repayments_guard_update before update on public.repayments
  for each row execute function private.guard_ledger_update();
create trigger expenses_guard_update before update on public.expenses
  for each row execute function private.guard_ledger_update();

create trigger transactions_block_delete before delete on public.transactions
  for each row execute function private.block_ledger_change();
create trigger repayments_block_delete before delete on public.repayments
  for each row execute function private.block_ledger_change();
create trigger expenses_block_delete before delete on public.expenses
  for each row execute function private.block_ledger_change();
create trigger transaction_items_block_change before update or delete on public.transaction_items
  for each row execute function private.block_ledger_change();
create trigger agent_activity_block_change before update or delete on public.agent_activity
  for each row execute function private.block_ledger_change();

-- ── Privileges: read-only for signed-in users; nothing for anon ──────────
revoke all on public.transactions, public.transaction_items, public.repayments,
  public.expenses, public.agent_activity from anon, authenticated;
grant select on public.transactions, public.transaction_items, public.repayments,
  public.expenses, public.agent_activity to authenticated;

-- ── RLS ──────────────────────────────────────────────────────────────────
alter table public.transactions      enable row level security;
alter table public.transaction_items enable row level security;
alter table public.repayments        enable row level security;
alter table public.expenses          enable row level security;
alter table public.agent_activity    enable row level security;
alter table private.reference_counters enable row level security;  -- no policies: functions only

create policy "transactions: members read" on public.transactions
  for select to authenticated using (private.is_business_member(business_id));

-- Items inherit access from their parent sale (the subquery runs under
-- transactions' RLS; no recursion because transactions never reads items).
create policy "transaction_items: read via parent sale" on public.transaction_items
  for select to authenticated
  using (exists (select 1 from public.transactions t where t.id = transaction_id));

create policy "repayments: members read" on public.repayments
  for select to authenticated using (private.is_business_member(business_id));

create policy "expenses: members read" on public.expenses
  for select to authenticated using (private.is_business_member(business_id));

create policy "agent_activity: members read" on public.agent_activity
  for select to authenticated using (private.is_business_member(business_id));
