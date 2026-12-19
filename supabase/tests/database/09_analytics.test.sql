-- ═════════════════════════════════════════════════════════════════════════
-- Analytics engine and saved reports (migration 12). Expected figures are
-- calculated by hand from the dataset below, not by the code under test.
--
--   Rice: cost ₦500, stock 10, threshold 5     Beans: no cost, stock 0     Oil: cost ₦1,000, stock 20 (never sold)
--   S1  D-10 Ngozi : Rice 2×₦700 (linked) + Beans 1×₦300 (linked) = ₦1,700, paid ₦1,000 (credit ₦700)
--   S2  D-3  Tunde : Garri 3×₦200 (not linked) = ₦600, paid ₦600
--   S3  D-1  Ngozi : Rice 4×₦700 = ₦2,800, paid ₦2,800
--   S4  D-1  Tunde : ₦1,000 cash, then REVERSED (must appear nowhere)
--   R1  D-2  Ngozi repays ₦200 on S1
--   E1  D-5 transport ₦100     E2  D-1 stock_purchase ₦1,500
-- Amounts below are in kobo (₦1 = 100).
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

insert into auth.users (id, email, raw_user_meta_data) values
  (:'user_a', 'ade@example.test', '{"full_name":"Ade"}'),
  (:'user_b', 'bola@example.test', '{"full_name":"Bola"}');

select tests.login_as(:'user_a');
select public.create_business('Ade', 'Ade Provisions', null) as biz_a \gset
insert into public.customers (business_id, name) values (:'biz_a', 'Ngozi'), (:'biz_a', 'Tunde');
select id as c_ngozi from public.customers where name = 'Ngozi' \gset
select id as c_tunde from public.customers where name = 'Tunde' \gset
insert into public.products (business_id, name, unit, purchase_cost_kobo, quantity_in_stock, low_stock_threshold) values
  (:'biz_a', 'Rice', 'bag', 50000, 10, 5),
  (:'biz_a', 'Beans', 'bag', null, 0, null),
  (:'biz_a', 'Oil', 'litre', 100000, 20, null);
select id as p_rice from public.products where name = 'Rice' \gset
select id as p_beans from public.products where name = 'Beans' \gset
select id as p_oil from public.products where name = 'Oil' \gset

select tests.login_as(:'user_b');
select public.create_business('Bola', 'Bola Fabrics', null) as biz_b \gset
insert into public.customers (business_id, name) values (:'biz_b', 'Kemi');
select id as c_kemi from public.customers where name = 'Kemi' \gset

select private.lagos_date() as today \gset
select tests.login_as(:'user_a');

select public.record_sale(:'biz_a', 'a1111111-0000-4000-8000-000000000001',
  format('[{"description":"Rice","quantity":2,"unit_price_kobo":70000,"product_id":"%s"},
           {"description":"Beans","quantity":1,"unit_price_kobo":30000,"product_id":"%s"}]', :'p_rice', :'p_beans')::jsonb,
  100000, :'c_ngozi', null, null, null, (:'today'::date - 10)) as s1 \gset
select (:'s1'::jsonb ->> 'transaction_id')::uuid as s1_id \gset
select public.record_sale(:'biz_a', 'a1111111-0000-4000-8000-000000000002',
  '[{"description":"Garri","quantity":3,"unit_price_kobo":20000}]', 60000, :'c_tunde', null, null, null, (:'today'::date - 3)) as s2 \gset
select public.record_sale(:'biz_a', 'a1111111-0000-4000-8000-000000000003',
  format('[{"description":"Rice","quantity":4,"unit_price_kobo":70000,"product_id":"%s"}]', :'p_rice')::jsonb,
  280000, :'c_ngozi', null, null, null, (:'today'::date - 1)) as s3 \gset
select public.record_sale(:'biz_a', 'a1111111-0000-4000-8000-000000000004',
  '[{"description":"Soap","quantity":1,"unit_price_kobo":100000}]', 100000, :'c_tunde', null, null, null, (:'today'::date - 1)) as s4 \gset
