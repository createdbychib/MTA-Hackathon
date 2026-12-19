-- ═════════════════════════════════════════════════════════════════════════
-- MTA ledger tests (pgTAP): sales, repayments, expenses, customers, summary,
-- reversals, immutability and cross-business security. Expected money values
-- are calculated by hand (see comments), not by the code under test.
-- Rolled back at the end.
-- ═════════════════════════════════════════════════════════════════════════
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

\set user_a aaaaaaaa-0000-4000-8000-00000000000a
\set user_b bbbbbbbb-0000-4000-8000-00000000000b

-- ── Helpers ──────────────────────────────────────────────────────────────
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
-- Returns the error HINT raised by p_sql (our machine-readable reason), or 'ok'.
create function tests.err_hint(p_sql text) returns text language plpgsql as $$
declare h text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return coalesce(nullif(h, ''), 'sqlstate:' || sqlstate);
end $$;
create function tests.k(p_json jsonb, p_key text) returns bigint language sql immutable as $$
  select (p_json ->> p_key)::bigint
$$;
grant usage on schema tests to anon, authenticated;
grant execute on all functions in schema tests to anon, authenticated;

-- ── Two traders, two businesses ─────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:'user_a', 'ade@example.test', '{"full_name":"Ade"}'),
  (:'user_b', 'bola@example.test', '{"full_name":"Bola"}');

select tests.login_as(:'user_a');
select public.create_business('Ade', 'Ade Provisions', null) as biz_a \gset
insert into public.customers (business_id, name, phone_number) values (:'biz_a', 'Mama Bisi', '+2348012345678');
insert into public.customers (business_id, name) values (:'biz_a', 'Tunde');
insert into public.products (business_id, name, unit, selling_price_kobo) values (:'biz_a', 'Rice (50kg)', 'bag', 8500000);
select id as cust_bisi from public.customers where name = 'Mama Bisi' \gset
select id as cust_tunde from public.customers where name = 'Tunde' \gset
select id as prod_rice from public.products where name = 'Rice (50kg)' \gset

select tests.login_as(:'user_b');
select public.create_business('Bola', 'Bola Fabrics', null) as biz_b \gset
insert into public.customers (business_id, name) values (:'biz_b', 'Kemi');
insert into public.products (business_id, name) values (:'biz_b', 'Ankara');
select id as cust_kemi from public.customers where name = 'Kemi' \gset
select id as prod_ankara from public.products where name = 'Ankara' \gset

select private.lagos_date() as today \gset
select tests.logout();

-- ═══ Customers ══════════════════════════════════════════════════════════
select tests.login_as(:'user_a');
select results_eq($$select name from public.customers where name ilike '%bis%'$$, $$values ('Mama Bisi'::text)$$,
  'customer search (ilike) finds Mama Bisi');
select is((select count(*)::int from public.customers), 2, 'A sees exactly their 2 customers');

-- ═══ Sales ══════════════════════════════════════════════════════════════
-- S1 cash sale, walk-in: 2 × ₦1,500 + 1 × ₦500 = ₦3,500 (350,000 kobo), fully paid.
select public.record_sale(
  p_business_id => :'biz_a', p_idempotency_key => '11111111-0000-4000-8000-000000000001',
  p_items => '[{"description":"Indomie carton","quantity":2,"unit_price_kobo":150000},
               {"description":"Sachet water","quantity":1,"unit_price_kobo":50000}]',
  p_amount_paid_kobo => 350000) as s1 \gset
select is(tests.k(:'s1', 'total_amount_kobo'), 350000::bigint, 'S1 cash: total = 2×150,000 + 50,000 = 350,000 kobo');
select is(tests.k(:'s1', 'outstanding_kobo'), 0::bigint, 'S1 cash: nothing outstanding');
select is(:'s1'::jsonb ->> 'payment_status', 'paid', 'S1 cash: payment status = paid');
select is(:'s1'::jsonb ->> 'reference_number', 'S-000001', 'S1: first sale gets reference S-000001');
select is(jsonb_array_length(:'s1'::jsonb -> 'items'), 2, 'S1: two line items stored');
select is((select sum(line_total_kobo)::bigint from public.transaction_items where transaction_id = (:'s1'::jsonb ->> 'transaction_id')::uuid),
  350000::bigint, 'S1: stored line totals add up to the sale total');
