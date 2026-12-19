-- ═════════════════════════════════════════════════════════════════════════
-- MTA · Migration 6 · Muyiwa: shared validation + pending operations
-- Depends on: migrations 1–5. Additive: new table and functions; the three
-- record_* functions are re-created with identical behaviour but now share
-- their validation with the preview path (so previews == real results).
--
-- Flow:  AI extracts → Edge Function calls assistant_prepare_operation()
--        (validated, nothing written to the ledger) → trader sees card →
--        assistant_confirm_operation(id) re-validates and calls record_*()
--        with the stored, server-created parameters and idempotency key.
-- ═════════════════════════════════════════════════════════════════════════

-- ── Shared validators (no writes; raise the same errors as record_*) ─────
create or replace function private.validate_sale_input(
  p_business_id        uuid,
  p_items              jsonb,
  p_amount_paid_kobo   bigint,
  p_customer_id        uuid,
  p_new_customer_name  text,
  p_new_customer_phone text,
  p_description        text,
  p_transaction_date   date
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  c_max_kobo constant bigint := 1000000000000;
  v_item      jsonb;
  v_desc      text;
  v_qty       numeric;
  v_price     numeric;
  v_product   uuid;
  v_line      bigint;
  v_n         integer := 0;
  v_total     bigint := 0;
  v_items     jsonb := '[]'::jsonb;
  v_new_name  text := nullif(btrim(coalesce(p_new_customer_name, '')), '');
  v_new_phone text := nullif(btrim(coalesce(p_new_customer_phone, '')), '');
  v_note      text := nullif(btrim(coalesce(p_description, '')), '');
  v_customer_name text;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 50 then
    perform private.invalid('A sale needs between 1 and 50 items.', 'invalid_items');
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_n := v_n + 1;
    if jsonb_typeof(v_item) <> 'object' then
      perform private.invalid('Each item must be an object.', 'invalid_items');
    end if;
    v_desc := btrim(coalesce(v_item ->> 'description', ''));
    if char_length(v_desc) not between 1 and 200 then
      perform private.invalid('Each item needs a description (up to 200 characters).', 'invalid_items');
    end if;
    if jsonb_typeof(v_item -> 'quantity') is distinct from 'number' then
      perform private.invalid('Quantity must be a number.', 'invalid_quantity');
    end if;
    v_qty := (v_item ->> 'quantity')::numeric;
    if v_qty <= 0 or v_qty > 1000000 or v_qty <> round(v_qty, 3) then
      perform private.invalid('Quantity must be more than 0, with at most 3 decimal places.', 'invalid_quantity');
    end if;
    if jsonb_typeof(v_item -> 'unit_price_kobo') is distinct from 'number' then
      perform private.invalid('Unit price must be a number.', 'invalid_amount');
    end if;
    v_price := (v_item ->> 'unit_price_kobo')::numeric;
    if v_price < 0 or v_price <> trunc(v_price) or v_price > c_max_kobo then
      perform private.invalid('Unit price must be a whole number of kobo, 0 or more.', 'invalid_amount');
    end if;
    v_product := null;
    if jsonb_typeof(v_item -> 'product_id') = 'string' then
      begin
        v_product := (v_item ->> 'product_id')::uuid;
      exception when invalid_text_representation then
        perform private.invalid('Invalid product.', 'product_not_found');
      end;
      if not exists (select 1 from public.products p where p.id = v_product and p.business_id = p_business_id) then
        perform private.invalid('Product not found in this business.', 'product_not_found');
      end if;
    end if;

    v_line  := round(v_qty * v_price)::bigint;
    v_total := v_total + v_line;
    if v_total > c_max_kobo then
      perform private.invalid('Sale total is too large.', 'invalid_amount');
    end if;
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'line_number', v_n, 'description', v_desc, 'quantity', v_qty, 'unit_price_kobo', v_price::bigint,
      'line_total_kobo', v_line, 'product_id', v_product));
  end loop;

  if v_total <= 0 then
    perform private.invalid('Sale total must be more than ₦0.', 'invalid_total');
  end if;
  if p_amount_paid_kobo is null or p_amount_paid_kobo < 0 then
    perform private.invalid('Amount paid cannot be negative.', 'invalid_amount');
  end if;
  if p_amount_paid_kobo > v_total then
    perform private.invalid(format('Amount paid (%s) cannot be more than the sale total (%s).',
      private.format_naira(p_amount_paid_kobo), private.format_naira(v_total)), 'overpayment');
  end if;

  if p_customer_id is not null and v_new_name is not null then
    perform private.invalid('Choose an existing customer or add a new one, not both.', 'invalid_customer');
  end if;
  if p_customer_id is not null then
    select c.name into v_customer_name from public.customers c
    where c.id = p_customer_id and c.business_id = p_business_id;
    if not found then
      perform private.invalid('Customer not found in this business.', 'customer_not_found');
    end if;
  end if;
  if v_new_name is not null and char_length(v_new_name) > 120 then
    perform private.invalid('Customer name must be 120 characters or fewer.', 'invalid_customer');
  end if;
  if v_new_phone is not null and v_new_phone !~ '^\+?[0-9][0-9 ()-]{6,19}$' then
    perform private.invalid('Customer phone number is not valid.', 'invalid_customer');
  end if;
  if p_amount_paid_kobo < v_total and p_customer_id is null and v_new_name is null then
    perform private.invalid('Choose the customer who owes the unpaid balance.', 'customer_required');
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    perform private.invalid('Note must be 500 characters or fewer.', 'invalid_description');
  end if;

  return jsonb_build_object(
    'items', v_items,
    'total_amount_kobo', v_total,
    'amount_paid_kobo', p_amount_paid_kobo,
    'outstanding_kobo', v_total - p_amount_paid_kobo,
    'customer_id', p_customer_id,
    'customer_name', coalesce(v_customer_name, v_new_name),
    'new_customer_name', v_new_name,
    'new_customer_phone', v_new_phone,
    'description', v_note,
    'transaction_date', private.check_date(p_transaction_date, 'Sale'));
