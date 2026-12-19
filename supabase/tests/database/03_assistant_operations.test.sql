-- ═════════════════════════════════════════════════════════════════════════
-- Muyiwa pending-operation tests (pgTAP): prepare → confirm/cancel, single
-- use, expiry, tamper resistance, re-validation, cross-user isolation.
-- ═════════════════════════════════════════════════════════════════════════
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

\set user_a aaaaaaaa-0000-4000-8000-00000000000a
\set user_b bbbbbbbb-0000-4000-8000-00000000000b

create schema tests;
create function tests.login_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
end $$;
create function tests.login_anon() returns void language plpgsql as $$
begin
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
end $$;
create function tests.logout() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'none', true);
end $$;
create function tests.err_hint(p_sql text) returns text language plpgsql as $$
declare h text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return coalesce(nullif(h, ''), 'sqlstate:' || sqlstate);
end $$;
grant usage on schema tests to anon, authenticated;
grant execute on all functions in schema tests to anon, authenticated;

insert into auth.users (id, email) values (:'user_a', 'a@example.test'), (:'user_b', 'b@example.test');

select tests.login_as(:'user_a');
select public.create_business('Ade', 'Ade Provisions', null) as biz_a \gset
insert into public.customers (business_id, name) values (:'biz_a', 'Mama Nkechi');
select id as cust_nkechi from public.customers where name = 'Mama Nkechi' \gset
insert into public.assistant_conversations (business_id, user_id) values (:'biz_a', :'user_a');
select id as conv_a from public.assistant_conversations \gset

select tests.login_as(:'user_b');
select public.create_business('Bola', 'Bola Fabrics', null) as biz_b \gset
insert into public.assistant_conversations (business_id, user_id) values (:'biz_b', :'user_b');
select id as conv_b from public.assistant_conversations \gset

-- ═══ Prepare: database-calculated preview, nothing written ══════════════
select tests.login_as(:'user_a');
select public.assistant_prepare_operation(:'biz_a', :'conv_a', 'sale', format(
  '{"items":[{"description":"Rice (2 bags)","quantity":1,"unit_price_kobo":8500000}],"amount_paid_kobo":5000000,"customer_id":"%s"}',
  :'cust_nkechi')::jsonb, 'pcm') as op1 \gset
select is(:'op1'::jsonb ->> 'status', 'pending', 'prepare returns a pending operation');
select is((:'op1'::jsonb -> 'preview' ->> 'total_amount_kobo')::bigint, 8500000::bigint, 'preview total ₦85,000 computed by the database');
select is((:'op1'::jsonb -> 'preview' ->> 'outstanding_kobo')::bigint, 3500000::bigint, 'preview outstanding ₦35,000 computed by the database');
select is(:'op1'::jsonb -> 'preview' ->> 'customer_name', 'Mama Nkechi', 'preview resolves the customer name');
select is((select count(*)::int from public.transactions), 0, 'preparing writes nothing to the ledger');
select ok((:'op1'::jsonb ->> 'expires_at')::timestamptz between now() + interval '14 minutes' and now() + interval '16 minutes',
  'pending operation expires in 15 minutes');
select :'op1'::jsonb ->> 'operation_id' as op1_id \gset

-- Invalid input is rejected at preparation, with the same rules as record_*
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, null, 'sale',
  '{"items":[{"description":"x","quantity":1,"unit_price_kobo":1000}],"amount_paid_kobo":2000}')$$, :'biz_a')),
  'overpayment', 'prepare rejects paid > total');
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, null, 'sale',
  '{"items":[{"description":"x","quantity":1,"unit_price_kobo":1000}],"amount_paid_kobo":0}')$$, :'biz_a')),
  'customer_required', 'prepare rejects credit without a customer');
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, null, 'sale',
  '{"items":[{"description":"x","quantity":1,"unit_price_kobo":1000}],"amount_paid_kobo":1000,"customer_id":"not-a-uuid"}')$$, :'biz_a')),
  'invalid_params', 'prepare rejects malformed ids');
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, null, 'delete_everything', '{}')$$, :'biz_a')),
  'invalid_kind', 'prepare rejects unknown operation kinds');
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, null, 'customer', '{"name":"mama nkechi"}')$$, :'biz_a')),
  'customer_exists', 'prepare refuses to create a duplicate customer (case-insensitive)');
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, %L, 'expense',
  '{"category":"transport","amount_kobo":500000}')$$, :'biz_a', :'conv_b')),
  'conversation_not_found', 'A cannot attach an operation to B''s conversation');
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, null, 'expense',
  '{"category":"transport","amount_kobo":500000}')$$, :'biz_b')),
  'forbidden', 'A cannot prepare an operation in B''s business');