select is(:'s1'::jsonb ->> 'customer_id', null, 'S1: walk-in sale has no customer');

-- S2 credit sale to Tunde: ₦10,000, nothing paid.
select public.record_sale(:'biz_a', '11111111-0000-4000-8000-000000000002',
  '[{"description":"Groundnut oil","quantity":1,"unit_price_kobo":1000000}]', 0, :'cust_tunde') as s2 \gset
select is(tests.k(:'s2', 'outstanding_kobo'), 1000000::bigint, 'S2 credit: outstanding = full ₦10,000');
select is(:'s2'::jsonb ->> 'payment_status', 'unpaid', 'S2 credit: payment status = unpaid');

-- S3 the spec example: ₦85,000 sale, ₦50,000 paid ⇒ ₦35,000 outstanding.
select public.record_sale(:'biz_a', '11111111-0000-4000-8000-000000000003',
  format('[{"description":"Rice (50kg)","quantity":1,"unit_price_kobo":8500000,"product_id":"%s"}]', :'prod_rice')::jsonb,
  5000000, :'cust_bisi') as s3 \gset
select is(tests.k(:'s3', 'total_amount_kobo'), 8500000::bigint, 'S3 partial: total ₦85,000');
select is(tests.k(:'s3', 'amount_paid_kobo'), 5000000::bigint, 'S3 partial: paid ₦50,000');
select is(tests.k(:'s3', 'outstanding_kobo'), 3500000::bigint, 'S3 partial: outstanding ₦35,000');
select is(:'s3'::jsonb ->> 'payment_status', 'partial', 'S3 partial: payment status = partial');

-- S4 rounding: 2.5 × 333 = 832.5 → 833; 0.333 × 100 = 33.3 → 33; total 866.
-- The client-supplied line_total_kobo (1) must be ignored.
select public.record_sale(:'biz_a', '11111111-0000-4000-8000-000000000004',
  '[{"description":"Pepper (kg)","quantity":2.5,"unit_price_kobo":333,"line_total_kobo":1},
    {"description":"Salt (kg)","quantity":0.333,"unit_price_kobo":100}]', 866) as s4 \gset
select is(tests.k(:'s4', 'total_amount_kobo'), 866::bigint, 'S4: server computes total 866 (833 + 33), ignoring client line totals');
select is(tests.k(:'s4' ::jsonb -> 'items' -> 0, 'line_total_kobo'), 833::bigint, 'S4: 2.5 × 333 rounds half-up to 833');
select is(tests.k(:'s4' ::jsonb -> 'items' -> 1, 'line_total_kobo'), 33::bigint, 'S4: 0.333 × 100 rounds to 33');

-- S5 new customer created inside the sale: ₦2,000, ₦500 paid.
select public.record_sale(:'biz_a', '11111111-0000-4000-8000-000000000005',
  '[{"description":"Soap","quantity":4,"unit_price_kobo":50000}]', 50000,
  p_new_customer_name => 'Iya Ade', p_new_customer_phone => '08031234567') as s5 \gset
select is(tests.k(:'s5', 'outstanding_kobo'), 150000::bigint, 'S5: new customer owes ₦1,500');
select is(:'s5'::jsonb ->> 'customer_name', 'Iya Ade', 'S5: customer created atomically with the sale');
select :'s5'::jsonb ->> 'customer_id' as cust_iya \gset

-- Backdated sale (yesterday), fully paid — must not count as "today".
select public.record_sale(:'biz_a', '11111111-0000-4000-8000-000000000006',
  '[{"description":"Beans","quantity":1,"unit_price_kobo":70000}]', 70000,
  p_transaction_date => (:'today'::date - 1)) as s6 \gset
select is(:'s6'::jsonb ->> 'transaction_date', (:'today'::date - 1)::text, 'backdated sale keeps its business date');

