-- Migration 16 — Prototype 1.3/1.4: provider health and spend ledger, inventory movements,
-- and stock changes as a confirmed Muyiwa operation.
--
-- Part A (providers): shared circuit-breaker state, a strict spend ledger for paid models
--   (reserve before the call, settle after), and per-call usage records. Service role only:
--   traders never see costs or keys. `provider_status()` tells the app which services are
--   degraded (no costs, no keys).
-- Part B (inventory): every change to a product's quantity is logged in stock_movements by a
--   trigger, whoever made it (a manual edit, a Muyiwa operation, a sale). Muyiwa's stock
--   changes go through the same prepare → explicit confirm path as money (new kind 'stock'),
--   idempotent on the operation's key. A sale whose line matches a stocked product reduces
--   its stock (never below zero, never failing the sale).
--
-- Local only. Depends on migrations 1–15. Rollback: supabase/rollbacks/20261218003000_providers_inventory.down.sql

-- ════════════════════════════════ Part A: providers ════════════════════════════════
create table private.provider_health (
  provider   text primary key check (provider in ('gemini', 'groq', 'openrouter', 'naijallm', 'plotweaver')),
  open_until timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 40),
  failures   integer not null default 0 check (failures >= 0),
  updated_at timestamptz not null default now()
);

create table private.provider_budgets (
  provider     text primary key check (provider in ('openrouter')),
  ceiling_usd  numeric(10, 4) not null check (ceiling_usd >= 0 and ceiling_usd <= 8),
  spent_usd    numeric(12, 6) not null default 0 check (spent_usd >= 0),
  reserved_usd numeric(12, 6) not null default 0 check (reserved_usd >= 0),
  expires_at   timestamptz,
  updated_at   timestamptz not null default now()
);

create table private.provider_reservations (
  id           uuid primary key default gen_random_uuid(),
  provider     text not null references private.provider_budgets (provider),
  estimate_usd numeric(12, 6) not null check (estimate_usd > 0),
  actual_usd   numeric(12, 6) check (actual_usd is null or actual_usd >= 0),
  status       text not null default 'reserved' check (status in ('reserved', 'settled')),
  created_at   timestamptz not null default now(),
  settled_at   timestamptz
);

create table private.provider_usage (
  id            bigint generated always as identity primary key,
  provider      text not null,
  model         text not null check (char_length(model) <= 120),
  capability    text not null check (char_length(capability) <= 40),
  ok            boolean not null,
  error_kind    text check (error_kind is null or char_length(error_kind) <= 40),
  latency_ms    integer check (latency_ms is null or latency_ms >= 0),
  input_tokens  integer,
  output_tokens integer,
  cost_usd      numeric(12, 6),
  created_at    timestamptz not null default now()
);
create index provider_usage_created_idx on private.provider_usage (created_at desc);

-- Health: one row per provider, written by the Edge Function (service role).
create or replace function public.provider_health_report(p_provider text, p_ok boolean, p_kind text, p_open_ms integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into private.provider_health as h (provider, open_until, last_error, failures, updated_at)
  values (p_provider,
          case when p_ok then null else now() + make_interval(secs => greatest(0, least(coalesce(p_open_ms, 0), 600000)) / 1000.0) end,
          case when p_ok then null else left(p_kind, 40) end,
          case when p_ok then 0 else 1 end, now())
  on conflict (provider) do update
    set open_until = excluded.open_until,
        last_error = coalesce(excluded.last_error, h.last_error),
        failures   = case when p_ok then 0 else h.failures + 1 end,
        updated_at = now();
end;
$$;

create or replace function public.provider_health_get()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('provider', provider,
           'open_until', case when open_until > now() then open_until end,
           'last_error', last_error, 'failures', failures)), '[]'::jsonb)
  from private.provider_health;
$$;

-- What the app may know: which services are degraded right now. No costs, no keys, no errors.
create or replace function public.provider_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('provider', provider, 'state', 'open', 'until', open_until)), '[]'::jsonb)
  from private.provider_health where open_until > now();
$$;

