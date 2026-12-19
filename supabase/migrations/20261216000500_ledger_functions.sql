-- ═════════════════════════════════════════════════════════════════════════
-- MTA · Migration 5 · Ledger functions (the only write path for money)
-- Depends on: migrations 1–4.
--
-- Write functions are SECURITY DEFINER (they bypass RLS to write), so each
-- one verifies the caller and the business itself and filters every query
-- by business_id. Read functions are SECURITY INVOKER: RLS still applies.
--
-- Error contract (consistent for the app and, later, Muyiwa):
--   SQLSTATE 28000  not signed in            hint: not_authenticated
--   SQLSTATE 42501  no access to business    hint: forbidden
--   SQLSTATE 22023  invalid request          hint: specific reason (overpayment, …)
--   SQLSTATE 55000  record cannot change     hint: immutable_record / has_repayments
-- Messages are written to be shown to traders.
-- ═════════════════════════════════════════════════════════════════════════

-- ── Internal helpers ─────────────────────────────────────────────────────
create or replace function private.require_member(p_business_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'Please sign in to continue.' using errcode = '28000', hint = 'not_authenticated';
  end if;
  if p_business_id is null or not exists (
    select 1 from public.business_members m
    where m.business_id = p_business_id and m.user_id = v_uid
  ) then
    raise exception 'Business not found or you do not have access to it.' using errcode = '42501', hint = 'forbidden';
  end if;
  return v_uid;
end;
$$;

create or replace function private.require_owner(p_business_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.require_member(p_business_id);
begin
  if not exists (
    select 1 from public.business_members m
    where m.business_id = p_business_id and m.user_id = v_uid and m.role = 'owner'
  ) then
    raise exception 'Only the business owner can do this.' using errcode = '42501', hint = 'forbidden';
  end if;
  return v_uid;
end;
$$;

create or replace function private.format_naira(p_kobo bigint)
returns text
language sql
immutable
set search_path = ''
as $$
  select '₦' || to_char(p_kobo / 100.0, 'FM999,999,999,999,990.00');
$$;

create or replace function private.invalid(p_message text, p_hint text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception '%', p_message using errcode = '22023', hint = p_hint;
end;
$$;

create or replace function private.next_reference(p_business_id uuid, p_kind text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_n bigint;
begin
  insert into private.reference_counters as rc (business_id, kind, last_value)
  values (p_business_id, p_kind, 1)
  on conflict (business_id, kind) do update set last_value = rc.last_value + 1
  returning rc.last_value into v_n;
  return case p_kind when 'sale' then 'S-' when 'repayment' then 'R-' else 'E-' end
         || lpad(v_n::text, 6, '0');
end;
$$;

create or replace function private.log_activity(
  p_business_id uuid, p_user_id uuid, p_action text, p_reference text, p_metadata jsonb
)
returns void
language sql
set search_path = ''
as $$
  insert into public.agent_activity (business_id, user_id, action, action_reference, status, metadata)
  values (p_business_id, p_user_id, p_action, p_reference, 'succeeded',
          coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object('source', 'app'));
$$;

-- Outstanding on one sale = total − paid at sale − confirmed repayments.
create or replace function private.sale_outstanding(p_transaction_id uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select case when t.status = 'confirmed' then
           t.total_amount_kobo - t.amount_paid_kobo - coalesce((
             select sum(r.amount_kobo) from public.repayments r
             where r.transaction_id = t.id and r.status = 'confirmed'), 0)
         else 0 end::bigint
  from public.transactions t
  where t.id = p_transaction_id;
$$;

create or replace function private.payment_status(p_status text, p_total bigint, p_outstanding bigint)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_status = 'reversed' then 'reversed'
    when p_outstanding = 0 then 'paid'
    when p_outstanding = p_total then 'unpaid'
    else 'partial'
  end;
$$;

create or replace function private.check_date(p_date date, p_label text)
returns date
language plpgsql
stable
set search_path = ''
as $$
declare
  v_today date := private.lagos_date();
  v_date date := coalesce(p_date, v_today);
begin
  if v_date > v_today then
    perform private.invalid(p_label || ' date cannot be in the future.', 'invalid_date');
  end if;
  if v_date < v_today - 366 then
    perform private.invalid(p_label || ' date cannot be more than a year ago.', 'invalid_date');
  end if;
  return v_date;
end;
$$;

-- Structured result for one sale (used by record_sale, reverse_sale).
create or replace function private.sale_result(p_transaction_id uuid, p_replayed boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'transaction_id', t.id,
    'reference_number', t.reference_number,
    'customer_id', t.customer_id,
    'customer_name', c.name,
    'transaction_date', t.transaction_date,
    'total_amount_kobo', t.total_amount_kobo,
    'amount_paid_kobo', t.amount_paid_kobo,
    'repaid_kobo', t.total_amount_kobo - t.amount_paid_kobo - o.outstanding,
    'outstanding_kobo', o.outstanding,
    'payment_status', private.payment_status(t.status, t.total_amount_kobo, o.outstanding),
    'status', t.status,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'description', i.description, 'quantity', i.quantity,
               'unit_price_kobo', i.unit_price_kobo, 'line_total_kobo', i.line_total_kobo,
               'product_id', i.product_id) order by i.line_number)
      from public.transaction_items i where i.transaction_id = t.id), '[]'::jsonb),
    'replayed', p_replayed
  )
  from public.transactions t
  left join public.customers c on c.id = t.customer_id
  cross join lateral (select case when t.status = 'confirmed'
                                  then private.sale_outstanding(t.id) else 0 end as outstanding) o
  where t.id = p_transaction_id;
$$;

-- ═════════════════════════════════════════════════════════════════════════
-- record_sale
-- p_items: [{ "description": "Rice", "quantity": 2, "unit_price_kobo": 4250000,
--             "product_id": "<uuid, optional>" }, …]   (1–50 items)
-- The database computes every line total and the sale total.
-- ═════════════════════════════════════════════════════════════════════════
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
  c_max_kobo constant bigint := 1000000000000;  -- ₦10 billion ceiling per value
  v_uid       uuid;
  v_date      date;
  v_item      jsonb;
  v_desc      text;
  v_qty       numeric;
  v_price     numeric;
  v_product   uuid;
  v_line      bigint;
  v_total     bigint := 0;
  v_items     jsonb := '[]'::jsonb;
  v_new_name  text := nullif(btrim(coalesce(p_new_customer_name, '')), '');
  v_new_phone text := nullif(btrim(coalesce(p_new_customer_phone, '')), '');
  v_note      text := nullif(btrim(coalesce(p_description, '')), '');
  v_customer  uuid := p_customer_id;
  v_existing  public.transactions%rowtype;
  v_tx_id     uuid;
  v_ref       text;
begin
  v_uid := private.require_member(p_business_id);

  if p_idempotency_key is null then
    perform private.invalid('Missing request key. Please try again.', 'idempotency_key_required');
  end if;

  -- Items ------------------------------------------------------------------
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 50 then
    perform private.invalid('A sale needs between 1 and 50 items.', 'invalid_items');
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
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

    v_line  := round(v_qty * v_price)::bigint;  -- nearest kobo, halves away from zero
    v_total := v_total + v_line;
    if v_total > c_max_kobo then
      perform private.invalid('Sale total is too large.', 'invalid_amount');
    end if;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'description', v_desc, 'quantity', v_qty, 'unit_price_kobo', v_price::bigint,
      'line_total_kobo', v_line, 'product_id', v_product));
  end loop;

  if v_total <= 0 then
    perform private.invalid('Sale total must be more than ₦0.', 'invalid_total');
  end if;

  -- Payment, customer, date ------------------------------------------------
  if p_amount_paid_kobo is null or p_amount_paid_kobo < 0 then
    perform private.invalid('Amount paid cannot be negative.', 'invalid_amount');
  end if;
  if p_amount_paid_kobo > v_total then
    perform private.invalid(format('Amount paid (%s) cannot be more than the sale total (%s).',
      private.format_naira(p_amount_paid_kobo), private.format_naira(v_total)), 'overpayment');
  end if;

  if v_customer is not null and v_new_name is not null then
    perform private.invalid('Choose an existing customer or add a new one, not both.', 'invalid_customer');
  end if;
  if v_customer is not null and not exists (
    select 1 from public.customers c where c.id = v_customer and c.business_id = p_business_id
  ) then
    perform private.invalid('Customer not found in this business.', 'customer_not_found');
  end if;
  if v_new_name is not null and char_length(v_new_name) > 120 then
    perform private.invalid('Customer name must be 120 characters or fewer.', 'invalid_customer');
  end if;
  if v_new_phone is not null and v_new_phone !~ '^\+?[0-9][0-9 ()-]{6,19}$' then
    perform private.invalid('Customer phone number is not valid.', 'invalid_customer');
  end if;
  if p_amount_paid_kobo < v_total and v_customer is null and v_new_name is null then
    perform private.invalid('Choose the customer who owes the unpaid balance.', 'customer_required');
  end if;

  if v_note is not null and char_length(v_note) > 500 then
    perform private.invalid('Note must be 500 characters or fewer.', 'invalid_description');
  end if;
  v_date := private.check_date(p_transaction_date, 'Sale');

  -- Idempotency: one request key ⇒ at most one sale ----------------------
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

  -- Write (single transaction: any failure rolls everything back) ---------
  if v_new_name is not null then
    insert into public.customers (business_id, name, phone_number)
    values (p_business_id, v_new_name, v_new_phone)
    returning id into v_customer;
  end if;

  v_ref := private.next_reference(p_business_id, 'sale');

  insert into public.transactions (
    business_id, customer_id, transaction_type, reference_number, total_amount_kobo,
    amount_paid_kobo, transaction_date, description, idempotency_key, created_by)
  values (
    p_business_id, v_customer, 'sale', v_ref, v_total,
    p_amount_paid_kobo, v_date, v_note, p_idempotency_key, v_uid)
  returning id into v_tx_id;

  insert into public.transaction_items (transaction_id, line_number, product_id, description, quantity, unit_price_kobo, line_total_kobo)
  select v_tx_id, e.n::integer, x.product_id, x.description, x.quantity, x.unit_price_kobo, x.line_total_kobo
  from jsonb_array_elements(v_items) with ordinality as e(item, n)
  cross join lateral jsonb_to_record(e.item) as x(
    description text, quantity numeric, unit_price_kobo bigint, line_total_kobo bigint, product_id uuid);

  perform private.log_activity(p_business_id, v_uid, 'record_sale', v_ref,
    jsonb_build_object('transaction_id', v_tx_id, 'total_amount_kobo', v_total, 'amount_paid_kobo', p_amount_paid_kobo));

  return private.sale_result(v_tx_id, false);