select public.reverse_sale(:'biz_a', (:'s4'::jsonb ->> 'transaction_id')::uuid, 'Entered by mistake');
select public.record_repayment(:'biz_a', 'b2222222-0000-4000-8000-000000000001', :'s1_id', 20000, 'cash', (:'today'::date - 2));
select public.record_expense(:'biz_a', 'c3333333-0000-4000-8000-000000000001', 'transport', 10000, 'Okada', 'cash', (:'today'::date - 5));
select public.record_expense(:'biz_a', 'c3333333-0000-4000-8000-000000000002', 'stock_purchase', 150000, null, 'cash', (:'today'::date - 1));

-- ═══ Overview: whole business, last 30 days ═════════════════════════════
select public.analytics_overview(:'biz_a', :'today'::date - 30, :'today'::date) as o \gset
select is((:'o'::jsonb ->> 'sales_count')::int, 3, 'overview: 3 confirmed sales (the reversed one is excluded)');
select is((:'o'::jsonb ->> 'revenue_kobo')::bigint, 510000::bigint, 'overview: revenue = 170,000 + 60,000 + 280,000');
select is((:'o'::jsonb ->> 'paid_at_sale_kobo')::bigint, 440000::bigint, 'overview: paid at sale = 100,000 + 60,000 + 280,000');
select is((:'o'::jsonb ->> 'credit_given_kobo')::bigint, 70000::bigint, 'overview: credit given = 70,000');
select is((:'o'::jsonb ->> 'repayments_received_kobo')::bigint, 20000::bigint, 'overview: repayments received = 20,000');
select is((:'o'::jsonb ->> 'cash_received_kobo')::bigint, 460000::bigint, 'overview: cash received = paid at sale + repayments = 460,000');
select is((:'o'::jsonb ->> 'expenses_kobo')::bigint, 160000::bigint, 'overview: expenses = 10,000 + 150,000');
select is((:'o'::jsonb ->> 'operating_result_kobo')::bigint, 350000::bigint, 'overview: operating result = revenue − expenses = 350,000');
select is((:'o'::jsonb ->> 'avg_sale_kobo')::bigint, 170000::bigint, 'overview: average sale = 510,000 / 3');
select is((:'o'::jsonb -> 'receivables' ->> 'outstanding_kobo')::bigint, 50000::bigint, 'receivables: S1 owes 70,000 − 20,000 = 50,000');
select is((:'o'::jsonb -> 'receivables' ->> 'customers_owing')::int, 1, 'receivables: one customer owes');
select is((:'o'::jsonb -> 'expenses_by_category' -> 0 ->> 'category'), 'stock_purchase', 'expenses by category: largest first');
select is((:'o'::jsonb -> 'gross_profit' ->> 'covered_revenue_kobo')::bigint, 420000::bigint, 'gross profit: covered revenue = Rice lines only (Beans has no cost, Garri is not linked)');
select is((:'o'::jsonb -> 'gross_profit' ->> 'covered_cost_kobo')::bigint, 300000::bigint, 'gross profit: cost = 6 bags × 50,000');
select is((:'o'::jsonb -> 'gross_profit' ->> 'covered_gross_profit_kobo')::bigint, 120000::bigint, 'gross profit: 420,000 − 300,000 = 120,000');
select is((:'o'::jsonb -> 'gross_profit' ->> 'coverage_pct')::numeric, 82.4::numeric, 'gross profit: coverage 420,000 / 510,000 = 82.4%');
select ok(:'o'::jsonb -> 'notes' ? 'gross_profit_partial', 'a partial gross profit says so');
select ok(not (:'o'::jsonb ? 'net_profit'), 'there is no net profit field');

-- Date filtering: a window with only S3 and E2.
select public.analytics_overview(:'biz_a', :'today'::date - 1, :'today'::date) as o1 \gset
select is((:'o1'::jsonb ->> 'revenue_kobo')::bigint, 280000::bigint, 'date filter: only S3 falls in [D-1, D]');
select is((:'o1'::jsonb ->> 'expenses_kobo')::bigint, 150000::bigint, 'date filter: only E2 falls in [D-1, D]');
select is((:'o1'::jsonb ->> 'repayments_received_kobo')::bigint, 0::bigint, 'date filter: R1 (D-2) is outside');
-- Period comparison: the 3 days before D-3 contain nothing of S2/S3.
select public.analytics_overview(:'biz_a', :'today'::date - 9, :'today'::date - 4) as o2 \gset
select is((:'o2'::jsonb ->> 'revenue_kobo')::bigint, 0::bigint, 'comparison window [D-9, D-4]: no sales (S1 is D-10)');
select is((:'o2'::jsonb ->> 'expenses_kobo')::bigint, 10000::bigint, 'comparison window [D-9, D-4]: E1 only');