-- Spend: reserve before a paid call. The ceiling can only go DOWN from what the row holds
-- (a larger secret does not raise it) and never above the authorised $8.
create or replace function public.provider_budget_reserve(p_provider text, p_estimate numeric, p_ceiling numeric, p_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b    private.provider_budgets%rowtype;
  v_id uuid;
begin
  if p_estimate is null or p_estimate <= 0 or p_estimate > 0.5 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_estimate');
  end if;
  insert into private.provider_budgets (provider, ceiling_usd, expires_at)
  values (p_provider, least(greatest(coalesce(p_ceiling, 0), 0), 8), p_expires_at)
  on conflict (provider) do nothing;
  select * into b from private.provider_budgets where provider = p_provider for update;
  update private.provider_budgets
  set ceiling_usd = least(b.ceiling_usd, greatest(coalesce(p_ceiling, 0), 0), 8),
      expires_at  = case when b.expires_at is null then p_expires_at else least(b.expires_at, coalesce(p_expires_at, b.expires_at)) end,
      updated_at  = now()
  where provider = p_provider
  returning * into b;
  if b.expires_at is not null and now() >= b.expires_at then
    return jsonb_build_object('ok', false, 'reason', 'expired', 'spent_usd', b.spent_usd);
  end if;
  if b.spent_usd + b.reserved_usd + p_estimate > b.ceiling_usd then
    return jsonb_build_object('ok', false, 'reason', 'exhausted', 'spent_usd', b.spent_usd);
  end if;
  update private.provider_budgets set reserved_usd = reserved_usd + p_estimate, updated_at = now() where provider = p_provider;
  insert into private.provider_reservations (provider, estimate_usd) values (p_provider, p_estimate) returning id into v_id;
  return jsonb_build_object('ok', true, 'reservation_id', v_id, 'spent_usd', b.spent_usd);
end;
$$;

-- Settle once with the provider-reported cost (a second settle changes nothing).
create or replace function public.provider_budget_settle(p_reservation_id uuid, p_actual numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare
  r private.provider_reservations%rowtype;
begin
  select * into r from private.provider_reservations where id = p_reservation_id for update;
  if not found or r.status = 'settled' then return; end if;
  update private.provider_reservations
  set status = 'settled', actual_usd = greatest(coalesce(p_actual, r.estimate_usd), 0), settled_at = now()
  where id = r.id;
  update private.provider_budgets
  set reserved_usd = greatest(reserved_usd - r.estimate_usd, 0),
      spent_usd    = spent_usd + greatest(coalesce(p_actual, r.estimate_usd), 0),
      updated_at   = now()
  where provider = r.provider;
end;
$$;

create or replace function public.provider_usage_record(
  p_provider text, p_model text, p_capability text, p_ok boolean, p_error_kind text,
  p_latency_ms integer, p_input_tokens integer, p_output_tokens integer, p_cost_usd numeric)
returns void language sql security definer set search_path = '' as $$
  insert into private.provider_usage (provider, model, capability, ok, error_kind, latency_ms, input_tokens, output_tokens, cost_usd)
  values (left(p_provider, 40), left(coalesce(p_model, ''), 120), left(p_capability, 40), p_ok, left(p_error_kind, 40),
          p_latency_ms, p_input_tokens, p_output_tokens, p_cost_usd);
$$;

-- For Chib (SQL editor / service role): spend so far and a 24 h usage summary.
create or replace function public.provider_budget_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'budgets', (select coalesce(jsonb_agg(to_jsonb(b) - 'updated_at'), '[]'::jsonb) from private.provider_budgets b),
    'last_24h', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
       select provider, capability, count(*) as calls, count(*) filter (where not ok) as failures,
              round(avg(latency_ms)) as avg_ms, coalesce(sum(cost_usd), 0) as cost_usd
       from private.provider_usage where created_at > now() - interval '24 hours'
       group by provider, capability order by provider, capability) x));
$$;