-- ═══ Isolation ══════════════════════════════════════════════════════════
select tests.login_as(:'user_b');
select is((select count(*)::int from public.assistant_pending_operations), 0, 'B cannot see A''s pending operations');
select is(tests.err_hint(format($$select public.assistant_confirm_operation(%L)$$, :'op1_id')),
  'operation_not_found', 'B cannot confirm A''s pending operation');
select is(tests.err_hint(format($$select public.assistant_cancel_operation(%L)$$, :'op1_id')),
  'operation_not_found', 'B cannot cancel A''s pending operation');

-- ═══ Tampering ══════════════════════════════════════════════════════════
select tests.login_as(:'user_a');
select is((select count(*)::int from public.assistant_pending_operations), 1, 'A sees their own pending operation');
select throws_ok(format($$update public.assistant_pending_operations set params = '{"amount_paid_kobo":8500000}' where id = %L$$, :'op1_id'),
  '42501', null, 'A cannot edit a pending operation''s details');
select throws_ok(format($$insert into public.assistant_pending_operations (business_id, user_id, kind, params, preview, expires_at)
  values (%L, %L, 'expense', '{}', '{}', now() + interval '1 hour')$$, :'biz_a', :'user_a'),
  '42501', null, 'A cannot insert pending operations directly');
select tests.logout();
select throws_ok(format($$update public.assistant_pending_operations set params = '{"amount_paid_kobo":1}' where id = %L$$, :'op1_id'),
  '55000', null, 'DB: even privileged roles cannot change a pending operation''s details');

-- ═══ Confirm: executes record_sale once; repeated confirm is a no-op ════
select tests.login_as(:'user_a');
select public.assistant_confirm_operation(:'op1_id') as c1 \gset
select is(:'c1'::jsonb ->> 'status', 'confirmed', 'confirm succeeds');
select is(:'c1'::jsonb -> 'result' ->> 'reference_number', 'S-000001', 'confirm returns the real sale reference');
select is((:'c1'::jsonb -> 'result' ->> 'outstanding_kobo')::bigint, 3500000::bigint, 'confirmed sale has ₦35,000 outstanding');
select is((:'c1'::jsonb -> 'result' ->> 'total_amount_kobo')::bigint, (:'op1'::jsonb -> 'preview' ->> 'total_amount_kobo')::bigint,
  'confirmed total equals the previewed total');
select is((select count(*)::int from public.transactions), 1, 'exactly one sale written');
select public.assistant_confirm_operation(:'op1_id') as c2 \gset
select is(:'c2'::jsonb ->> 'replayed', 'true', 'second confirm is reported as already done');
select is((select count(*)::int from public.transactions), 1, 'second confirm does not write a second sale');
select is((public.get_customer_balance(:'biz_a', :'cust_nkechi') ->> 'outstanding_kobo')::bigint, 3500000::bigint,
  'Mama Nkechi owes ₦35,000 (from the database)');
select tests.logout();
select throws_ok(format($$update public.assistant_pending_operations set status = 'pending', resolved_at = null, result = null where id = %L$$, :'op1_id'),
  '55000', null, 'DB: a confirmed operation cannot be reset to pending');

-- ═══ Repayment: re-validated at confirm time ════════════════════════════
select tests.login_as(:'user_a');
select :'c1'::jsonb -> 'result' ->> 'transaction_id' as sale1 \gset
select public.assistant_prepare_operation(:'biz_a', :'conv_a', 'repayment',
  format('{"transaction_id":"%s","amount_kobo":2000000,"payment_method":"cash"}', :'sale1')::jsonb) as op2 \gset
select is((:'op2'::jsonb -> 'preview' ->> 'outstanding_after_kobo')::bigint, 1500000::bigint, 'repayment preview: ₦35,000 − ₦20,000 = ₦15,000');
select is(:'op2'::jsonb -> 'preview' ->> 'customer_name', 'Mama Nkechi', 'repayment customer taken from the sale');
-- Meanwhile another ₦20,000 is recorded from the Records screen
select public.record_repayment(:'biz_a', gen_random_uuid(), :'sale1', 2000000) \g /dev/null
select is(tests.err_hint(format($$select public.assistant_confirm_operation(%L)$$, :'op2'::jsonb ->> 'operation_id')),
  'overpayment', 'confirm re-validates: the stale repayment is rejected (only ₦15,000 left)');
select is((select status from public.assistant_pending_operations where id = (:'op2'::jsonb ->> 'operation_id')::uuid), 'pending',
  'failed confirmation leaves the operation pending (nothing recorded)');