-- Invalid sales
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":1,"unit_price_kobo":-100}]', 0)$$, :'biz_a')), 'invalid_amount',
  'rejects a negative unit price');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":-2,"unit_price_kobo":100}]', 0)$$, :'biz_a')), 'invalid_quantity',
  'rejects a negative quantity');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":"2","unit_price_kobo":100}]', 200)$$, :'biz_a')), 'invalid_quantity',
  'rejects a quantity sent as text');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":1,"unit_price_kobo":100.5}]', 0)$$, :'biz_a')), 'invalid_amount',
  'rejects fractional kobo prices');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":1,"unit_price_kobo":0}]', 0)$$, :'biz_a')), 'invalid_total',
  'rejects a ₦0 sale');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[]', 0)$$, :'biz_a')), 'invalid_items', 'rejects a sale with no items');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":1,"unit_price_kobo":1000}]', -1, %L)$$, :'biz_a', :'cust_tunde')), 'invalid_amount',
  'rejects a negative amount paid');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":1,"unit_price_kobo":1000}]', 1001, %L)$$, :'biz_a', :'cust_tunde')), 'overpayment',
  'rejects amount paid greater than the sale total');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":1,"unit_price_kobo":1000}]', 500)$$, :'biz_a')), 'customer_required',
  'rejects an unpaid balance with no customer');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":1,"unit_price_kobo":1000}]', 1000, p_transaction_date => %L::date + 1)$$,
  :'biz_a', :'today')), 'invalid_date', 'rejects a sale dated in the future');
select is(tests.err_hint(format($$select public.record_sale(%L, null,
  '[{"description":"x","quantity":1,"unit_price_kobo":1000}]', 1000)$$, :'biz_a')), 'idempotency_key_required',
  'rejects a sale without an idempotency key');

-- Atomicity: new customer + invalid item ⇒ nothing is created.
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"ok","quantity":1,"unit_price_kobo":1000},{"description":"","quantity":1,"unit_price_kobo":1}]',
  0, p_new_customer_name => 'Ghost Customer')$$, :'biz_a')), 'invalid_items', 'invalid second item rejects the whole sale');
select is((select count(*)::int from public.customers where name = 'Ghost Customer'), 0,
  'atomic: the new customer was not created when the sale failed');

-- Idempotency
select public.record_sale(:'biz_a', '11111111-0000-4000-8000-000000000003',
  format('[{"description":"Rice (50kg)","quantity":1,"unit_price_kobo":8500000,"product_id":"%s"}]', :'prod_rice')::jsonb,
  5000000, :'cust_bisi') as s3_again \gset
select is(:'s3_again'::jsonb ->> 'transaction_id', :'s3'::jsonb ->> 'transaction_id', 'duplicate submit returns the same sale');
select is(:'s3_again'::jsonb ->> 'replayed', 'true', 'duplicate submit is flagged as replayed');
select is((select count(*)::int from public.transactions where idempotency_key = '11111111-0000-4000-8000-000000000003'), 1,
  'duplicate submit did not create a second sale');
select is(tests.err_hint(format($$select public.record_sale(%L, '11111111-0000-4000-8000-000000000003',
  '[{"description":"x","quantity":1,"unit_price_kobo":999}]', 999)$$, :'biz_a')), 'idempotency_conflict',
  'reusing a request key for a different sale is rejected');
select is((select count(*)::int from public.transactions), 6, 'A has exactly 6 sales');

-- ═══ Repayments (spec example continues on S3: ₦35,000 outstanding) ═══
select :'s3'::jsonb ->> 'transaction_id' as sale3 \gset
select :'s2'::jsonb ->> 'transaction_id' as sale2 \gset
select :'s1'::jsonb ->> 'transaction_id' as sale1 \gset

