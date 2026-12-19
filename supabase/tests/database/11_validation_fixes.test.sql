-- ═════════════════════════════════════════════════════════════════════════
-- Regression tests for defects found during Prototype 1.2 integration validation.
--   • analytics_transactions(p_kind => NULL) used to return zero rows silently.
-- Dataset: one sale of ₦1,000 (paid in full) and one expense of ₦200, both today.
-- ═════════════════════════════════════════════════════════════════════════
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

\set user_a aaaaaaaa-0000-4000-8000-00000000000a
create schema tests;
create function tests.login_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
end $$;

insert into auth.users (id, email) values (:'user_a', 'a@example.test');
select tests.login_as(:'user_a');
select public.create_business('Ade', 'Null Kind Shop', null) as biz \gset
select (public.record_sale(:'biz', gen_random_uuid(), '[{"description":"Goods","quantity":1,"unit_price_kobo":100000}]', 100000, null, null, null, null, current_date)) is not null as ok \gset
select (public.record_expense(:'biz', gen_random_uuid(), 'transport', 20000, null, null, current_date)) is not null as ok2 \gset

select is((public.analytics_transactions(:'biz', current_date - 1, current_date + 1, 'all'))->>'total', '2', 'kind = all lists the sale and the expense');
select is((public.analytics_transactions(:'biz', current_date - 1, current_date + 1, null))->>'total', '2', 'kind = NULL behaves as all (used to return zero rows)');
select is((public.analytics_transactions(:'biz', current_date - 1, current_date + 1, 'sale'))->>'total', '1', 'kind = sale lists only the sale');
select throws_ok($$select public.analytics_transactions('00000000-0000-0000-0000-000000000000'::uuid, current_date, current_date, null)$$, null, null, 'a stranger business is still refused when kind is NULL');
select throws_ok(format('select public.analytics_transactions(%L, current_date, current_date, %L)', :'biz', 'bogus'), null, null, 'an unknown kind is still rejected');

select * from finish();
rollback;