-- Customer filter.
select public.analytics_overview(:'biz_a', :'today'::date - 30, :'today'::date, :'c_ngozi') as oc \gset
select is((:'oc'::jsonb ->> 'revenue_kobo')::bigint, 450000::bigint, 'customer filter (Ngozi): 170,000 + 280,000');
select is((:'oc'::jsonb ->> 'cash_received_kobo')::bigint, 400000::bigint, 'customer filter: paid 380,000 + repaid 20,000');
select is((:'oc'::jsonb -> 'receivables' ->> 'outstanding_kobo')::bigint, 50000::bigint, 'customer filter: Ngozi owes 50,000');
select ok((:'oc'::jsonb -> 'expenses_kobo') = 'null'::jsonb, 'customer filter: expenses cannot be attributed, so they are null (not 0)');

-- Product filter.
select public.analytics_overview(:'biz_a', :'today'::date - 30, :'today'::date, null, :'p_rice') as op \gset
select is((:'op'::jsonb ->> 'sales_count')::int, 2, 'product filter (Rice): two sales contain Rice');
select is((:'op'::jsonb ->> 'revenue_kobo')::bigint, 420000::bigint, 'product filter: Rice lines only = 140,000 + 280,000');
select ok((:'op'::jsonb -> 'cash_received_kobo') = 'null'::jsonb, 'product filter: cash received is null, not a guess');
select ok((:'op'::jsonb -> 'receivables') = 'null'::jsonb, 'product filter: receivables are null');
select ok((:'op'::jsonb -> 'operating_result_kobo') = 'null'::jsonb, 'product filter: operating result is null');
select is((:'op'::jsonb -> 'gross_profit' ->> 'coverage_pct')::numeric, 100.0::numeric, 'product filter: Rice cost is known for every line');
select ok(:'op'::jsonb -> 'notes' ? 'product_filter_limits_figures', 'product filter explains its limits');

-- Validation.
select is(tests.err_hint(format($$select public.analytics_overview(%L, %L, %L)$$, :'biz_a', :'today'::date, :'today'::date - 1)), 'invalid_range', 'from after to is rejected');
select is(tests.err_hint(format($$select public.analytics_overview(%L, %L, %L)$$, :'biz_a', :'today'::date - 2000, :'today'::date)), 'range_too_long', 'a range over ~3 years is rejected');

-- ═══ Time series ════════════════════════════════════════════════════════
select public.analytics_timeseries(:'biz_a', :'today'::date - 3, :'today'::date, 'day') as ts \gset
select is(jsonb_array_length(:'ts'::jsonb -> 'buckets'), 4, 'daily series: 4 buckets, including empty ones');
select is((:'ts'::jsonb -> 'buckets' -> 0 ->> 'revenue_kobo')::bigint, 60000::bigint, 'daily series D-3: revenue 60,000');
select is((:'ts'::jsonb -> 'buckets' -> 1 ->> 'cash_received_kobo')::bigint, 20000::bigint, 'daily series D-2: only the 20,000 repayment');
select is((:'ts'::jsonb -> 'buckets' -> 2 ->> 'expenses_kobo')::bigint, 150000::bigint, 'daily series D-1: expenses 150,000');
select is((:'ts'::jsonb -> 'buckets' -> 3 ->> 'revenue_kobo')::bigint, 0::bigint, 'daily series D: empty bucket is 0');
select is((:'ts'::jsonb -> 'buckets' -> 2 ->> 'complete')::boolean, true, 'a past day is complete');
select is((:'ts'::jsonb -> 'buckets' -> 3 ->> 'complete')::boolean, false, 'today is not complete');
-- Consistency: buckets add up to the overview for the same range, for every bucket size.
select is((select sum((b ->> 'revenue_kobo')::bigint)::bigint
             from jsonb_array_elements(public.analytics_timeseries(:'biz_a', :'today'::date - 30, :'today'::date, 'week') -> 'buckets') b),
          510000::bigint, 'weekly buckets add up to total revenue');