select public.record_repayment(:'biz_a', '22222222-0000-4000-8000-000000000001', :'sale3', 1500000, 'cash') as r1 \gset
select is(tests.k(:'r1', 'sale_outstanding_kobo'), 2000000::bigint, 'partial repayment ₦15,000: ₦85,000 − ₦50,000 − ₦15,000 = ₦20,000 left');
select is(tests.k(:'r1', 'customer_outstanding_kobo'), 2000000::bigint, 'Mama Bisi now owes ₦20,000 in total');
select is(:'r1'::jsonb ->> 'transaction_reference', 'S-000003', 'repayment linked to original sale S-000003');
select is(:'r1'::jsonb ->> 'customer_id', :'cust_bisi', 'repayment customer is taken from the sale');

select is(tests.err_hint(format($$select public.record_repayment(%L, gen_random_uuid(), %L, 2500000)$$, :'biz_a', :'sale3')),
  'overpayment', 'rejects ₦25,000 when only ₦20,000 is owed');
select is(tests.err_hint(format($$select public.record_repayment(%L, gen_random_uuid(), %L, 0)$$, :'biz_a', :'sale3')),
  'invalid_amount', 'rejects a ₦0 repayment');
select is(tests.err_hint(format($$select public.record_repayment(%L, gen_random_uuid(), %L, -500)$$, :'biz_a', :'sale3')),
  'invalid_amount', 'rejects a negative repayment');
select is(tests.err_hint(format($$select public.record_repayment(%L, gen_random_uuid(), %L, 1000, p_customer_id => %L)$$,
  :'biz_a', :'sale3', :'cust_tunde')), 'customer_mismatch', 'rejects a repayment against another customer''s sale');
select is(tests.err_hint(format($$select public.record_repayment(%L, gen_random_uuid(), %L, 1000)$$, :'biz_a', :'sale1')),
  'no_balance', 'rejects a repayment on a fully paid walk-in sale');

select public.record_repayment(:'biz_a', '22222222-0000-4000-8000-000000000002', :'sale3', 2000000, 'transfer') as r2 \gset
select is(tests.k(:'r2', 'sale_outstanding_kobo'), 0::bigint, 'full repayment ₦20,000: balance is now ₦0');
select is(:'s3'::jsonb ->> 'transaction_id', :'r2'::jsonb ->> 'transaction_id', 'both repayments are on the same sale');
select is((public.get_customer_balance(:'biz_a', :'cust_bisi') ->> 'outstanding_kobo')::bigint, 0::bigint,
  'Mama Bisi''s balance is ₦0 after full repayment');
select is(tests.err_hint(format($$select public.record_repayment(%L, gen_random_uuid(), %L, 1)$$, :'biz_a', :'sale3')),
  'no_balance', 'rejects any further repayment on a settled sale');

-- Duplicate repayment
select public.record_repayment(:'biz_a', '22222222-0000-4000-8000-000000000001', :'sale3', 1500000, 'cash') as r1_again \gset
select is(:'r1_again'::jsonb ->> 'repayment_id', :'r1'::jsonb ->> 'repayment_id', 'duplicate repayment returns the original');
select is(:'r1_again'::jsonb ->> 'replayed', 'true', 'duplicate repayment is flagged as replayed');
select is((select sum(amount_kobo)::bigint from public.repayments where transaction_id = :'sale3'), 3500000::bigint,
  'duplicate repayment did not add money (total repaid still ₦35,000)');

-- Tunde: partial repayment of ₦4,000 on S2 (₦10,000) ⇒ ₦6,000 left
select public.record_repayment(:'biz_a', '22222222-0000-4000-8000-000000000003', :'sale2', 400000) as r3 \gset
select is(tests.k(:'r3', 'sale_outstanding_kobo'), 600000::bigint, 'Tunde: ₦10,000 − ₦4,000 = ₦6,000 left');

-- ═══ Expenses ═══════════════════════════════════════════════════════════
select public.record_expense(:'biz_a', '33333333-0000-4000-8000-000000000001', 'transport', 300000, 'Okada to market', 'cash') as e1 \gset
select is(:'e1'::jsonb ->> 'reference_number', 'E-000001', 'expense recorded with reference E-000001');
select public.record_expense(:'biz_a', '33333333-0000-4000-8000-000000000002', 'rent', 2000000,
  p_expense_date => (:'today'::date - 10)) as e2 \gset