revoke all on function public.provider_health_report(text, boolean, text, integer) from public, anon, authenticated;
revoke all on function public.provider_health_get() from public, anon, authenticated;
revoke all on function public.provider_budget_reserve(text, numeric, numeric, timestamptz) from public, anon, authenticated;
revoke all on function public.provider_budget_settle(uuid, numeric) from public, anon, authenticated;
revoke all on function public.provider_usage_record(text, text, text, boolean, text, integer, integer, integer, numeric) from public, anon, authenticated;
revoke all on function public.provider_budget_status() from public, anon, authenticated;
revoke all on function public.provider_status() from public, anon;
grant execute on function public.provider_health_report(text, boolean, text, integer) to service_role;
grant execute on function public.provider_health_get() to service_role;
grant execute on function public.provider_budget_reserve(text, numeric, numeric, timestamptz) to service_role;
grant execute on function public.provider_budget_settle(uuid, numeric) to service_role;
grant execute on function public.provider_usage_record(text, text, text, boolean, text, integer, integer, integer, numeric) to service_role;
grant execute on function public.provider_budget_status() to service_role;
grant execute on function public.provider_status() to authenticated, service_role;

-- ════════════════════════════════ Part B: inventory ════════════════════════════════
create table public.stock_movements (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references public.businesses (id) on delete restrict,
  product_id      uuid not null references public.products (id) on delete cascade,
  delta           numeric(14, 3) not null,
  quantity_after  numeric(14, 3) not null check (quantity_after >= 0),
  reason          text not null check (reason in ('restock', 'sale', 'sale_reversed', 'adjustment', 'manual', 'new_product')),
  idempotency_key uuid unique,
  transaction_id  uuid references public.transactions (id) on delete set null,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default clock_timestamp()
);
create index stock_movements_product_idx on public.stock_movements (business_id, product_id, created_at desc);
comment on table public.stock_movements is 'Append-only log of every stock quantity change (written by triggers only).';
alter table public.stock_movements enable row level security;
create policy "stock_movements: members read" on public.stock_movements
  for select to authenticated using (private.is_business_member(business_id));
grant select on public.stock_movements to authenticated;

-- Every quantity change is logged, whoever made it. Writers inside this migration set
-- transaction-local settings to say why (mta.stock_reason, mta.stock_key, mta.stock_tx).
create or replace function private.log_stock_movement()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_before numeric := case when tg_op = 'UPDATE' then coalesce(old.quantity_in_stock, 0) else 0 end;
  v_after  numeric := coalesce(new.quantity_in_stock, 0);
  v_reason text := nullif(current_setting('mta.stock_reason', true), '');
begin
  if new.quantity_in_stock is null or (tg_op = 'UPDATE' and old.quantity_in_stock is not distinct from new.quantity_in_stock) then
    return new;
  end if;
  insert into public.stock_movements (business_id, product_id, delta, quantity_after, reason, idempotency_key, transaction_id)
  values (new.business_id, new.id, v_after - v_before, v_after,
          coalesce(v_reason, case when tg_op = 'INSERT' then 'new_product' else 'manual' end),
          nullif(current_setting('mta.stock_key', true), '')::uuid,
          nullif(current_setting('mta.stock_tx', true), '')::uuid);
  return new;
end;
$$;
create trigger products_log_stock after insert or update of quantity_in_stock on public.products
  for each row execute function private.log_stock_movement();