select is((select sum((b ->> 'expenses_kobo')::bigint)::bigint
             from jsonb_array_elements(public.analytics_timeseries(:'biz_a', :'today'::date - 30, :'today'::date, 'month') -> 'buckets') b),
          160000::bigint, 'monthly buckets add up to total expenses');
select is((select sum((b ->> 'cash_received_kobo')::bigint)::bigint
             from jsonb_array_elements(public.analytics_timeseries(:'biz_a', :'today'::date - 30, :'today'::date, 'day') -> 'buckets') b),
          460000::bigint, 'daily buckets add up to cash received');
select is(tests.err_hint(format($$select public.analytics_timeseries(%L, %L, %L, 'hour')$$, :'biz_a', :'today'::date - 3, :'today'::date)), 'invalid_bucket', 'unknown bucket is rejected');
select is(tests.err_hint(format($$select public.analytics_timeseries(%L, %L, %L, 'day')$$, :'biz_a', :'today'::date - 500, :'today'::date)), 'too_many_buckets', 'daily series over 400 days is rejected');
select is((public.analytics_timeseries(:'biz_a', :'today'::date - 3, :'today'::date, 'day', null, :'p_rice') -> 'buckets' -> 2 ->> 'revenue_kobo')::bigint,
          280000::bigint, 'series with a product filter counts that product''s lines');
select ok((public.analytics_timeseries(:'biz_a', :'today'::date - 3, :'today'::date, 'day', null, :'p_rice') -> 'buckets' -> 2 -> 'expenses_kobo') = 'null'::jsonb,
          'series with a product filter has no expenses (null)');

-- ═══ Products ═══════════════════════════════════════════════════════════
select public.analytics_products(:'biz_a', :'today'::date - 30, :'today'::date) as pr \gset
select is(:'pr'::jsonb -> 'products' -> 0 ->> 'name', 'Rice', 'best seller by revenue is Rice');
select is((:'pr'::jsonb -> 'products' -> 0 ->> 'revenue_kobo')::bigint, 420000::bigint, 'Rice revenue 420,000');
select is((:'pr'::jsonb -> 'products' -> 0 ->> 'quantity')::numeric, 6::numeric, 'Rice quantity 6');
select is((:'pr'::jsonb -> 'products' -> 0 ->> 'avg_unit_price_kobo')::bigint, 70000::bigint, 'Rice average unit price 70,000');
select is(:'pr'::jsonb -> 'products' -> 1 ->> 'name', 'Garri', 'second is the unlinked line, grouped by its description');
select is((:'pr'::jsonb -> 'products' -> 1 ->> 'linked')::boolean, false, 'Garri is flagged as not linked to a product');
select is(jsonb_array_length(:'pr'::jsonb -> 'products'), 3, 'three sold items (the reversed Soap sale is excluded)');
select is((select count(*)::int from jsonb_array_elements(:'pr'::jsonb -> 'unsold_in_stock') u where u ->> 'name' = 'Oil'), 1, 'Oil has stock and no sales: listed as unsold');
select is((select count(*)::int from jsonb_array_elements(:'pr'::jsonb -> 'unsold_in_stock') u where u ->> 'name' = 'Rice'), 0, 'Rice sold, so not listed as unsold');