select is(tests.err_hint(format($$select public.record_expense(%L, gen_random_uuid(), 'transport', -100)$$, :'biz_a')),
  'invalid_amount', 'rejects a negative expense');
select is(tests.err_hint(format($$select public.record_expense(%L, gen_random_uuid(), 'transport', 0)$$, :'biz_a')),
  'invalid_amount', 'rejects a ₦0 expense');
select is(tests.err_hint(format($$select public.record_expense(%L, gen_random_uuid(), 'gambling', 100)$$, :'biz_a')),
  'invalid_category', 'rejects an unknown category');
select is(tests.err_hint(format($$select public.record_expense(%L, gen_random_uuid(), 'other', 100)$$, :'biz_a')),
  'description_required', '"Other" expenses need a description');
select public.record_expense(:'biz_a', '33333333-0000-4000-8000-000000000001', 'transport', 300000) as e1_again \gset
select is(:'e1_again'::jsonb ->> 'expense_id', :'e1'::jsonb ->> 'expense_id', 'duplicate expense submit returns the original');
select is((select count(*)::int from public.expenses), 2, 'A has exactly 2 expenses');
select results_eq(format($$select reference_number from public.get_transaction_history(%L, 'expense')$$, :'biz_a'),
  $$values ('E-000001'::text), ('E-000002'::text)$$, 'expense history is newest first');

-- ═══ Summary — expected values calculated by hand ═══════════════════════
-- Today's sales: S1 350,000 + S2 1,000,000 + S3 8,500,000 + S4 866 + S5 200,000 = 10,050,866
-- Paid at sale:  350,000 + 0 + 5,000,000 + 866 + 50,000              = 5,400,866
-- Credit given:  10,050,866 − 5,400,866                             = 4,650,000
-- Repayments today: 1,500,000 + 2,000,000 + 400,000                  = 3,900,000
-- Cash received: 5,400,866 + 3,900,000                              = 9,300,866
-- Outstanding:   Tunde 600,000 + Iya Ade 150,000 + Bisi 0           = 750,000
-- Expenses today: 300,000 (rent was 10 days ago)
select public.get_business_financial_summary(:'biz_a') as summ \gset
select is(tests.k(:'summ'::jsonb -> 'today', 'sales_revenue_kobo'), 10050866::bigint, 'summary: today''s sales revenue');
select is(tests.k(:'summ'::jsonb -> 'today', 'sales_count'), 5::bigint, 'summary: 5 sales today (backdated sale excluded)');
select is(tests.k(:'summ'::jsonb -> 'today', 'paid_at_sale_kobo'), 5400866::bigint, 'summary: paid at point of sale');
select is(tests.k(:'summ'::jsonb -> 'today', 'credit_given_kobo'), 4650000::bigint, 'summary: credit given today');
select is(tests.k(:'summ'::jsonb -> 'today', 'repayments_received_kobo'), 3900000::bigint, 'summary: repayments today');
select is(tests.k(:'summ'::jsonb -> 'today', 'cash_received_kobo'), 9300866::bigint, 'summary: cash received today');
select is(tests.k(:'summ'::jsonb -> 'today', 'expenses_kobo'), 300000::bigint, 'summary: today''s expenses');
select is(tests.k(:'summ'::jsonb, 'outstanding_debt_kobo'), 750000::bigint, 'summary: outstanding customer debt ₦7,500');
select is(tests.k(:'summ'::jsonb, 'total_repayments_kobo'), 3900000::bigint, 'summary: all-time repayments received');
select is(tests.k(:'summ'::jsonb -> 'week', 'expenses_kobo'), 300000::bigint, 'summary: week excludes the rent from 10 days ago');
select is(:'summ'::jsonb -> 'profit' ->> 'available', 'false', 'summary: profit marked unavailable (revenue is not profit)');
select is(jsonb_array_length(:'summ'::jsonb -> 'week_days'), 7, 'summary: weekly breakdown has 7 days');