-- Validation shared by prepare (preview) and confirm (re-checked against the stock at that moment).
-- p: { product_name, mode: add|remove|set, quantity, unit?, selling_price_kobo?, low_stock_threshold? }
create or replace function private.validate_stock_input(p_business_id uuid, p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_name  text := btrim(coalesce(p ->> 'product_name', ''));
  v_mode  text := coalesce(p ->> 'mode', '');
  v_qty   numeric;
  v_price bigint;
  v_low   numeric;
  pr      public.products%rowtype;
  v_cur   numeric;
  v_new   numeric;
begin
  if char_length(v_name) not between 1 and 120 then perform private.invalid('Say which product.', 'invalid_product'); end if;
  if v_mode not in ('add', 'remove', 'set') then perform private.invalid('Say whether stock came in, went out or how many are left.', 'invalid_mode'); end if;
  v_qty := (p ->> 'quantity')::numeric;
  if v_qty is null or v_qty < 0 or v_qty > 1000000 or (v_mode <> 'set' and v_qty = 0) then
    perform private.invalid('Say how many.', 'invalid_quantity');
  end if;
  v_price := (p ->> 'selling_price_kobo')::bigint;
  if v_price is not null and v_price < 0 then perform private.invalid('Invalid price.', 'invalid_amount'); end if;
  v_low := (p ->> 'low_stock_threshold')::numeric;
  if v_low is not null and v_low < 0 then perform private.invalid('Invalid low-stock level.', 'invalid_quantity'); end if;

  select * into pr from public.products where business_id = p_business_id and lower(btrim(name)) = lower(v_name);
  v_cur := case when found then coalesce(pr.quantity_in_stock, 0) end;
  if v_cur is null and v_mode = 'remove' then
    perform private.invalid('That product is not in your stock list.', 'product_not_found');
  end if;
  v_new := case v_mode when 'add' then coalesce(v_cur, 0) + v_qty when 'remove' then v_cur - v_qty else v_qty end;
  if v_new < 0 then perform private.invalid('That is more than you have in stock.', 'insufficient_stock'); end if;

  return jsonb_build_object(
    'product_id', pr.id, 'product_name', coalesce(pr.name, v_name), 'unit', coalesce(pr.unit, nullif(btrim(p ->> 'unit'), '')),
    'mode', v_mode, 'quantity', v_qty, 'current_quantity', v_cur, 'new_quantity', v_new,
    'creates_product', pr.id is null,
    'selling_price_kobo', coalesce(v_price, pr.selling_price_kobo),
    'low_stock_threshold', coalesce(v_low, pr.low_stock_threshold));
end;
$$;

-- Idempotent on the operation key: a repeated confirm returns the first result.
create or replace function public.record_stock_movement(p_business_id uuid, p_idempotency_key uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid  uuid := private.require_member(p_business_id);
  v_prev jsonb;
  m      public.stock_movements%rowtype;
  v      jsonb;
  v_pid  uuid;
  v_unit text;
begin
  select * into m from public.stock_movements where idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('movement_id', m.id, 'product_id', m.product_id,
      'product_name', (select name from public.products where id = m.product_id),
      'delta', m.delta, 'quantity_after', m.quantity_after, 'replayed', true);
  end if;
  -- Lock the product (if it exists) so two confirmations cannot both read the same stock.
  perform 1 from public.products
  where business_id = p_business_id and lower(btrim(name)) = lower(btrim(p ->> 'product_name')) for update;
  v := private.validate_stock_input(p_business_id, p);   -- re-checked against the stock right now
  perform set_config('mta.stock_reason', case v ->> 'mode' when 'add' then 'restock' else 'adjustment' end, true);
  perform set_config('mta.stock_key', p_idempotency_key::text, true);
  if (v ->> 'product_id') is null then
    insert into public.products (business_id, name, unit, selling_price_kobo, quantity_in_stock, low_stock_threshold)
    values (p_business_id, v ->> 'product_name', v ->> 'unit', (v ->> 'selling_price_kobo')::bigint,
            (v ->> 'new_quantity')::numeric, (v ->> 'low_stock_threshold')::numeric)
    returning id, unit into v_pid, v_unit;
  else
    update public.products
    set quantity_in_stock   = (v ->> 'new_quantity')::numeric,
        selling_price_kobo  = coalesce((p ->> 'selling_price_kobo')::bigint, selling_price_kobo),
        low_stock_threshold = coalesce((p ->> 'low_stock_threshold')::numeric, low_stock_threshold)
    where id = (v ->> 'product_id')::uuid
    returning id, unit into v_pid, v_unit;
  end if;
  perform set_config('mta.stock_reason', '', true);
  perform set_config('mta.stock_key', '', true);
  select * into m from public.stock_movements where idempotency_key = p_idempotency_key;
  return jsonb_build_object('movement_id', m.id, 'product_id', v_pid, 'product_name', v ->> 'product_name', 'unit', v_unit,
    'delta', coalesce(m.delta, 0), 'quantity_before', v -> 'current_quantity', 'quantity_after', (v ->> 'new_quantity')::numeric,
    'created_product', (v ->> 'product_id') is null, 'replayed', false);
end;
$$;
revoke all on function public.record_stock_movement(uuid, uuid, jsonb) from public, anon;
grant execute on function public.record_stock_movement(uuid, uuid, jsonb) to authenticated;

-- A sold line reduces a STOCKED product with the same name (or linked product). Never below zero,
-- never fails the sale: an unmatched line or untracked product changes nothing.
create or replace function private.stock_on_sale()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_biz uuid;
  v_pid uuid;
begin
  if new.quantity is null or new.quantity <= 0 then return new; end if;
  select t.business_id into v_biz from public.transactions t where t.id = new.transaction_id;
  select p.id into v_pid from public.products p
  where p.business_id = v_biz and p.quantity_in_stock is not null
    and (p.id = new.product_id or (new.product_id is null and lower(btrim(p.name)) = lower(btrim(new.description))))
  limit 1 for update;
  if v_pid is null then return new; end if;
  perform set_config('mta.stock_reason', 'sale', true);
  perform set_config('mta.stock_tx', new.transaction_id::text, true);
  update public.products set quantity_in_stock = greatest(quantity_in_stock - new.quantity, 0) where id = v_pid;
  perform set_config('mta.stock_reason', '', true);
  perform set_config('mta.stock_tx', '', true);
  return new;
end;
$$;
create trigger transaction_items_stock after insert on public.transaction_items
  for each row execute function private.stock_on_sale();

-- Reversing a sale puts back exactly what that sale took out (from the movement log), once.
create or replace function private.stock_on_reversal()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  m record;
begin
  if not (old.status = 'confirmed' and new.status = 'reversed') then return new; end if;
  for m in
    select sm.product_id, -sum(sm.delta) as back
    from public.stock_movements sm
    where sm.transaction_id = new.id and sm.reason = 'sale'
      and not exists (select 1 from public.stock_movements r where r.transaction_id = new.id and r.reason = 'sale_reversed')
    group by sm.product_id
  loop
    perform set_config('mta.stock_reason', 'sale_reversed', true);
    perform set_config('mta.stock_tx', new.id::text, true);
    update public.products set quantity_in_stock = coalesce(quantity_in_stock, 0) + m.back where id = m.product_id;
    perform set_config('mta.stock_reason', '', true);
    perform set_config('mta.stock_tx', '', true);
  end loop;
  return new;
end;
$$;
create trigger transactions_stock_reversal after update of status on public.transactions
  for each row execute function private.stock_on_reversal();

-- Muyiwa may now prepare and confirm a 'stock' operation.
alter table public.assistant_pending_operations drop constraint assistant_pending_operations_kind_check;
alter table public.assistant_pending_operations add constraint assistant_pending_operations_kind_check
  check (kind in ('sale', 'repayment', 'expense', 'customer', 'stock'));

-- Recent movements for one product or the whole shop (Muyiwa's stock answers and the Stock page).
create or replace function public.get_stock_overview(p_business_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_member(p_business_id);
  return jsonb_build_object(
    'products', (select coalesce(jsonb_agg(jsonb_build_object(
        'product_id', p.id, 'name', p.name, 'unit', p.unit, 'quantity', p.quantity_in_stock,
        'low_stock_threshold', p.low_stock_threshold, 'selling_price_kobo', p.selling_price_kobo,
        'low', p.quantity_in_stock is not null and p.low_stock_threshold is not null and p.quantity_in_stock <= p.low_stock_threshold,
        'last_movement_at', (select max(m.created_at) from public.stock_movements m where m.product_id = p.id))
        order by (p.quantity_in_stock is not null and p.low_stock_threshold is not null and p.quantity_in_stock <= p.low_stock_threshold) desc, lower(p.name)), '[]'::jsonb)
      from public.products p where p.business_id = p_business_id),
    'recent', (select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) from (
        select m.created_at, p.name as product_name, m.delta, m.quantity_after, m.reason
        from public.stock_movements m join public.products p on p.id = m.product_id
        where m.business_id = p_business_id order by m.created_at desc limit 15) x));
end;
$$;
revoke all on function public.get_stock_overview(uuid) from public, anon;
grant execute on function public.get_stock_overview(uuid) to authenticated;

-- Operation functions from migration 6, re-created with the 'stock' branch added (the only change).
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
      when 'stock' then
        v_preview := private.validate_stock_input(p_business_id, p);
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
    when 'stock' then
      v_result := public.record_stock_movement(op.business_id, op.idempotency_key, p);
      v_ref := v_result ->> 'product_name';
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

-- ════════════════════════════════ Part C: redirect a running task ════════════════════════════════
-- "Actually, compare it with last week instead": the trader changes what an unfinished analysis
-- should do. Compare-and-set on instruction_version (Phase 2): the running worker is fenced out
-- (its token is cleared, so its next checkpoint/finish is refused as superseded), the task gets
-- the new kind/params/plan and is re-queued. Finished steps are KEPT only when the period is
-- unchanged and the step is still in the new plan (same data, no second database read);
-- otherwise they are dropped so no stale figure can leak into the new answer.
create or replace function public.agent_task_redirect(
  p_task_id uuid, p_expected_version integer, p_kind text, p_params jsonb, p_plan jsonb, p_request text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid  uuid := auth.uid();
  v_t    public.agent_tasks%rowtype;
  v_new  integer;
  v_keep boolean;
  v_ids  text[];
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000', hint = 'not_authenticated'; end if;
  if p_expected_version is null or p_kind is null or jsonb_typeof(coalesce(p_params, 'null'::jsonb)) <> 'object'
     or jsonb_typeof(coalesce(p_plan, 'null'::jsonb)) <> 'array' or char_length(coalesce(p_request, '')) not between 1 and 600 then
    perform private.invalid('Invalid redirect.', 'invalid_revision');
  end if;
  select * into v_t from public.agent_tasks where id = p_task_id and user_id = v_uid for update;
  if not found then perform private.invalid('Task not found.', 'task_not_found'); end if;
  if private.task_is_final(v_t.status) then
    return jsonb_build_object('applied', false, 'reason', 'already_finished', 'instruction_version', v_t.instruction_version);
  end if;
  if v_t.instruction_version <> p_expected_version then
    return jsonb_build_object('applied', false, 'reason', 'version_conflict', 'instruction_version', v_t.instruction_version);
  end if;
  v_keep := (v_t.params -> 'period') is not distinct from (p_params -> 'period');
  select coalesce(array_agg(e ->> 'id'), '{}') into v_ids from jsonb_array_elements(p_plan) e;
  v_new := v_t.instruction_version + 1;
  update public.agent_tasks
     set kind = p_kind,
         params = p_params,
         plan = p_plan,
         request = p_request,
         steps_done = case when v_keep then coalesce((select jsonb_agg(s) from jsonb_array_elements(steps_done) s where s ->> 'id' = any (v_ids)), '[]'::jsonb) else '[]'::jsonb end,
         results = case when v_keep then coalesce((select jsonb_object_agg(k, v) from jsonb_each(results) r(k, v) where k = any (v_ids)), '{}'::jsonb) else '{}'::jsonb end,
         current_step = null,
         control = case when control = 'cancel' then control else 'none' end,
         instruction_version = v_new,
         instruction_log = private.task_log_append(instruction_log, v_new, 'redirected'),
         worker_id = null, lease_until = null,
         status = case when control = 'cancel' then status else 'queued' end,
         seq = seq + 1, updated_at = clock_timestamp(),
         events = case when jsonb_array_length(events) < 39 then events || jsonb_build_array(private.task_event(seq + 1, 'queued', 'redirected', null)) else events end
   where id = p_task_id returning * into v_t;
  if v_t.control = 'cancel' then
    -- A pending cancel always wins (Phase 2 rule): the redirect does not revive a task being cancelled.
    return jsonb_build_object('applied', false, 'reason', 'cancel_pending', 'instruction_version', v_t.instruction_version);
  end if;
  return jsonb_build_object('applied', true, 'instruction_version', v_new, 'kept_steps', v_keep, 'task', to_jsonb(v_t) - 'results' - 'worker_id');
end;
$$;
revoke all on function public.agent_task_redirect(uuid, integer, text, jsonb, jsonb, text) from public, anon;
grant execute on function public.agent_task_redirect(uuid, integer, text, jsonb, jsonb, text) to authenticated;