-- ═══ Customers ══════════════════════════════════════════════════════════
select public.analytics_customers(:'biz_a', :'today'::date - 30, :'today'::date) as cu \gset
select is(:'cu'::jsonb -> 'customers' -> 0 ->> 'name', 'Ngozi', 'top customer by purchases is Ngozi');
select is((:'cu'::jsonb -> 'customers' -> 0 ->> 'purchases')::int, 2, 'Ngozi: 2 purchases');
select is((:'cu'::jsonb -> 'customers' -> 0 ->> 'bought_kobo')::bigint, 450000::bigint, 'Ngozi: bought 450,000');
select is((:'cu'::jsonb -> 'customers' -> 0 ->> 'repaid_kobo')::bigint, 20000::bigint, 'Ngozi: repaid 20,000');
select is((:'cu'::jsonb -> 'customers' -> 0 ->> 'outstanding_kobo')::bigint, 50000::bigint, 'Ngozi: owes 50,000');
select is((:'cu'::jsonb -> 'customers' -> 0 ->> 'days_since_last')::int, 1, 'Ngozi: last bought yesterday');
select is((:'cu'::jsonb -> 'customers' -> 0 ->> 'avg_gap_days')::numeric, 9.0::numeric, 'Ngozi: purchases 9 days apart');
select ok((:'cu'::jsonb -> 'customers' -> 1 -> 'avg_gap_days') = 'null'::jsonb, 'Tunde: one purchase day, so no average gap');
select is((:'cu'::jsonb -> 'customers' -> 1 ->> 'purchases')::int, 1, 'Tunde: 1 confirmed purchase (reversed sale excluded)');

-- ═══ Inventory ══════════════════════════════════════════════════════════
select public.analytics_inventory(:'biz_a') as inv \gset
select is((select p ->> 'status' from jsonb_array_elements(:'inv'::jsonb -> 'products') p where p ->> 'name' = 'Beans'), 'out', 'Beans: stock 0 = out');
-- Migration 16: confirmed sales of "rice" took 6 off the 10 entered (a reversed sale put its bags back).
select is((select p ->> 'status' from jsonb_array_elements(:'inv'::jsonb -> 'products') p where p ->> 'name' = 'Rice'), 'low', 'Rice: 4 left after sales, threshold 5 = low');
select is((select (p ->> 'days_of_cover')::numeric from jsonb_array_elements(:'inv'::jsonb -> 'products') p where p ->> 'name' = 'Rice'), 20.0::numeric, 'Rice: 4 ÷ (6 sold / 30 days) = 20 days of cover');
select ok((select (p -> 'days_of_cover') = 'null'::jsonb from jsonb_array_elements(:'inv'::jsonb -> 'products') p where p ->> 'name' = 'Oil'), 'Oil: nothing sold, so no cover estimate');
select is(:'inv'::jsonb ->> 'stock_source', 'manual', 'inventory says its stock figures are manual');
select is(:'inv'::jsonb -> 'products' -> 0 ->> 'name', 'Beans', 'inventory lists out-of-stock items first');

-- ═══ Drill-down ═════════════════════════════════════════════════════════
select public.analytics_transactions(:'biz_a', :'today'::date - 30, :'today'::date) as tx \gset
select is((:'tx'::jsonb ->> 'total')::int, 6, 'drill-down: 3 sales + 1 repayment + 2 expenses');
select is(:'tx'::jsonb -> 'rows' -> 0 ->> 'date', to_char(:'today'::date - 1, 'YYYY-MM-DD'), 'drill-down is newest first (D-1: S3 and E2; E2 was entered last)');
select is(:'tx'::jsonb -> 'rows' -> 5 ->> 'reference', 'S-000001', 'drill-down: the oldest record (S1, D-10) is last');
select is((public.analytics_transactions(:'biz_a', :'today'::date - 30, :'today'::date, 'expense') ->> 'total')::int, 2, 'drill-down: expenses only');
select is((public.analytics_transactions(:'biz_a', :'today'::date - 30, :'today'::date, 'sale', :'c_ngozi') ->> 'total')::int, 2, 'drill-down: Ngozi''s sales');
select is((public.analytics_transactions(:'biz_a', :'today'::date - 30, :'today'::date, 'all', null, :'p_rice') ->> 'total')::int, 2, 'drill-down with a product filter: only the sales containing Rice');
select is(public.analytics_transactions(:'biz_a', :'today'::date - 30, :'today'::date, 'all', null, :'p_rice') ->> 'amount_scope', 'product_lines', 'drill-down says amounts are product lines');
select is(jsonb_array_length(public.analytics_transactions(:'biz_a', :'today'::date - 30, :'today'::date, 'all', null, null, 2, 0) -> 'rows'), 2, 'drill-down paginates');
select is(tests.err_hint(format($$select public.analytics_transactions(%L, %L, %L, 'bogus')$$, :'biz_a', :'today'::date - 3, :'today'::date)), 'invalid_kind', 'unknown record type is rejected');