-- Africa/Lagos dates near midnight (UTC+1)
select is(private.lagos_date('2026-12-15 23:30:00+00'), '2026-12-16'::date, '23:30 UTC is already the next day in Lagos');
select is(private.lagos_date('2026-12-15 22:59:59+00'), '2026-12-15'::date, '22:59 UTC is still the same day in Lagos');

-- ═══ Customer balances & history ════════════════════════════════════════
select results_eq(format($$select name, outstanding_kobo from public.get_customer_balances(%L)$$, :'biz_a'),
  $$values ('Tunde'::text, 600000::bigint), ('Iya Ade'::text, 150000::bigint), ('Mama Bisi'::text, 0::bigint)$$,
  'customer balances are derived from sales and repayments, largest debt first');
select is((public.get_customer_balance(:'biz_a', :'cust_tunde') ->> 'open_sales_count')::int, 1, 'Tunde has one open sale');
select results_eq(format($$select kind, reference_number, outstanding_kobo from public.get_transaction_history(%L, 'all', %L)
  order by created_at$$, :'biz_a', :'cust_bisi'),
  $$values ('sale'::text, 'S-000003'::text, 0::bigint), ('repayment', 'R-000001', 2000000::bigint), ('repayment', 'R-000002', 0::bigint)$$,
  'Mama Bisi''s history: sale, then repayments with remaining balance after each');
select results_eq(format($$select reference_number from public.get_transaction_history(%L, 'sale', null, true) order by 1$$, :'biz_a'),
  $$values ('S-000002'::text), ('S-000005'::text)$$, 'open-sales filter returns only sales with a balance');

-- ═══ Reversals (history preserved) ══════════════════════════════════════
select is(tests.err_hint(format($$select public.reverse_sale(%L, %L, 'Wrong customer')$$, :'biz_a', :'sale3')),
  'has_repayments', 'a sale with repayments cannot be reversed directly');
select is(tests.err_hint(format($$select public.reverse_sale(%L, %L, '')$$, :'biz_a', :'sale2')),
  'reason_required', 'reversal requires a reason');
select public.reverse_repayment(:'biz_a', (:'r3'::jsonb ->> 'repayment_id')::uuid, 'Recorded twice by mistake') as rev_r3 \gset
select is(tests.k(:'rev_r3', 'sale_outstanding_kobo'), 1000000::bigint, 'reversing Tunde''s ₦4,000 repayment restores ₦10,000 owed');
select public.reverse_sale(:'biz_a', :'sale2', 'Customer returned the oil') as rev_s2 \gset
select is(:'rev_s2'::jsonb ->> 'status', 'reversed', 'S2 marked reversed');
select is((select total_amount_kobo from public.transactions where id = :'sale2'), 1000000::bigint,
  'reversed sale keeps its original amount (history preserved)');
select is((public.get_customer_balance(:'biz_a', :'cust_tunde') ->> 'outstanding_kobo')::bigint, 0::bigint,
  'Tunde owes ₦0 after the reversal');
select public.record_expense(:'biz_a', gen_random_uuid(), 'packaging', 10000) as e3 \gset
select public.reverse_expense(:'biz_a', (:'e3'::jsonb ->> 'expense_id')::uuid, 'Duplicate') as rev_e3 \gset
select public.get_business_financial_summary(:'biz_a') as summ2 \gset
select is(tests.k(:'summ2'::jsonb -> 'today', 'sales_revenue_kobo'), 9050866::bigint, 'summary excludes the reversed sale');
select is(tests.k(:'summ2'::jsonb -> 'today', 'expenses_kobo'), 300000::bigint, 'summary excludes the reversed expense');
select is(tests.k(:'summ2'::jsonb, 'outstanding_debt_kobo'), 150000::bigint, 'outstanding debt now only Iya Ade ₦1,500');
select is(tests.err_hint(format($$select public.record_repayment(%L, gen_random_uuid(), %L, 100)$$, :'biz_a', :'sale2')),
  'sale_reversed', 'reversed sales cannot be repaid');