select is((select count(*)::int from public.repayments), 1, 'only the Records-screen repayment exists');

-- Superseding: a newer card in the same conversation cancels the older one
select public.assistant_prepare_operation(:'biz_a', :'conv_a', 'repayment',
  format('{"transaction_id":"%s","amount_kobo":1500000}', :'sale1')::jsonb) as op3 \gset
select is((select status from public.assistant_pending_operations where id = (:'op2'::jsonb ->> 'operation_id')::uuid), 'cancelled',
  'older pending card in the conversation is cancelled when a new one is prepared');
select public.assistant_confirm_operation((:'op3'::jsonb ->> 'operation_id')::uuid) as c3 \gset
select is((:'c3'::jsonb -> 'result' ->> 'sale_outstanding_kobo')::bigint, 0::bigint, 'full repayment through Muyiwa clears the sale');

-- ═══ Cancel ═════════════════════════════════════════════════════════════
select public.assistant_prepare_operation(:'biz_a', null, 'expense',
  '{"category":"transport","amount_kobo":500000,"description":"Okada"}') as op4 \gset
select is((public.assistant_cancel_operation((:'op4'::jsonb ->> 'operation_id')::uuid)) ->> 'status', 'cancelled', 'cancel works');
select is((public.assistant_confirm_operation((:'op4'::jsonb ->> 'operation_id')::uuid)) ->> 'status', 'cancelled',
  'a cancelled operation cannot be confirmed');
select is((select count(*)::int from public.expenses), 0, 'cancelled expense was never recorded');

-- ═══ Expiry ═════════════════════════════════════════════════════════════
select tests.logout();
insert into public.assistant_pending_operations (business_id, user_id, kind, params, preview, expires_at)
values (:'biz_a', :'user_a', 'expense', '{"category":"rent","amount_kobo":100000,"description":null,"payment_method":null,"expense_date":null}',
        '{"category":"rent","amount_kobo":100000}', now() - interval '1 minute')
returning id as op_expired \gset
select tests.login_as(:'user_a');
select is((public.assistant_confirm_operation(:'op_expired')) ->> 'status', 'expired', 'an expired operation is refused');
select is((select status from public.assistant_pending_operations where id = :'op_expired'), 'expired', 'expiry is recorded');
select is((select count(*)::int from public.expenses), 0, 'expired expense was never recorded');

-- ═══ Customer creation & sale to a new customer ═════════════════════════
select public.assistant_prepare_operation(:'biz_a', null, 'customer', '{"name":"Baba Sola","phone_number":"08031234567"}') as op5 \gset
select is((select count(*)::int from public.customers where name = 'Baba Sola'), 0, 'customer not created before confirmation');
select is((public.assistant_confirm_operation((:'op5'::jsonb ->> 'operation_id')::uuid)) ->> 'status', 'confirmed', 'customer confirmed');
select is((select count(*)::int from public.customers where name = 'Baba Sola'), 1, 'customer created after confirmation');
select public.assistant_prepare_operation(:'biz_a', null, 'sale',
  '{"items":[{"description":"Beans","quantity":2,"unit_price_kobo":150000}],"amount_paid_kobo":100000,"new_customer_name":"Iya Ade"}') as op6 \gset
select is((:'op6'::jsonb -> 'preview' ->> 'outstanding_kobo')::bigint, 200000::bigint, 'new-customer sale preview: 2 × ₦1,500 − ₦1,000 = ₦2,000');
select is((public.assistant_confirm_operation((:'op6'::jsonb ->> 'operation_id')::uuid)) -> 'result' ->> 'customer_name', 'Iya Ade',
  'confirming creates the customer and the sale together');

-- ═══ Unauthenticated ════════════════════════════════════════════════════
select tests.login_anon();
select throws_ok(format($$select public.assistant_confirm_operation(%L)$$, :'op1_id'), '42501', null, 'anon cannot confirm');
select throws_ok(format($$select public.assistant_prepare_operation(%L, null, 'expense', '{}')$$, :'biz_a'), '42501', null, 'anon cannot prepare');
select throws_ok('select * from public.assistant_pending_operations', '42501', null, 'anon cannot read pending operations');
select tests.logout();

select ok((select count(*) from public.agent_activity where action like 'muyiwa_%') >= 8, 'Muyiwa prepare/confirm/cancel steps are audited');
select is((select count(*)::int from pg_tables where schemaname = 'public' and tablename = 'assistant_pending_operations' and rowsecurity), 1,
  'RLS enabled on assistant_pending_operations');

select * from finish();
rollback;