-- ═══ Empty data ═════════════════════════════════════════════════════════
select tests.login_as(:'user_b');
select public.analytics_overview(:'biz_b', :'today'::date - 30, :'today'::date) as oe \gset
select is((:'oe'::jsonb ->> 'revenue_kobo')::bigint, 0::bigint, 'empty business: revenue 0');
select ok((:'oe'::jsonb -> 'avg_sale_kobo') = 'null'::jsonb, 'empty business: average sale is null, not 0');
select ok((:'oe'::jsonb -> 'gross_profit' -> 'coverage_pct') = 'null'::jsonb, 'empty business: no coverage percentage');
select ok(:'oe'::jsonb -> 'notes' ? 'gross_profit_unavailable', 'empty business: gross profit marked unavailable');
select is(jsonb_array_length(public.analytics_timeseries(:'biz_b', :'today'::date - 6, :'today'::date, 'day') -> 'buckets'), 7, 'empty business: still 7 daily buckets');
select is(jsonb_array_length(public.analytics_products(:'biz_b', :'today'::date - 6, :'today'::date) -> 'products'), 0, 'empty business: no products');
select is((public.analytics_transactions(:'biz_b', :'today'::date - 6, :'today'::date) ->> 'total')::int, 0, 'empty business: no records');

-- ═══ Cross-business and anonymous access ════════════════════════════════
select is(tests.err_hint(format($$select public.analytics_overview(%L, %L, %L)$$, :'biz_a', :'today'::date - 3, :'today'::date)), 'forbidden', 'B cannot read A''s overview');
select is(tests.err_hint(format($$select public.analytics_timeseries(%L, %L, %L, 'day')$$, :'biz_a', :'today'::date - 3, :'today'::date)), 'forbidden', 'B cannot read A''s series');
select is(tests.err_hint(format($$select public.analytics_inventory(%L)$$, :'biz_a')), 'forbidden', 'B cannot read A''s inventory');
select is(tests.err_hint(format($$select public.analytics_customers(%L, %L, %L)$$, :'biz_a', :'today'::date - 3, :'today'::date)), 'forbidden', 'B cannot read A''s customers');
select is(tests.err_hint(format($$select public.analytics_transactions(%L, %L, %L)$$, :'biz_a', :'today'::date - 3, :'today'::date)), 'forbidden', 'B cannot read A''s records');
-- B using A's customer as a filter on B's own business sees nothing of A.
select is((public.analytics_overview(:'biz_b', :'today'::date - 30, :'today'::date, :'c_ngozi') ->> 'revenue_kobo')::bigint, 0::bigint, 'B filtering by A''s customer id sees no data');
select tests.login_anon();
select is(tests.err_hint(format($$select public.analytics_overview(%L, %L, %L)$$, :'biz_a', :'today'::date - 3, :'today'::date)), 'sqlstate:42501', 'anon cannot run analytics');

-- ═══ Saved reports ══════════════════════════════════════════════════════
select tests.login_as(:'user_a');
select public.analytics_save_report(:'biz_a', 'd4444444-0000-4000-8000-000000000001', 'Last 30 days', 'Weekly revenue and expenses',
  '{"view":"trend","metrics":["revenue","expenses"],"period":{"type":"rolling","days":30},"bucket":"week","compare":"previous_period"}', 'live') as rp \gset
select is((:'rp'::jsonb ->> 'replayed')::boolean, false, 'save: first call creates the report');
select (:'rp'::jsonb -> 'report' ->> 'id')::uuid as rp_id \gset
select is(:'rp'::jsonb -> 'report' -> 'definition' ->> 'view', 'trend', 'save: definition is stored');
select is(:'rp'::jsonb -> 'report' -> 'definition' -> 'filters', '{}'::jsonb, 'save: missing filters are normalised to {}');
select ok(not (:'rp'::jsonb -> 'report' ? 'snapshot'), 'save: the response never carries a snapshot payload');
select is(public.analytics_save_report(:'biz_a', 'd4444444-0000-4000-8000-000000000001', 'Last 30 days', 'x',
  '{"view":"trend"}', 'live') -> 'report' ->> 'id', :'rp_id', 'save: same idempotency key returns the same report');
