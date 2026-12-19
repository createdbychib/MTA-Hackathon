-- MTA demo data (SYNTHETIC — invented people and figures; no real trader data).
-- Run in the Supabase SQL editor of YOUR OWN demo business (never production data). It goes through the
-- real ledger functions (record_sale / record_repayment / record_expense), signed in as you, so balances,
-- stock movements and history are exactly what the app itself would have produced.
--
--   1. Replace the email below with the account you demo with.
--   2. Run the whole script.  It is idempotent: running it again changes nothing (fixed idempotency keys).
--   3. It refuses to run if the business already has more than 10 sales, so it cannot bury real records.
--
-- Result: Mama Tunde owes ₦43,500 (the biggest debt), Juwon ₦32,000 (credit rice order 3 days ago), Bisi ₦4,000;
-- yesterday has sales (cash and credit); last week has history to compare; rice is down to 3 bags (below its
-- threshold of 4) so the stock outlook and "how long will my rice last?" have something real to say.
do $$
declare
  v_email    text := 'REPLACE_WITH_YOUR_DEMO_EMAIL';
  v_user     uuid;
  v_biz      uuid;
  v_today    date := (now() at time zone 'Africa/Lagos')::date;
  v_juwon    uuid; v_tunde uuid; v_bisi uuid;
  v_rice     uuid; v_beans uuid; v_oil uuid;
begin
  select id into v_user from auth.users where lower(email) = lower(v_email);
  if v_user is null then raise exception 'No account with email %. Edit v_email at the top of this script.', v_email; end if;
  select b.id into v_biz from public.businesses b join public.business_members m on m.business_id = b.id and m.user_id = v_user limit 1;
  if v_biz is null then raise exception 'That account has no business yet. Finish onboarding first.'; end if;
  if (select count(*) from public.transactions where business_id = v_biz) > 10 and not exists (select 1 from public.customers where business_id = v_biz and name = 'Juwon') then
    raise exception 'This business already has real activity. Use a fresh demo business.';
  end if;

  -- Act as the signed-in user so the ledger functions' own checks apply.
  perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- Catalogue (stock is counted in bags; the sales below reduce it through the real trigger).
  insert into public.products (business_id, name, unit, selling_price_kobo, purchase_cost_kobo, quantity_in_stock, low_stock_threshold)
  values (v_biz, 'Rice (50kg bag)', 'bags', 7200000, 6600000, 9, 4),
         (v_biz, 'Beans (bag)', 'bags', 5400000, 4900000, 14, 4),
         (v_biz, 'Vegetable oil (25L)', 'jerrycans', 4800000, 4300000, 3, 4)
  on conflict do nothing;

  select id into v_rice  from public.products where business_id = v_biz and name = 'Rice (50kg bag)';
  select id into v_beans from public.products where business_id = v_biz and name = 'Beans (bag)';
  select id into v_oil   from public.products where business_id = v_biz and name = 'Vegetable oil (25L)';
  select id into v_juwon from public.customers where business_id = v_biz and name = 'Juwon';
  if v_juwon is null then insert into public.customers (business_id, name, phone_number) values (v_biz, 'Juwon', null) returning id into v_juwon; end if;
  select id into v_tunde from public.customers where business_id = v_biz and name = 'Mama Tunde';
  if v_tunde is null then insert into public.customers (business_id, name) values (v_biz, 'Mama Tunde') returning id into v_tunde; end if;
  select id into v_bisi from public.customers where business_id = v_biz and name = 'Bisi';
  if v_bisi is null then insert into public.customers (business_id, name) values (v_biz, 'Bisi') returning id into v_bisi; end if;

  -- Helper: stable key per demo line so a re-run is a no-op.
  -- (day offset, customer, item, qty, unit price kobo, paid kobo)
  perform public.record_sale(v_biz, md5('demo-1')::uuid, ('[{"product_id":"' || v_rice || '","description":"Rice (50kg bag)","quantity":1,"unit_price_kobo":7200000}]')::jsonb, 4000000, v_juwon, null, null, 'Juwon rice order', v_today - 3);           -- owes 32,000
  perform public.record_sale(v_biz, md5('demo-2')::uuid, ('[{"product_id":"' || v_beans || '","description":"Beans (bag)","quantity":1,"unit_price_kobo":5400000}]')::jsonb, 4450000, v_tunde, null, null, null, v_today - 5);                              -- owes 9,500
  perform public.record_sale(v_biz, md5('demo-3')::uuid, ('[{"product_id":"' || v_oil || '","description":"Vegetable oil (25L)","quantity":1,"unit_price_kobo":4800000}]')::jsonb, 4400000, v_bisi, null, null, null, v_today - 2);                       -- owes 4,000
  -- Last week (history to compare against)
  perform public.record_sale(v_biz, md5('demo-4')::uuid, ('[{"product_id":"' || v_rice || '","description":"Rice (50kg bag)","quantity":2,"unit_price_kobo":7200000}]')::jsonb, 14400000, null, null, null, null, v_today - 8);
  perform public.record_sale(v_biz, md5('demo-5')::uuid, ('[{"product_id":"' || v_rice || '","description":"Rice (50kg bag)","quantity":1,"unit_price_kobo":7200000}]')::jsonb, 7200000, null, null, null, null, v_today - 7);
  perform public.record_sale(v_biz, md5('demo-6')::uuid, ('[{"product_id":"' || v_beans || '","description":"Beans (bag)","quantity":2,"unit_price_kobo":5400000}]')::jsonb, 10800000, null, null, null, null, v_today - 6);
  perform public.record_sale(v_biz, md5('demo-7')::uuid, ('[{"product_id":"' || v_rice || '","description":"Rice (50kg bag)","quantity":1,"unit_price_kobo":7200000}]')::jsonb, 7200000, null, null, null, null, v_today - 4);
  -- Yesterday
  perform public.record_sale(v_biz, md5('demo-8')::uuid, ('[{"product_id":"' || v_rice || '","description":"Rice (50kg bag)","quantity":1,"unit_price_kobo":7200000}]')::jsonb, 7200000, null, null, null, null, v_today - 1);
  perform public.record_sale(v_biz, md5('demo-9')::uuid, ('[{"product_id":"' || v_beans || '","description":"Beans (bag)","quantity":1,"unit_price_kobo":5400000}]')::jsonb, 2000000, v_tunde, null, null, null, v_today - 1);                           -- credit
  perform public.record_expense(v_biz, md5('demo-10')::uuid, 'transport', 350000, 'Okada to the market', 'cash', v_today - 1);
  perform public.record_expense(v_biz, md5('demo-11')::uuid, 'stock_purchase', 6600000, 'Rice restock part-payment', 'transfer', v_today - 6);
  -- (Tunde's credit sale yesterday brings her to ₦9,500 + ₦34,000 = ₦43,500.)
  raise notice 'Demo data ready for business %. Juwon owes ₦32,000.', v_biz;
end;
$$;