select ok((select count(*) from public.agent_activity where action in ('record_sale','record_repayment','record_expense','reverse_sale')) >= 10,
  'every financial write is in the audit trail');

-- Direct table writes are impossible for clients
select throws_ok(format($$insert into public.transactions (business_id, reference_number, total_amount_kobo, amount_paid_kobo,
  transaction_date, idempotency_key, created_by) values (%L, 'S-HACK', 1, 1, current_date, gen_random_uuid(), %L)$$, :'biz_a', :'user_a'),
  '42501', null, 'A cannot insert sales directly (must use record_sale)');
select throws_ok(format($$update public.transactions set amount_paid_kobo = total_amount_kobo where id = %L$$, :'sale3'),
  '42501', null, 'A cannot edit sales directly');
select throws_ok(format($$insert into public.repayments (business_id, customer_id, transaction_id, amount_kobo, payment_date,
  idempotency_key, created_by) values (%L, %L, %L, 1, current_date, gen_random_uuid(), %L)$$, :'biz_a', :'cust_tunde', :'sale2', :'user_a'),
  '42501', null, 'A cannot insert repayments directly');
select throws_ok(format($$delete from public.expenses where business_id = %L$$, :'biz_a'),
  '42501', null, 'A cannot delete expenses');
select tests.logout();

-- Immutability holds even for privileged roles
select throws_ok(format($$update public.transactions set total_amount_kobo = 1 where id = %L$$, :'sale3'),
  '55000', null, 'DB: confirmed sale amounts cannot be edited by anyone');
select throws_ok(format($$delete from public.transactions where id = %L$$, :'sale1'), '55000', null, 'DB: sales cannot be deleted');
select throws_ok(format($$update public.transaction_items set line_total_kobo = 0 where transaction_id = %L$$, :'sale1'),
  '55000', null, 'DB: sale items cannot be edited');
select throws_ok(format($$update public.transactions set status = 'confirmed', reversed_at = null, reversed_by = null,
  reversal_reason = null where id = %L$$, :'sale2'), '55000', null, 'DB: a reversal cannot be undone');
select throws_ok(format($$insert into public.repayments (business_id, customer_id, transaction_id, amount_kobo, payment_date,
  idempotency_key, created_by) values (%L, %L, %L, 1, current_date, gen_random_uuid(), %L)$$, :'biz_a', :'cust_tunde', :'sale3', :'user_a'),
  '23503', null, 'DB: a repayment cannot be attached to a sale of a different customer');
select throws_ok(format($$insert into public.transactions (business_id, customer_id, reference_number, total_amount_kobo,
  amount_paid_kobo, transaction_date, idempotency_key, created_by) values (%L, %L, 'S-X', 100, 0, current_date, gen_random_uuid(), %L)$$,
  :'biz_b', :'cust_bisi', :'user_b'), '23503', null, 'DB: a sale cannot reference another business''s customer');

-- ═══ Cross-business security (User B vs User A) ═════════════════════════
select tests.login_as(:'user_b');
select is((select count(*)::int from public.transactions), 0, 'B cannot see any of A''s sales');
select is((select count(*)::int from public.transaction_items), 0, 'B cannot see A''s sale items');
select is((select count(*)::int from public.repayments), 0, 'B cannot see A''s repayments');
select is((select count(*)::int from public.expenses), 0, 'B cannot see A''s expenses');
select is((select count(*)::int from public.agent_activity), 0, 'B cannot see A''s audit trail');
select is_empty(format('select 1 from public.transactions where id = %L', :'sale3'), 'B cannot read A''s sale by id');
select is(tests.err_hint(format($$select public.get_customer_balance(%L, %L)$$, :'biz_a', :'cust_bisi')), 'forbidden',
  'B cannot read A''s customer balance via A''s business id');
select is(tests.err_hint(format($$select public.get_customer_balance(%L, %L)$$, :'biz_b', :'cust_bisi')), 'customer_not_found',
  'B cannot read A''s customer balance via B''s own business id');