select is((select count(*)::int from public.analytics_reports), 1, 'save: a replay did not create a second report');
select is(tests.err_hint(format($$select public.analytics_save_report(%L, gen_random_uuid(), 'x', null, '{"view":"trend","metrics":["profit"]}')$$, :'biz_a')),
  'invalid_definition', 'save: unknown metric is rejected');
select is(tests.err_hint(format($$select public.analytics_save_report(%L, gen_random_uuid(), 'x', null, '{"view":"trend","sql":"select 1"}')$$, :'biz_a')),
  'invalid_definition', 'save: unknown field (e.g. SQL) is rejected');
select is(tests.err_hint(format($$select public.analytics_save_report(%L, gen_random_uuid(), 'x', null, '{"view":"trend","period":{"type":"rolling","days":9999}}')$$, :'biz_a')),
  'invalid_definition', 'save: period out of bounds is rejected');
select is(tests.err_hint(format($$select public.analytics_save_report(%L, gen_random_uuid(), 'x', null, jsonb_build_object('view','trend','filters',jsonb_build_object('customer_id', %L)))$$, :'biz_a', :'c_kemi')),
  'invalid_definition', 'save: a customer from another business is rejected');
select is(tests.err_hint(format($$select public.analytics_save_report(%L, gen_random_uuid(), '   ', null, '{"view":"trend"}')$$, :'biz_a')),
  'invalid_title', 'save: blank title is rejected');

select public.analytics_run_report(:'biz_a', :'rp_id') as run1 \gset
select is((:'run1'::jsonb -> 'results' -> 'overview' ->> 'revenue_kobo')::bigint, 510000::bigint, 'run (live): figures come from the ledger');
select is(:'run1'::jsonb ->> 'mode', 'live', 'run: reports its mode');
select is((:'run1'::jsonb -> 'results' -> 'compare_overview' ->> 'revenue_kobo')::bigint, 0::bigint, 'run: previous period [D-59, D-30] has no sales');
select is((:'run1'::jsonb -> 'results' -> 'series' -> 'buckets' -> 0) is not null, true, 'run: trend view includes a series');

-- Snapshot mode freezes figures; live mode moves.
select public.analytics_save_report(:'biz_a', 'd4444444-0000-4000-8000-000000000002', 'Frozen', null,
  '{"view":"overview","metrics":["revenue"],"period":{"type":"rolling","days":30}}', 'snapshot') as sp \gset
select (:'sp'::jsonb -> 'report' ->> 'id')::uuid as sp_id \gset
select ok((:'sp'::jsonb -> 'report' ->> 'snapshot_at') is not null, 'snapshot report has a snapshot time');
select public.record_sale(:'biz_a', 'a1111111-0000-4000-8000-000000000009',
  '[{"description":"Extra","quantity":1,"unit_price_kobo":100000}]', 100000);
select is((public.analytics_run_report(:'biz_a', :'sp_id') -> 'results' -> 'overview' ->> 'revenue_kobo')::bigint, 510000::bigint, 'snapshot report: still shows the frozen figure after a new sale');
select is((public.analytics_run_report(:'biz_a', :'rp_id') -> 'results' -> 'overview' ->> 'revenue_kobo')::bigint, 610000::bigint, 'live report: includes the new sale');
select public.analytics_refresh_snapshot(:'biz_a', :'sp_id');
select is((public.analytics_run_report(:'biz_a', :'sp_id') -> 'results' -> 'overview' ->> 'revenue_kobo')::bigint, 610000::bigint, 'refreshing a snapshot recomputes it in the database');
select is(tests.err_hint(format($$select public.analytics_refresh_snapshot(%L, %L)$$, :'biz_a', :'rp_id')), 'not_snapshot', 'a live report has no snapshot to refresh');
select is((public.analytics_update_report(:'biz_a', :'rp_id', 'Renamed') -> 'report' ->> 'title'), 'Renamed', 'update: title changes');
select ok((public.analytics_update_report(:'biz_a', :'rp_id', null, null, 'snapshot') -> 'report' ->> 'snapshot_at') is not null, 'update: switching to snapshot takes one');
select ok((public.analytics_update_report(:'biz_a', :'rp_id', null, null, 'live') -> 'report' ->> 'snapshot_at') is null, 'update: switching back to live drops the stored snapshot');