end;
$$;

-- ═════════════════════════════════════════════════════════════════════════
-- record_repayment — allocated to exactly one sale; never redistributed.
-- The customer is taken from the sale. p_customer_id is optional and, when
-- given, must match the sale (guards against picking the wrong person).
-- ═════════════════════════════════════════════════════════════════════════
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
  v_tx       public.transactions%rowtype;
  v_existing public.repayments%rowtype;
  v_before   bigint;
  v_date     date;
  v_ref      text;
  v_id       uuid;
  v_customer_outstanding bigint;
  v_replayed boolean := false;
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
    -- Lock the sale so concurrent repayments cannot both pass the balance check.
    select * into v_tx from public.transactions t
    where t.id = p_transaction_id and t.business_id = p_business_id
    for update;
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

    v_ref := private.next_reference(p_business_id, 'repayment');
    insert into public.repayments (
      business_id, customer_id, transaction_id, amount_kobo, payment_method,
      payment_date, reference_number, idempotency_key, created_by)
    values (
      p_business_id, v_tx.customer_id, v_tx.id, p_amount_kobo, p_payment_method,
      v_date, v_ref, p_idempotency_key, v_uid)
    returning id into v_id;

    perform private.log_activity(p_business_id, v_uid, 'record_repayment', v_ref,
      jsonb_build_object('repayment_id', v_id, 'transaction_id', v_tx.id, 'amount_kobo', p_amount_kobo));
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
    'replayed', v_replayed
  );