select is(tests.err_hint(format($$select public.get_business_financial_summary(%L)$$, :'biz_a')), 'forbidden',
  'B cannot read A''s financial summary');
select is(tests.err_hint(format($$select * from public.get_transaction_history(%L)$$, :'biz_a')), 'forbidden',
  'B cannot read A''s transaction history');
select is(tests.err_hint(format($$select * from public.get_customer_balances(%L)$$, :'biz_a')), 'forbidden',
  'B cannot list A''s customer balances');
select is(tests.err_hint(format($$select public.record_repayment(%L, gen_random_uuid(), %L, 100)$$, :'biz_a', :'sale2')),
  'forbidden', 'B cannot record a repayment in A''s business');
select is(tests.err_hint(format($$select public.record_repayment(%L, gen_random_uuid(), %L, 100)$$, :'biz_b', :'sale3')),
  'sale_not_found', 'B cannot record a repayment against A''s sale via B''s own business');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":1,"unit_price_kobo":100}]', 100)$$, :'biz_a')), 'forbidden',
  'B cannot record a sale in A''s business');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":1,"unit_price_kobo":100}]', 0, %L)$$, :'biz_b', :'cust_bisi')), 'customer_not_found',
  'B cannot sell on credit to A''s customer');
select is(tests.err_hint(format($$select public.record_sale(%L, gen_random_uuid(),
  '[{"description":"x","quantity":1,"unit_price_kobo":100,"product_id":"%s"}]', 100)$$, :'biz_b', :'prod_rice')), 'product_not_found',
  'B cannot sell A''s product');
select is(tests.err_hint(format($$select public.record_expense(%L, gen_random_uuid(), 'rent', 100)$$, :'biz_a')), 'forbidden',
  'B cannot record an expense in A''s business');
select is(tests.err_hint(format($$select public.reverse_sale(%L, %L, 'sabotage')$$, :'biz_a', :'sale3')), 'forbidden',
  'B cannot reverse A''s sale');
select is(tests.err_hint(format($$select public.reverse_sale(%L, %L, 'sabotage')$$, :'biz_b', :'sale3')), 'sale_not_found',
  'B cannot reverse A''s sale via B''s own business');
-- B's own ledger works and stays separate
select public.record_sale(:'biz_b', gen_random_uuid(), '[{"description":"Ankara","quantity":2,"unit_price_kobo":600000}]',
  0, :'cust_kemi') as sb \gset
select is(:'sb'::jsonb ->> 'reference_number', 'S-000001', 'B''s reference numbers are independent of A''s');
select is((public.get_business_financial_summary(:'biz_b') ->> 'outstanding_debt_kobo')::bigint, 1200000::bigint,
  'B''s summary only counts B''s data');
select tests.logout();

-- Unauthenticated
select tests.login_anon();
select throws_ok(format($$select public.record_sale(%L, gen_random_uuid(), '[]', 0)$$, :'biz_a'), '42501', null,
  'anon cannot call record_sale');
select throws_ok(format($$select public.get_business_financial_summary(%L)$$, :'biz_a'), '42501', null,
  'anon cannot call get_business_financial_summary');
select throws_ok('select * from public.transactions', '42501', null, 'anon cannot read sales');
select throws_ok('select * from public.expenses', '42501', null, 'anon cannot read expenses');
select tests.logout();
select set_config('role', 'authenticated', true);
select is(tests.err_hint(format($$select public.record_expense(%L, gen_random_uuid(), 'rent', 100)$$, :'biz_a')),
  'not_authenticated', 'a token without a user cannot write');
select tests.logout();

-- Static checks
select is((select count(*)::int from pg_tables where schemaname = 'public'
  and tablename in ('transactions','transaction_items','repayments','expenses','agent_activity') and rowsecurity), 5,
  'RLS enabled on all 5 ledger tables');
select is_empty($$select policyname from pg_policies where schemaname = 'public'
  and tablename in ('transactions','transaction_items','repayments','expenses','agent_activity') and cmd <> 'SELECT'$$,
  'ledger tables have SELECT policies only (writes go through functions)');

select * from finish();
rollback;
