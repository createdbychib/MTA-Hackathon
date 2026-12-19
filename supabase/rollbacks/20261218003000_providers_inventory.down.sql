-- Rollback of migration 16 (20261218003000_providers_inventory.sql). Local only.
-- Deploy the previous Edge Function build FIRST (the 1.3/1.4 build calls get_stock_overview and the provider_* functions).
-- Irreversible: stock_movements history, provider usage/spend history. Product quantities themselves are kept.
-- Pending 'stock' operations are cancelled (operations are immutable, so old 'stock' rows stay as history; the
-- restored constraint is NOT VALID: it blocks new 'stock' rows without rejecting the old ones).
update public.assistant_pending_operations set status = 'cancelled', resolved_at = now() where kind = 'stock' and status = 'pending';
alter table public.assistant_pending_operations drop constraint assistant_pending_operations_kind_check;
alter table public.assistant_pending_operations add constraint assistant_pending_operations_kind_check
  check (kind in ('sale', 'repayment', 'expense', 'customer')) not valid;
drop trigger if exists transactions_stock_reversal on public.transactions;
drop trigger if exists transaction_items_stock on public.transaction_items;
drop function if exists private.stock_on_reversal();
drop trigger if exists products_log_stock on public.products;
drop function if exists private.stock_on_sale();
drop function if exists private.log_stock_movement();
drop function if exists public.get_stock_overview(uuid);
drop function if exists public.record_stock_movement(uuid, uuid, jsonb);
drop function if exists private.validate_stock_input(uuid, jsonb);
drop table if exists public.stock_movements;
drop function if exists public.agent_task_redirect(uuid, integer, text, jsonb, jsonb, text);
drop function if exists public.provider_status();
drop function if exists public.provider_budget_status();
drop function if exists public.provider_usage_record(text, text, text, boolean, text, integer, integer, integer, numeric);
drop function if exists public.provider_budget_settle(uuid, numeric);
drop function if exists public.provider_budget_reserve(text, numeric, numeric, timestamptz);
drop function if exists public.provider_health_get();
drop function if exists public.provider_health_report(text, boolean, text, integer);
drop table if exists private.provider_usage;
drop table if exists private.provider_reservations;
drop table if exists private.provider_budgets;
drop table if exists private.provider_health;
-- Operation functions exactly as in migration 6.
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