end;
$$;

-- ═════════════════════════════════════════════════════════════════════════
-- record_expense
-- ═════════════════════════════════════════════════════════════════════════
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
  v_desc     text := nullif(btrim(coalesce(p_description, '')), '');
  v_date     date;
  v_existing public.expenses%rowtype;
  v_ref      text;
  v_replayed boolean := false;
begin
  v_uid := private.require_member(p_business_id);

  if p_idempotency_key is null then
    perform private.invalid('Missing request key. Please try again.', 'idempotency_key_required');
  end if;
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
  v_date := private.check_date(p_expense_date, 'Expense');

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
      p_business_id, v_ref, p_category, v_desc, p_amount_kobo,
      v_date, p_payment_method, p_idempotency_key, v_uid)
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
    'replayed', v_replayed
  );
end;
$$;

-- ═════════════════════════════════════════════════════════════════════════
-- Reversals: the original row is kept, marked reversed with who/when/why.
-- Reversed records are excluded from balances and summaries.
-- ═════════════════════════════════════════════════════════════════════════
create or replace function public.reverse_sale(p_business_id uuid, p_transaction_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := private.require_owner(p_business_id);
  v_reason text := btrim(coalesce(p_reason, ''));
  v_tx     public.transactions%rowtype;
begin
  if char_length(v_reason) not between 1 and 300 then
    perform private.invalid('Give a reason for the reversal (up to 300 characters).', 'reason_required');
  end if;
  select * into v_tx from public.transactions t
  where t.id = p_transaction_id and t.business_id = p_business_id for update;
  if not found then
    perform private.invalid('Sale not found in this business.', 'sale_not_found');
  end if;
  if v_tx.status = 'reversed' then
    return private.sale_result(v_tx.id, true);
  end if;
  if exists (select 1 from public.repayments r where r.transaction_id = v_tx.id and r.status = 'confirmed') then
    raise exception 'This sale has repayments. Reverse those repayments first.'
      using errcode = '55000', hint = 'has_repayments';
  end if;

  update public.transactions
  set status = 'reversed', reversed_at = now(), reversed_by = v_uid, reversal_reason = v_reason
  where id = v_tx.id;

  perform private.log_activity(p_business_id, v_uid, 'reverse_sale', v_tx.reference_number,
    jsonb_build_object('transaction_id', v_tx.id, 'reason', v_reason));
  return private.sale_result(v_tx.id, false);
end;
$$;

create or replace function public.reverse_repayment(p_business_id uuid, p_repayment_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := private.require_owner(p_business_id);
  v_reason text := btrim(coalesce(p_reason, ''));
  v_r      public.repayments%rowtype;
  v_was    text;
begin
  if char_length(v_reason) not between 1 and 300 then
    perform private.invalid('Give a reason for the reversal (up to 300 characters).', 'reason_required');
  end if;
  select * into v_r from public.repayments r
  where r.id = p_repayment_id and r.business_id = p_business_id for update;
  if not found then
    perform private.invalid('Repayment not found in this business.', 'repayment_not_found');
  end if;
  v_was := v_r.status;
  if v_was = 'confirmed' then
    update public.repayments
    set status = 'reversed', reversed_at = now(), reversed_by = v_uid, reversal_reason = v_reason
    where id = v_r.id;
    perform private.log_activity(p_business_id, v_uid, 'reverse_repayment', v_r.reference_number,
      jsonb_build_object('repayment_id', v_r.id, 'reason', v_reason));
  end if;
  return jsonb_build_object(
    'repayment_id', v_r.id, 'reference_number', v_r.reference_number, 'status', 'reversed',
    'sale_outstanding_kobo', private.sale_outstanding(v_r.transaction_id),
    'replayed', v_was = 'reversed');
end;
$$;

create or replace function public.reverse_expense(p_business_id uuid, p_expense_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := private.require_owner(p_business_id);
  v_reason text := btrim(coalesce(p_reason, ''));
  v_e      public.expenses%rowtype;
begin
  if char_length(v_reason) not between 1 and 300 then
    perform private.invalid('Give a reason for the reversal (up to 300 characters).', 'reason_required');
  end if;
  select * into v_e from public.expenses e
  where e.id = p_expense_id and e.business_id = p_business_id for update;
  if not found then
    perform private.invalid('Expense not found in this business.', 'expense_not_found');
  end if;
  if v_e.status = 'confirmed' then
    update public.expenses
    set status = 'reversed', reversed_at = now(), reversed_by = v_uid, reversal_reason = v_reason
    where id = v_e.id;
    perform private.log_activity(p_business_id, v_uid, 'reverse_expense', v_e.reference_number,
      jsonb_build_object('expense_id', v_e.id, 'reason', v_reason));
  end if;
  return jsonb_build_object('expense_id', v_e.id, 'reference_number', v_e.reference_number,
    'status', 'reversed', 'replayed', v_e.status = 'reversed');
end;
$$;

-- ═════════════════════════════════════════════════════════════════════════
-- Read functions (SECURITY INVOKER — RLS applies on top of the checks)
-- ═════════════════════════════════════════════════════════════════════════
create or replace function public.get_customer_balance(p_business_id uuid, p_customer_id uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_c  public.customers%rowtype;
  v_r  jsonb;
begin
  perform private.require_member(p_business_id);
  select * into v_c from public.customers c where c.id = p_customer_id and c.business_id = p_business_id;
  if not found then
    perform private.invalid('Customer not found in this business.', 'customer_not_found');
  end if;

  select jsonb_build_object(
    'customer_id', v_c.id,
    'name', v_c.name,
    'phone_number', v_c.phone_number,
    'total_sales_kobo', coalesce(sum(t.total_amount_kobo), 0),
    'credit_given_kobo', coalesce(sum(t.total_amount_kobo - t.amount_paid_kobo), 0),
    'repaid_kobo', coalesce(sum(t.total_amount_kobo - t.amount_paid_kobo - o.outstanding), 0),
    'outstanding_kobo', coalesce(sum(o.outstanding), 0),
    'sales_count', count(t.id),
    'open_sales_count', count(t.id) filter (where o.outstanding > 0)
  ) into v_r
  from public.transactions t
  cross join lateral (select private.sale_outstanding(t.id) as outstanding) o
  where t.business_id = p_business_id and t.customer_id = v_c.id and t.status = 'confirmed';

  return v_r;
end;
$$;

create or replace function public.get_customer_balances(p_business_id uuid)
returns table (
  customer_id uuid, name text, phone_number text, notes text,
  outstanding_kobo bigint, open_sales_count integer, total_sales_kobo bigint, created_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.require_member(p_business_id);
  return query
  select c.id, c.name, c.phone_number, c.notes,
         coalesce(sum(o.outstanding), 0)::bigint,
         (count(t.id) filter (where o.outstanding > 0))::integer,
         coalesce(sum(t.total_amount_kobo), 0)::bigint,
         c.created_at
  from public.customers c
  left join public.transactions t
    on t.customer_id = c.id and t.business_id = c.business_id and t.status = 'confirmed'
  left join lateral (select private.sale_outstanding(t.id) as outstanding) o on t.id is not null
  where c.business_id = p_business_id
  group by c.id
  order by coalesce(sum(o.outstanding), 0) desc, lower(c.name);
end;
$$;

create or replace function private.period_totals(p_business_id uuid, p_from date, p_to date)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with s as (
    select count(*) as n,
           coalesce(sum(total_amount_kobo), 0) as revenue,
           coalesce(sum(amount_paid_kobo), 0) as paid_at_sale
    from public.transactions
    where business_id = p_business_id and status = 'confirmed'
      and transaction_date between p_from and p_to
  ), r as (
    select coalesce(sum(amount_kobo), 0) as repaid
    from public.repayments
    where business_id = p_business_id and status = 'confirmed'
      and payment_date between p_from and p_to
  ), e as (
    select coalesce(sum(amount_kobo), 0) as spent
    from public.expenses
    where business_id = p_business_id and status = 'confirmed'
      and expense_date between p_from and p_to
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'sales_count', s.n,
    'sales_revenue_kobo', s.revenue,
    'paid_at_sale_kobo', s.paid_at_sale,
    'credit_given_kobo', s.revenue - s.paid_at_sale,
    'repayments_received_kobo', r.repaid,
    'cash_received_kobo', s.paid_at_sale + r.repaid,
    'expenses_kobo', e.spent
  )
  from s, r, e;
$$;

create or replace function public.get_business_financial_summary(p_business_id uuid, p_as_of date default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_today date;
  v_week_start date;
  v_outstanding bigint;
  v_repaid_all bigint;
  v_days jsonb;
begin
  perform private.require_member(p_business_id);
  v_today := coalesce(p_as_of, private.lagos_date());
  v_week_start := date_trunc('week', v_today)::date;  -- Monday

  select coalesce(sum(private.sale_outstanding(t.id)), 0) into v_outstanding
  from public.transactions t
  where t.business_id = p_business_id and t.status = 'confirmed' and t.customer_id is not null;

  select coalesce(sum(amount_kobo), 0) into v_repaid_all
  from public.repayments where business_id = p_business_id and status = 'confirmed';

  select jsonb_agg(jsonb_build_object(
           'date', d::date,
           'sales_revenue_kobo', coalesce((select sum(total_amount_kobo) from public.transactions
              where business_id = p_business_id and status = 'confirmed' and transaction_date = d::date), 0),
           'expenses_kobo', coalesce((select sum(amount_kobo) from public.expenses
              where business_id = p_business_id and status = 'confirmed' and expense_date = d::date), 0),
           'is_future', d::date > v_today) order by d)
  into v_days
  from generate_series(v_week_start, v_week_start + 6, interval '1 day') d;

  return jsonb_build_object(
    'as_of', v_today,
    'timezone', 'Africa/Lagos',
    'today', private.period_totals(p_business_id, v_today, v_today),
    'week', private.period_totals(p_business_id, v_week_start, v_today),
    'week_days', v_days,
    'outstanding_debt_kobo', v_outstanding,
    'total_repayments_kobo', v_repaid_all,
    'profit', jsonb_build_object(
      'available', false,
      'reason', 'Profit needs the cost of goods sold. Sales are not yet linked to purchase costs, so profit cannot be calculated reliably.')
  );
end;
$$;

-- Unified, newest-first history for Records and customer pages.
create or replace function public.get_transaction_history(
  p_business_id      uuid,
  p_kind             text default 'all',     -- all | sale | repayment | expense
  p_customer_id      uuid default null,
  p_only_outstanding boolean default false,  -- sales with a balance only
  p_limit            integer default 50,
  p_offset           integer default 0
)
returns table (
  kind text, id uuid, reference_number text, occurred_on date, created_at timestamptz,
  customer_id uuid, customer_name text, description text, category text, payment_method text,
  amount_kobo bigint, amount_paid_kobo bigint, outstanding_kobo bigint, payment_status text,
  status text, related_transaction_id uuid, related_reference text, item_count integer
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  perform private.require_member(p_business_id);
  if p_kind not in ('all', 'sale', 'repayment', 'expense') then
    perform private.invalid('Unknown record type.', 'invalid_kind');
  end if;

  return query
  select * from (
    -- Sales: amount paid includes repayments so far; outstanding is current.
    select 'sale'::text, t.id, t.reference_number, t.transaction_date, t.created_at,
           t.customer_id, c.name, coalesce(t.description,
             (select string_agg(i.description, ', ' order by i.line_number) from public.transaction_items i where i.transaction_id = t.id)),
           null::text, null::text,
           t.total_amount_kobo, t.total_amount_kobo - o.outstanding, o.outstanding,
           private.payment_status(t.status, t.total_amount_kobo, o.outstanding),
           t.status, null::uuid, null::text,
           (select count(*)::integer from public.transaction_items i where i.transaction_id = t.id)
    from public.transactions t
    left join public.customers c on c.id = t.customer_id
    cross join lateral (select case when t.status = 'confirmed' then private.sale_outstanding(t.id) else 0 end as outstanding) o
    where p_kind in ('all', 'sale') and t.business_id = p_business_id
      and (p_customer_id is null or t.customer_id = p_customer_id)
      and (not p_only_outstanding or o.outstanding > 0)

    union all

    -- Repayments: outstanding = the sale's balance right after this repayment.
    select 'repayment'::text, r.id, r.reference_number, r.payment_date, r.created_at,
           r.customer_id, c.name, null::text, null::text, r.payment_method,
           r.amount_kobo, null::bigint,
           case when r.status = 'confirmed' then
             t.total_amount_kobo - t.amount_paid_kobo - (
               select coalesce(sum(r2.amount_kobo), 0) from public.repayments r2
               where r2.transaction_id = r.transaction_id and r2.status = 'confirmed'
                 and (r2.created_at, r2.id) <= (r.created_at, r.id))
           end::bigint,
           null::text, r.status, t.id, t.reference_number, null::integer
    from public.repayments r
    join public.transactions t on t.id = r.transaction_id
    join public.customers c on c.id = r.customer_id
    where p_kind in ('all', 'repayment') and r.business_id = p_business_id
      and (p_customer_id is null or r.customer_id = p_customer_id)
      and not p_only_outstanding

    union all

    select 'expense'::text, e.id, e.reference_number, e.expense_date, e.created_at,
           null::uuid, null::text, e.description, e.category, e.payment_method,
           e.amount_kobo, null::bigint, null::bigint, null::text, e.status, null::uuid, null::text, null::integer
    from public.expenses e
    where p_kind in ('all', 'expense') and e.business_id = p_business_id
      and p_customer_id is null and not p_only_outstanding
  ) h
  order by 4 desc, 5 desc, 2 desc
  limit v_limit offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

-- ═════════════════════════════════════════════════════════════════════════
-- Execute permissions: signed-in users only; helpers are not API-callable.
-- ═════════════════════════════════════════════════════════════════════════
revoke all on function
  private.require_member(uuid), private.require_owner(uuid), private.format_naira(bigint),
  private.invalid(text, text), private.next_reference(uuid, text),
  private.log_activity(uuid, uuid, text, text, jsonb), private.sale_outstanding(uuid),
  private.payment_status(text, bigint, bigint), private.check_date(date, text),
  private.sale_result(uuid, boolean), private.period_totals(uuid, date, date)
from public;

-- Needed by the SECURITY INVOKER read functions (run as the caller).
grant execute on function
  private.require_member(uuid), private.invalid(text, text), private.sale_outstanding(uuid),
  private.payment_status(text, bigint, bigint), private.period_totals(uuid, date, date),
  private.lagos_date(timestamptz)
to authenticated;

revoke all on function
  public.record_sale(uuid, uuid, jsonb, bigint, uuid, text, text, text, date),
  public.record_repayment(uuid, uuid, uuid, bigint, text, date, uuid),
  public.record_expense(uuid, uuid, text, bigint, text, text, date),
  public.reverse_sale(uuid, uuid, text),
  public.reverse_repayment(uuid, uuid, text),
  public.reverse_expense(uuid, uuid, text),
  public.get_customer_balance(uuid, uuid),
  public.get_customer_balances(uuid),
  public.get_business_financial_summary(uuid, date),
  public.get_transaction_history(uuid, text, uuid, boolean, integer, integer)
from public, anon;

grant execute on function
  public.record_sale(uuid, uuid, jsonb, bigint, uuid, text, text, text, date),
  public.record_repayment(uuid, uuid, uuid, bigint, text, date, uuid),
  public.record_expense(uuid, uuid, text, bigint, text, text, date),
  public.reverse_sale(uuid, uuid, text),
  public.reverse_repayment(uuid, uuid, text),
  public.reverse_expense(uuid, uuid, text),
  public.get_customer_balance(uuid, uuid),
  public.get_customer_balances(uuid),
  public.get_business_financial_summary(uuid, date),
  public.get_transaction_history(uuid, text, uuid, boolean, integer, integer)
to authenticated;