-- A rolling report's period moves with the date, and a fixed one does not (resolved in SQL).
select is((select p_to from private.a_resolve_period('{"period":{"type":"rolling","days":7}}', date '2026-12-17')), date '2026-12-17', 'rolling period ends today');
select is((select p_from from private.a_resolve_period('{"period":{"type":"rolling","days":7}}', date '2026-12-17')), date '2026-12-11', 'rolling 7 days starts 6 days earlier');
select is((select p_from from private.a_resolve_period('{"period":{"type":"calendar","unit":"month","offset":1}}', date '2026-12-17')), date '2026-11-01', 'last calendar month starts on the 1st');
select is((select p_to from private.a_resolve_period('{"period":{"type":"calendar","unit":"month","offset":1}}', date '2026-12-17')), date '2026-11-30', 'last calendar month ends on the 30th');
select is((select p_from from private.a_resolve_period('{"period":{"type":"calendar","unit":"week","offset":0}}', date '2026-12-17')), date '2026-12-14', 'this week starts on Monday');

select is(jsonb_array_length(public.analytics_list_reports(:'biz_a')), 2, 'list: both reports, newest change first');
select ok(not (public.analytics_list_reports(:'biz_a') -> 0 ? 'snapshot'), 'list: no snapshot payload and no internal columns');
select ok(not (public.analytics_list_reports(:'biz_a') -> 0 ? 'idempotency_key'), 'list: idempotency key is not exposed');

-- Another trader cannot see, run, change or delete A's reports.
select tests.login_as(:'user_b');
select is((select count(*)::int from public.analytics_reports), 0, 'B sees none of A''s reports');
select is(tests.err_hint(format($$select public.analytics_run_report(%L, %L)$$, :'biz_a', :'rp_id')), 'forbidden', 'B cannot run A''s report');
select is(tests.err_hint(format($$select public.analytics_run_report(%L, %L)$$, :'biz_b', :'rp_id')), 'report_not_found', 'B cannot run A''s report through B''s own business');
select is(tests.err_hint(format($$select public.analytics_update_report(%L, %L, 'Mine')$$, :'biz_b', :'rp_id')), 'report_not_found', 'B cannot rename A''s report');
select is((public.analytics_delete_report(:'biz_b', :'rp_id') ->> 'deleted')::boolean, false, 'B cannot delete A''s report');
select is(tests.err_hint(format($$select public.analytics_save_report(%L, gen_random_uuid(), 'x', null, '{"view":"trend"}')$$, :'biz_a')), 'forbidden', 'B cannot save into A''s business');
select is(jsonb_array_length(public.analytics_list_reports(:'biz_b')), 0, 'B lists none of A''s reports');
select is(tests.err_hint(format($$select public.analytics_list_reports(%L)$$, :'biz_a')), 'forbidden', 'B cannot list A''s business reports');
select tests.login_as(:'user_a');
select is(tests.err_hint(format($$insert into public.analytics_reports (business_id, created_by, title, definition, idempotency_key) values (%L, %L, 'x', '{}', gen_random_uuid())$$, :'biz_a', :'user_a')),
  'sqlstate:42501', 'direct insert into reports is denied');
select is(tests.err_hint(format($$update public.analytics_reports set title = 'x' where id = %L$$, :'rp_id')), 'sqlstate:42501', 'direct update of reports is denied');
select is(tests.err_hint(format($$delete from public.analytics_reports where id = %L$$, :'rp_id')), 'sqlstate:42501', 'direct delete of reports is denied');
select is((public.analytics_delete_report(:'biz_a', :'rp_id') ->> 'deleted')::boolean, true, 'owner deletes a report');
select is((public.analytics_delete_report(:'biz_a', :'rp_id') ->> 'deleted')::boolean, false, 'deleting again is harmless');
select ok((select count(*) from public.agent_activity where action like 'analytics_%') >= 5, 'report changes are in the audit trail');
select tests.login_anon();
select is(tests.err_hint(format($$select public.analytics_run_report(%L, %L)$$, :'biz_a', :'sp_id')), 'sqlstate:42501', 'anon cannot run a report');

select * from finish();
rollback;