end;
$$;

create or replace function private.validate_repayment_input(
  p_business_id    uuid,
  p_transaction_id uuid,
  p_amount_kobo    bigint,
  p_payment_method text,
  p_payment_date   date,
  p_customer_id    uuid,
  p_lock           boolean
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_tx     public.transactions%rowtype;
  v_before bigint;
  v_date   date;
  v_name   text;
begin
  if p_amount_kobo is null or p_amount_kobo <= 0 then
    perform private.invalid('Repayment amount must be more than ₦0.', 'invalid_amount');
  end if;
  if p_payment_method is not null and p_payment_method not in ('cash', 'transfer', 'pos', 'other') then
    perform private.invalid('Unknown payment method.', 'invalid_payment_method');
  end if;

  if p_lock then
    select * into v_tx from public.transactions t
    where t.id = p_transaction_id and t.business_id = p_business_id for update;
  else
    select * into v_tx from public.transactions t
    where t.id = p_transaction_id and t.business_id = p_business_id;
  end if;
  if not found then
    perform private.invalid('Sale not found in this business.', 'sale_not_found');
  end if;
  if v_tx.status <> 'confirmed' then
    perform private.invalid('This sale has been reversed, so it cannot be repaid.', 'sale_reversed');
  end if;
  if v_tx.customer_id is null then
    perform private.invalid('This sale was fully paid and has no customer balance.', 'no_balance');
  end if;
  if p_customer_id is not null and p_customer_id <> v_tx.customer_id then
    perform private.invalid('This sale belongs to a different customer.', 'customer_mismatch');
  end if;

  v_before := private.sale_outstanding(v_tx.id);
  if v_before <= 0 then
    perform private.invalid(format('Sale %s is already fully paid.', v_tx.reference_number), 'no_balance');
  end if;
  if p_amount_kobo > v_before then
    perform private.invalid(format('Repayment (%s) is more than the remaining balance on %s (%s).',
      private.format_naira(p_amount_kobo), v_tx.reference_number, private.format_naira(v_before)), 'overpayment');
  end if;
  v_date := private.check_date(p_payment_date, 'Payment');
  if v_date < v_tx.transaction_date then
    perform private.invalid('Payment date cannot be before the sale date.', 'invalid_date');
  end if;

  select c.name into v_name from public.customers c where c.id = v_tx.customer_id;
  return jsonb_build_object(
    'transaction_id', v_tx.id,
    'transaction_reference', v_tx.reference_number,
    'transaction_date', v_tx.transaction_date,
    'customer_id', v_tx.customer_id,
    'customer_name', v_name,
    'sale_total_kobo', v_tx.total_amount_kobo,
    'amount_kobo', p_amount_kobo,
    'outstanding_before_kobo', v_before,
    'outstanding_after_kobo', v_before - p_amount_kobo,
    'payment_method', p_payment_method,
    'payment_date', v_date);
end;
$$;

create or replace function private.validate_expense_input(
  p_category       text,
  p_amount_kobo    bigint,
  p_description    text,
  p_payment_method text,
  p_expense_date   date
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_desc text := nullif(btrim(coalesce(p_description, '')), '');
begin
  if p_category is null or p_category not in
     ('stock_purchase', 'transport', 'rent', 'electricity', 'staff', 'packaging', 'other') then
    perform private.invalid('Choose an expense category.', 'invalid_category');
  end if;
  if p_amount_kobo is null or p_amount_kobo <= 0 then
    perform private.invalid('Expense amount must be more than ₦0.', 'invalid_amount');
  end if;
  if p_amount_kobo > 1000000000000 then
    perform private.invalid('Expense amount is too large.', 'invalid_amount');
  end if;
  if p_category = 'other' and v_desc is null then
    perform private.invalid('Describe what this "Other" expense was for.', 'description_required');
  end if;
  if v_desc is not null and char_length(v_desc) > 500 then
    perform private.invalid('Description must be 500 characters or fewer.', 'invalid_description');
  end if;
  if p_payment_method is not null and p_payment_method not in ('cash', 'transfer', 'pos', 'other') then
    perform private.invalid('Unknown payment method.', 'invalid_payment_method');
  end if;
  return jsonb_build_object(
    'category', p_category, 'amount_kobo', p_amount_kobo, 'description', v_desc,
    'payment_method', p_payment_method, 'expense_date', private.check_date(p_expense_date, 'Expense'));
end;
$$;

create or replace function private.validate_customer_input(p_business_id uuid, p_name text, p_phone text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_name  text := btrim(coalesce(p_name, ''));
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
begin
  if char_length(v_name) not between 1 and 120 then
    perform private.invalid('Customer name must be between 1 and 120 characters.', 'invalid_customer');
  end if;
  if v_phone is not null and v_phone !~ '^\+?[0-9][0-9 ()-]{6,19}$' then
    perform private.invalid('Customer phone number is not valid.', 'invalid_customer');
  end if;
  if exists (select 1 from public.customers c
             where c.business_id = p_business_id and lower(btrim(c.name)) = lower(v_name)) then
    perform private.invalid(format('A customer named %s already exists.', v_name), 'customer_exists');
  end if;
  return jsonb_build_object('name', v_name, 'phone_number', v_phone);
end;
$$;

revoke all on function
  private.validate_sale_input(uuid, jsonb, bigint, uuid, text, text, text, date),
  private.validate_repayment_input(uuid, uuid, bigint, text, date, uuid, boolean),
  private.validate_expense_input(text, bigint, text, text, date),
  private.validate_customer_input(uuid, text, text)
from public;

-- ── record_* re-created on top of the shared validators (same contract) ──
create or replace function public.record_sale(
  p_business_id        uuid,
  p_idempotency_key    uuid,
  p_items              jsonb,
  p_amount_paid_kobo   bigint,
  p_customer_id        uuid default null,
  p_new_customer_name  text default null,
  p_new_customer_phone text default null,
  p_description        text default null,
  p_transaction_date   date default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid;
  v          jsonb;
  v_total    bigint;
  v_customer uuid;
  v_existing public.transactions%rowtype;
  v_tx_id    uuid;
  v_ref      text;
begin
  v_uid := private.require_member(p_business_id);
  if p_idempotency_key is null then
    perform private.invalid('Missing request key. Please try again.', 'idempotency_key_required');
  end if;

  v := private.validate_sale_input(p_business_id, p_items, p_amount_paid_kobo, p_customer_id,
         p_new_customer_name, p_new_customer_phone, p_description, p_transaction_date);
  v_total := (v ->> 'total_amount_kobo')::bigint;
  v_customer := (v ->> 'customer_id')::uuid;

  perform pg_advisory_xact_lock(hashtextextended('mta.sale:' || p_business_id::text || ':' || p_idempotency_key::text, 0));
  select * into v_existing from public.transactions t
  where t.business_id = p_business_id and t.idempotency_key = p_idempotency_key;
  if found then
    if v_existing.total_amount_kobo <> v_total
       or v_existing.amount_paid_kobo <> p_amount_paid_kobo
       or (p_customer_id is not null and v_existing.customer_id is distinct from p_customer_id) then
      perform private.invalid('This request key was already used for a different sale.', 'idempotency_conflict');
    end if;
    return private.sale_result(v_existing.id, true);
  end if;

  if v ->> 'new_customer_name' is not null then
    insert into public.customers (business_id, name, phone_number)
    values (p_business_id, v ->> 'new_customer_name', v ->> 'new_customer_phone')
    returning id into v_customer;
  end if;

  v_ref := private.next_reference(p_business_id, 'sale');
  insert into public.transactions (
    business_id, customer_id, transaction_type, reference_number, total_amount_kobo,
    amount_paid_kobo, transaction_date, description, idempotency_key, created_by)
  values (
    p_business_id, v_customer, 'sale', v_ref, v_total,
    p_amount_paid_kobo, (v ->> 'transaction_date')::date, v ->> 'description', p_idempotency_key, v_uid)
  returning id into v_tx_id;

  insert into public.transaction_items (transaction_id, line_number, product_id, description, quantity, unit_price_kobo, line_total_kobo)
  select v_tx_id, x.line_number, x.product_id, x.description, x.quantity, x.unit_price_kobo, x.line_total_kobo
  from jsonb_to_recordset(v -> 'items') as x(
    line_number integer, description text, quantity numeric, unit_price_kobo bigint, line_total_kobo bigint, product_id uuid);

  perform private.log_activity(p_business_id, v_uid, 'record_sale', v_ref,
    jsonb_build_object('transaction_id', v_tx_id, 'total_amount_kobo', v_total, 'amount_paid_kobo', p_amount_paid_kobo));
  return private.sale_result(v_tx_id, false);
end;
$$;

create or replace function public.record_repayment(
  p_business_id     uuid,
  p_idempotency_key uuid,
  p_transaction_id  uuid,
  p_amount_kobo     bigint,
  p_payment_method  text default null,
  p_payment_date    date default null,
  p_customer_id     uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid;
  v          jsonb;
  v_tx       public.transactions%rowtype;
  v_existing public.repayments%rowtype;
  v_ref      text;
  v_id       uuid;
  v_replayed boolean := false;
  v_customer_outstanding bigint;
begin
  v_uid := private.require_member(p_business_id);
  if p_idempotency_key is null then
    perform private.invalid('Missing request key. Please try again.', 'idempotency_key_required');
  end if;
  if p_amount_kobo is null or p_amount_kobo <= 0 then
    perform private.invalid('Repayment amount must be more than ₦0.', 'invalid_amount');
  end if;
  if p_payment_method is not null and p_payment_method not in ('cash', 'transfer', 'pos', 'other') then
    perform private.invalid('Unknown payment method.', 'invalid_payment_method');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('mta.repayment:' || p_business_id::text || ':' || p_idempotency_key::text, 0));
  select * into v_existing from public.repayments r
  where r.business_id = p_business_id and r.idempotency_key = p_idempotency_key;
  if found then
    if v_existing.transaction_id is distinct from p_transaction_id or v_existing.amount_kobo <> p_amount_kobo then
      perform private.invalid('This request key was already used for a different repayment.', 'idempotency_conflict');
    end if;
    v_id := v_existing.id;
    v_replayed := true;
  else
    -- Locks the sale row so concurrent repayments cannot both pass the balance check.
    v := private.validate_repayment_input(p_business_id, p_transaction_id, p_amount_kobo,
           p_payment_method, p_payment_date, p_customer_id, true);
    v_ref := private.next_reference(p_business_id, 'repayment');
    insert into public.repayments (
      business_id, customer_id, transaction_id, amount_kobo, payment_method,
      payment_date, reference_number, idempotency_key, created_by)
    values (
      p_business_id, (v ->> 'customer_id')::uuid, p_transaction_id, p_amount_kobo, p_payment_method,
      (v ->> 'payment_date')::date, v_ref, p_idempotency_key, v_uid)
    returning id into v_id;
    perform private.log_activity(p_business_id, v_uid, 'record_repayment', v_ref,
      jsonb_build_object('repayment_id', v_id, 'transaction_id', p_transaction_id, 'amount_kobo', p_amount_kobo));
  end if;

  select * into v_existing from public.repayments r where r.id = v_id;
  select * into v_tx from public.transactions t where t.id = v_existing.transaction_id;
  select coalesce(sum(private.sale_outstanding(t.id)), 0) into v_customer_outstanding
  from public.transactions t
  where t.business_id = p_business_id and t.customer_id = v_tx.customer_id and t.status = 'confirmed';

  return jsonb_build_object(
    'repayment_id', v_existing.id,
    'reference_number', v_existing.reference_number,
    'transaction_id', v_tx.id,
    'transaction_reference', v_tx.reference_number,
    'customer_id', v_tx.customer_id,
    'amount_kobo', v_existing.amount_kobo,
    'payment_date', v_existing.payment_date,
    'payment_method', v_existing.payment_method,
    'sale_total_kobo', v_tx.total_amount_kobo,
    'sale_outstanding_kobo', private.sale_outstanding(v_tx.id),
    'customer_outstanding_kobo', v_customer_outstanding,
    'replayed', v_replayed);
end;
$$;

create or replace function public.record_expense(
  p_business_id     uuid,
  p_idempotency_key uuid,
  p_category        text,
  p_amount_kobo     bigint,
  p_description     text default null,
  p_payment_method  text default null,
  p_expense_date    date default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid;
  v          jsonb;
  v_existing public.expenses%rowtype;
  v_ref      text;
  v_replayed boolean := false;
begin
  v_uid := private.require_member(p_business_id);
  if p_idempotency_key is null then
    perform private.invalid('Missing request key. Please try again.', 'idempotency_key_required');
  end if;
  v := private.validate_expense_input(p_category, p_amount_kobo, p_description, p_payment_method, p_expense_date);

  perform pg_advisory_xact_lock(hashtextextended('mta.expense:' || p_business_id::text || ':' || p_idempotency_key::text, 0));
  select * into v_existing from public.expenses e
  where e.business_id = p_business_id and e.idempotency_key = p_idempotency_key;
  if found then
    if v_existing.amount_kobo <> p_amount_kobo or v_existing.category <> p_category then
      perform private.invalid('This request key was already used for a different expense.', 'idempotency_conflict');
    end if;
    v_replayed := true;
  else
    v_ref := private.next_reference(p_business_id, 'expense');
    insert into public.expenses (
      business_id, reference_number, category, description, amount_kobo,
      expense_date, payment_method, idempotency_key, created_by)
    values (
      p_business_id, v_ref, p_category, v ->> 'description', p_amount_kobo,
      (v ->> 'expense_date')::date, p_payment_method, p_idempotency_key, v_uid)
    returning * into v_existing;
    perform private.log_activity(p_business_id, v_uid, 'record_expense', v_ref,
      jsonb_build_object('expense_id', v_existing.id, 'amount_kobo', p_amount_kobo, 'category', p_category));
  end if;

  return jsonb_build_object(
    'expense_id', v_existing.id,
    'reference_number', v_existing.reference_number,
    'category', v_existing.category,
    'description', v_existing.description,
    'amount_kobo', v_existing.amount_kobo,
    'expense_date', v_existing.expense_date,
    'payment_method', v_existing.payment_method,
    'replayed', v_replayed);
end;
$$;

-- ── Pending operations ───────────────────────────────────────────────────
create table public.assistant_pending_operations (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references public.businesses (id) on delete restrict,
  user_id         uuid not null references auth.users (id) on delete cascade,
  conversation_id uuid references public.assistant_conversations (id) on delete cascade,
  kind            text not null check (kind in ('sale', 'repayment', 'expense', 'customer')),
  params          jsonb not null check (jsonb_typeof(params) = 'object'),   -- server-normalised arguments
  preview         jsonb not null check (jsonb_typeof(preview) = 'object'),  -- database-calculated preview
  language        text not null default 'en' check (language in ('en', 'pcm', 'yo')),
  status          text not null default 'pending' check (status in ('pending', 'confirmed', 'cancelled', 'expired')),
  idempotency_key uuid not null default gen_random_uuid() unique,           -- reused by record_* on retry
  result          jsonb,
  expires_at      timestamptz not null,
  created_at      timestamptz not null default clock_timestamp(),
  resolved_at     timestamptz,
  constraint assistant_pending_resolution_consistent check (
    (status = 'pending' and resolved_at is null and result is null)
    or (status = 'confirmed' and resolved_at is not null and result is not null)
    or (status in ('cancelled', 'expired') and resolved_at is not null and result is null))
);
create index assistant_pending_user_status_idx on public.assistant_pending_operations (user_id, status, created_at desc);
create index assistant_pending_conversation_idx on public.assistant_pending_operations (conversation_id) where conversation_id is not null;
create index assistant_pending_business_idx on public.assistant_pending_operations (business_id);

-- Tamper-proof: the operation's content never changes; status only leaves 'pending' once.
create or replace function private.guard_pending_operation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Pending operations cannot be deleted.' using errcode = '55000', hint = 'immutable_record';
  end if;
  if old.status <> 'pending'
     or new.id <> old.id or new.business_id <> old.business_id or new.user_id <> old.user_id
     or new.conversation_id is distinct from old.conversation_id or new.kind <> old.kind
     or new.params <> old.params or new.preview <> old.preview or new.language <> old.language
     or new.idempotency_key <> old.idempotency_key or new.expires_at <> old.expires_at
     or new.created_at <> old.created_at then
    raise exception 'This operation can no longer be changed.' using errcode = '55000', hint = 'immutable_record';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_pending_operation() from public;
create trigger assistant_pending_guard before update or delete on public.assistant_pending_operations
  for each row execute function private.guard_pending_operation();

revoke all on public.assistant_pending_operations from anon, authenticated;
grant select on public.assistant_pending_operations to authenticated;
alter table public.assistant_pending_operations enable row level security;
create policy "pending operations: own read" on public.assistant_pending_operations
  for select to authenticated
  using (user_id = (select auth.uid()) and private.is_business_member(business_id));

-- ── prepare ──────────────────────────────────────────────────────────────
-- p_params by kind (all amounts integer kobo):
--   sale:      items[], amount_paid_kobo, customer_id?, new_customer_name?, new_customer_phone?, description?, transaction_date?
--   repayment: transaction_id, amount_kobo, payment_method?, payment_date?, customer_id?
--   expense:   category, amount_kobo, description?, payment_method?, expense_date?
--   customer:  name, phone_number?
create or replace function public.assistant_prepare_operation(
  p_business_id     uuid,
  p_conversation_id uuid,
  p_kind            text,
  p_params          jsonb,
  p_language        text default 'en'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_ttl constant interval := interval '15 minutes';
  v_uid     uuid := private.require_member(p_business_id);
  p         jsonb := coalesce(p_params, '{}'::jsonb);
  v_preview jsonb;
  v_params  jsonb;
  v_id      uuid;
  v_expires timestamptz := now() + c_ttl;
begin
  if jsonb_typeof(p) <> 'object' then
    perform private.invalid('Invalid operation details.', 'invalid_params');
  end if;
  if coalesce(p_language, 'en') not in ('en', 'pcm', 'yo') then
    perform private.invalid('Unsupported language.', 'invalid_params');
  end if;
  if p_conversation_id is not null and not exists (
    select 1 from public.assistant_conversations c
    where c.id = p_conversation_id and c.business_id = p_business_id and c.user_id = v_uid
  ) then
    perform private.invalid('Conversation not found.', 'conversation_not_found');
  end if;
  if (select count(*) from public.assistant_pending_operations o
      where o.user_id = v_uid and o.created_at > now() - interval '10 minutes') >= 30 then
    perform private.invalid('Too many pending operations. Please wait a few minutes.', 'rate_limited');
  end if;

  begin
    case p_kind
      when 'sale' then
        v_preview := private.validate_sale_input(p_business_id, p -> 'items', (p ->> 'amount_paid_kobo')::bigint,
          (p ->> 'customer_id')::uuid, p ->> 'new_customer_name', p ->> 'new_customer_phone',
          p ->> 'description', (p ->> 'transaction_date')::date);
        v_params := jsonb_build_object(
          'items', (select jsonb_agg(jsonb_build_object('description', i ->> 'description',
                      'quantity', (i ->> 'quantity')::numeric, 'unit_price_kobo', (i ->> 'unit_price_kobo')::bigint,
                      'product_id', i -> 'product_id') order by (i ->> 'line_number')::int)
                    from jsonb_array_elements(v_preview -> 'items') i),
          'amount_paid_kobo', v_preview -> 'amount_paid_kobo',
          'customer_id', v_preview -> 'customer_id',
          'new_customer_name', v_preview -> 'new_customer_name',
          'new_customer_phone', v_preview -> 'new_customer_phone',
          'description', v_preview -> 'description',
          'transaction_date', v_preview -> 'transaction_date');
      when 'repayment' then
        v_preview := private.validate_repayment_input(p_business_id, (p ->> 'transaction_id')::uuid,
          (p ->> 'amount_kobo')::bigint, p ->> 'payment_method', (p ->> 'payment_date')::date,
          (p ->> 'customer_id')::uuid, false);
        v_params := jsonb_build_object(
          'transaction_id', v_preview -> 'transaction_id', 'amount_kobo', v_preview -> 'amount_kobo',
          'payment_method', v_preview -> 'payment_method', 'payment_date', v_preview -> 'payment_date',
          'customer_id', v_preview -> 'customer_id');
      when 'expense' then
        v_preview := private.validate_expense_input(p ->> 'category', (p ->> 'amount_kobo')::bigint,
          p ->> 'description', p ->> 'payment_method', (p ->> 'expense_date')::date);
        v_params := v_preview;
      when 'customer' then
        v_preview := private.validate_customer_input(p_business_id, p ->> 'name', p ->> 'phone_number');
        v_params := v_preview;
      else
        perform private.invalid('Unsupported operation.', 'invalid_kind');
    end case;
  exception
    -- Only cast failures are remapped; our own validation errors (SQLSTATE 22023,
    -- with a specific hint) must pass through unchanged.
    when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format
         or datetime_field_overflow then
      perform private.invalid('Invalid operation details.', 'invalid_params');
  end;

  -- Only the newest card in a conversation stays actionable.
  if p_conversation_id is not null then
    update public.assistant_pending_operations o
    set status = 'cancelled', resolved_at = now()
    where o.conversation_id = p_conversation_id and o.user_id = v_uid and o.status = 'pending';
  end if;

  insert into public.assistant_pending_operations (
    business_id, user_id, conversation_id, kind, params, preview, language, expires_at)
  values (p_business_id, v_uid, p_conversation_id, p_kind, v_params, v_preview, coalesce(p_language, 'en'), v_expires)
  returning id into v_id;

  insert into public.agent_activity (business_id, user_id, action, action_reference, status, metadata)
  values (p_business_id, v_uid, 'muyiwa_prepare_' || p_kind, v_id::text, 'pending', jsonb_build_object('source', 'muyiwa'));

  return jsonb_build_object('operation_id', v_id, 'kind', p_kind, 'status', 'pending',
                            'preview', v_preview, 'expires_at', v_expires);
end;
$$;

-- ── confirm (single-use; re-validates by calling record_*) ───────────────
create or replace function public.assistant_confirm_operation(p_operation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  op       public.assistant_pending_operations%rowtype;
  p        jsonb;
  v_result jsonb;
  v_ref    text;
begin
  if v_uid is null then
    raise exception 'Please sign in to continue.' using errcode = '28000', hint = 'not_authenticated';
  end if;
  select * into op from public.assistant_pending_operations o where o.id = p_operation_id for update;
  if not found or op.user_id <> v_uid then
    perform private.invalid('This operation was not found.', 'operation_not_found');
  end if;
  perform private.require_member(op.business_id);

  if op.status = 'confirmed' then
    return jsonb_build_object('operation_id', op.id, 'kind', op.kind, 'status', 'confirmed', 'result', op.result, 'replayed', true);
  end if;
  if op.status <> 'pending' then
    return jsonb_build_object('operation_id', op.id, 'kind', op.kind, 'status', op.status, 'replayed', true);
  end if;
  if op.expires_at < now() then
    update public.assistant_pending_operations set status = 'expired', resolved_at = now() where id = op.id;
    return jsonb_build_object('operation_id', op.id, 'kind', op.kind, 'status', 'expired', 'replayed', false);
  end if;

  p := op.params;
  -- record_* re-run every validation and are idempotent on op.idempotency_key, so a
  -- failed or interrupted confirmation can be retried without double-recording.
  case op.kind
    when 'sale' then
      v_result := public.record_sale(op.business_id, op.idempotency_key, p -> 'items',
        (p ->> 'amount_paid_kobo')::bigint, (p ->> 'customer_id')::uuid, p ->> 'new_customer_name',
        p ->> 'new_customer_phone', p ->> 'description', (p ->> 'transaction_date')::date);
      v_ref := v_result ->> 'reference_number';
    when 'repayment' then
      v_result := public.record_repayment(op.business_id, op.idempotency_key, (p ->> 'transaction_id')::uuid,
        (p ->> 'amount_kobo')::bigint, p ->> 'payment_method', (p ->> 'payment_date')::date, (p ->> 'customer_id')::uuid);
      v_ref := v_result ->> 'reference_number';
    when 'expense' then
      v_result := public.record_expense(op.business_id, op.idempotency_key, p ->> 'category',
        (p ->> 'amount_kobo')::bigint, p ->> 'description', p ->> 'payment_method', (p ->> 'expense_date')::date);
      v_ref := v_result ->> 'reference_number';
    when 'customer' then
      p := private.validate_customer_input(op.business_id, p ->> 'name', p ->> 'phone_number');
      insert into public.customers (business_id, name, phone_number)
      values (op.business_id, p ->> 'name', p ->> 'phone_number')
      returning jsonb_build_object('customer_id', id, 'name', name, 'phone_number', phone_number) into v_result;
      v_ref := v_result ->> 'name';
  end case;

  update public.assistant_pending_operations
  set status = 'confirmed', result = v_result, resolved_at = now()
  where id = op.id;

  insert into public.agent_activity (business_id, user_id, action, action_reference, status, metadata)
  values (op.business_id, v_uid, 'muyiwa_confirm_' || op.kind, v_ref, 'succeeded',
          jsonb_build_object('source', 'muyiwa', 'operation_id', op.id));

  return jsonb_build_object('operation_id', op.id, 'kind', op.kind, 'status', 'confirmed', 'result', v_result, 'replayed', false);
end;
$$;

create or replace function public.assistant_cancel_operation(p_operation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  op    public.assistant_pending_operations%rowtype;
begin
  if v_uid is null then
    raise exception 'Please sign in to continue.' using errcode = '28000', hint = 'not_authenticated';
  end if;
  select * into op from public.assistant_pending_operations o where o.id = p_operation_id for update;
  if not found or op.user_id <> v_uid then
    perform private.invalid('This operation was not found.', 'operation_not_found');
  end if;
  if op.status = 'pending' then
    update public.assistant_pending_operations set status = 'cancelled', resolved_at = now() where id = op.id;
    insert into public.agent_activity (business_id, user_id, action, action_reference, status, metadata)
    values (op.business_id, v_uid, 'muyiwa_cancel_' || op.kind, op.id::text, 'cancelled', jsonb_build_object('source', 'muyiwa'));
    return jsonb_build_object('operation_id', op.id, 'status', 'cancelled');
  end if;
  return jsonb_build_object('operation_id', op.id, 'status', op.status);
end;
$$;

revoke all on function
  public.assistant_prepare_operation(uuid, uuid, text, jsonb, text),
  public.assistant_confirm_operation(uuid),
  public.assistant_cancel_operation(uuid)
from public, anon;
grant execute on function
  public.assistant_prepare_operation(uuid, uuid, text, jsonb, text),
  public.assistant_confirm_operation(uuid),
  public.assistant_cancel_operation(uuid)
to authenticated;
