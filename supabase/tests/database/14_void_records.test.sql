-- Safe record removal (migration 18): void = reversal through prepare → confirm; nothing is deleted.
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

insert into auth.users (id, email, raw_user_meta_data) values
  (:'user_a', 'ade@example.test', '{"full_name":"Ade"}'),
  (:'user_b', 'bola@example.test', '{"full_name":"Bola"}');


select tests.login_as(:'user_a');
select public.create_business('Ade', 'Ade Provisions', null) as biz_a \gset
insert into public.customers (business_id, name) values (:'biz_a', 'Mama Nkechi');
select id as cust from public.customers where name = 'Mama Nkechi' \gset
insert into public.assistant_conversations (business_id, user_id) values (:'biz_a', :'user_a') returning id as conv_a \gset
select tests.login_as(:'user_b');
select public.create_business('Bola', 'Bola Stores', null) as biz_b \gset
select tests.login_as(:'user_a');

-- an expense and a part-paid sale, both confirmed through the normal path
select public.assistant_prepare_operation(:'biz_a', :'conv_a', 'expense', '{"category":"other","amount_kobo":120000,"description":"noodles"}'::jsonb, 'en') ->> 'operation_id' as op_e \gset
select (public.assistant_confirm_operation(:'op_e'::uuid) -> 'result' ->> 'expense_id') as exp_id \gset
select public.assistant_prepare_operation(:'biz_a', :'conv_a', 'sale', format('{"items":[{"description":"rice","quantity":1,"unit_price_kobo":500000}],"amount_paid_kobo":100000,"customer_id":"%s"}', :'cust')::jsonb, 'en') ->> 'operation_id' as op_s \gset
select (public.assistant_confirm_operation(:'op_s'::uuid) -> 'result' ->> 'transaction_id') as sale_id \gset

-- void the expense: preview shows what will be removed, nothing changes until confirm
select public.assistant_prepare_operation(:'biz_a', :'conv_a', 'void', format('{"record_kind":"expense","record_id":"%s"}', :'exp_id')::jsonb, 'en') as v1 \gset
select is(:'v1'::jsonb -> 'preview' ->> 'label', 'noodles', 'preview names the expense');
select is((:'v1'::jsonb -> 'preview' ->> 'amount_kobo')::bigint, 120000::bigint, 'preview amount comes from the database');
select is((select status from public.expenses where id = :'exp_id'::uuid), 'confirmed', 'preparing changes nothing');
select public.assistant_confirm_operation((:'v1'::jsonb ->> 'operation_id')::uuid) as vc \gset
select is(:'vc'::jsonb ->> 'status', 'confirmed', 'void confirmed');
select is((select status from public.expenses where id = :'exp_id'::uuid), 'reversed', 'expense is reversed, not deleted');
select is((select count(*)::int from public.expenses where id = :'exp_id'::uuid), 1, 'the row is kept for history');
select is(:'vc'::jsonb -> 'result' ->> 'reference_number', (select reference_number from public.expenses where id = :'exp_id'::uuid), 'result carries the real reference');
select is(public.assistant_confirm_operation((:'v1'::jsonb ->> 'operation_id')::uuid) ->> 'replayed', 'true', 'confirming twice is a no-op');
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, %L, 'void', '{"record_kind":"expense","record_id":"%s"}'::jsonb, 'en')$$, :'biz_a', :'conv_a', :'exp_id')),
  'already_reversed', 'an already removed record cannot be removed again');

-- a sale with a repayment cannot be removed until the repayment is
select public.assistant_prepare_operation(:'biz_a', :'conv_a', 'repayment', format('{"transaction_id":"%s","amount_kobo":50000,"customer_id":"%s"}', :'sale_id', :'cust')::jsonb, 'en') ->> 'operation_id' as op_r \gset
select (public.assistant_confirm_operation(:'op_r'::uuid) -> 'result' ->> 'repayment_id') as rep_id \gset
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, %L, 'void', '{"record_kind":"sale","record_id":"%s"}'::jsonb, 'en')$$, :'biz_a', :'conv_a', :'sale_id')),
  'has_repayments', 'sale with repayments is refused with a clear reason');
select public.assistant_prepare_operation(:'biz_a', :'conv_a', 'void', format('{"record_kind":"repayment","record_id":"%s"}', :'rep_id')::jsonb, 'en') ->> 'operation_id' as op_vr \gset
select public.assistant_confirm_operation(:'op_vr'::uuid);
select is((select status from public.repayments where id = :'rep_id'::uuid), 'reversed', 'repayment removed');
select public.assistant_prepare_operation(:'biz_a', :'conv_a', 'void', format('{"record_kind":"sale","record_id":"%s","reason":"entered twice"}', :'sale_id')::jsonb, 'en') ->> 'operation_id' as op_vs \gset
select public.assistant_confirm_operation(:'op_vs'::uuid);
select is((select status from public.transactions where id = :'sale_id'::uuid), 'reversed', 'sale removed once its repayment is');
select is((select reversal_reason from public.transactions where id = :'sale_id'::uuid), 'entered twice', 'the reason is kept');

-- another business cannot touch it
select tests.login_as(:'user_b');
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, null, 'void', '{"record_kind":"expense","record_id":"%s"}'::jsonb, 'en')$$, :'biz_b', :'exp_id')),
  'expense_not_found', 'a record of another business is not found');
select is(tests.err_hint(format($$select public.assistant_prepare_operation(%L, null, 'void', '{"record_kind":"expense","record_id":"%s"}'::jsonb, 'en')$$, :'biz_a', :'exp_id')) <> 'ok', true, 'and cannot be reached through another business id');
select tests.logout();
select * from finish();
rollback;
