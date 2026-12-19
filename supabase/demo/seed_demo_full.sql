-- MTA FULL DEMO SEED (SYNTHETIC — invented people, products and figures; no real trader data).
-- Gives one demo account three weeks of believable shop activity so every Muyiwa capability has
-- something real to show: debts, yesterday's review, week-vs-week, best customers, low stock,
-- repayments, expenses and records to pull up or reverse.
--
-- HOW TO USE (Supabase → SQL Editor, in your MTA project, on a FRESH demo account):
--   1. Sign up in the app with a demo email and finish onboarding (business name e.g. "Mama Chib Provisions").
--   2. Replace REPLACE_WITH_YOUR_DEMO_EMAIL below with that email.
--   3. Run the whole script. It goes through the real ledger functions (record_sale / record_repayment /
--      record_expense) as that user, so balances and stock are exactly what the app would produce.
--   4. Re-running is safe (fixed idempotency keys). It refuses a business that already has real activity.
--
-- Demo facts after seeding (dates are relative to the day you run it, Lagos time):
--   • Alhaji Musa owes the most; Mama Tunde, Juwon, Chinedu and Bisi also owe.
--   • Yesterday has cash AND credit sales plus a transport expense.
--   • This week vs last week can be compared; best-selling product is rice.
--   • Rice ends at 3 bags (below its threshold of 5) and tomato paste at 2 cartons → stock warnings.
do $$
declare
  v_email text := 'REPLACE_WITH_YOUR_DEMO_EMAIL';
  v_user uuid; v_biz uuid;
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  c record; v_res jsonb; v_tx uuid;
  v_prod jsonb := '{}'::jsonb; v_cust jsonb := '{}'::jsonb;
  d int; i int; v_pid uuid; v_cid uuid; v_qty int; v_price bigint; v_total bigint; v_paid bigint;
  v_names text[] := array['Rice (50kg bag)','Beans (bag)','Garri (bag)','Vegetable oil (25L)','Indomie (carton)','Sugar (bag)','Tomato paste (carton)','Semovita (bag)'];
  v_cust_names text[] := array['Alhaji Musa','Mama Tunde','Juwon','Chinedu','Bisi','Aisha','Iya Bose'];
begin
  select id into v_user from auth.users where lower(email) = lower(v_email);
  if v_user is null then raise exception 'No account with email %. Edit v_email at the top of this script.', v_email; end if;
  select b.id into v_biz from public.businesses b join public.business_members m on m.business_id = b.id and m.user_id = v_user limit 1;
  if v_biz is null then raise exception 'That account has no business yet. Finish onboarding first.'; end if;
  if (select count(*) from public.transactions where business_id = v_biz) > 5
     and not exists (select 1 from public.customers where business_id = v_biz and name = 'Alhaji Musa') then
    raise exception 'This business already has real activity. Use a fresh demo account.';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- Catalogue: generous opening stock so three weeks of sales can be recorded; trimmed at the end.
  insert into public.products (business_id, name, unit, selling_price_kobo, purchase_cost_kobo, quantity_in_stock, low_stock_threshold)
  values (v_biz, 'Rice (50kg bag)',       'bags',     7500000, 6800000, 60, 5),
         (v_biz, 'Beans (bag)',           'bags',     5600000, 5000000, 40, 4),
         (v_biz, 'Garri (bag)',           'bags',     3200000, 2800000, 40, 4),
         (v_biz, 'Vegetable oil (25L)',   'jerrycans',4900000, 4400000, 30, 3),
         (v_biz, 'Indomie (carton)',      'cartons',   950000,  820000, 80, 10),
         (v_biz, 'Sugar (bag)',           'bags',     6200000, 5600000, 20, 3),
         (v_biz, 'Tomato paste (carton)', 'cartons',  1450000, 1250000, 40, 5),
         (v_biz, 'Semovita (bag)',        'bags',     1800000, 1550000, 30, 4)
  on conflict do nothing;
  for c in select id, name, selling_price_kobo from public.products where business_id = v_biz and name = any(v_names) loop
    v_prod := v_prod || jsonb_build_object(c.name, jsonb_build_object('id', c.id, 'price', c.selling_price_kobo));
  end loop;

  foreach c.name in array v_cust_names loop
    select id into v_cid from public.customers where business_id = v_biz and name = c.name;
    if v_cid is null then insert into public.customers (business_id, name) values (v_biz, c.name) returning id into v_cid; end if;
    v_cust := v_cust || jsonb_build_object(c.name, v_cid);
  end loop;

  -- Walk-in cash sales: 21 days, 2–4 a day, deterministic pattern (busier on recent days → week-over-week growth).
  for d in reverse 21..1 loop
    for i in 1..(2 + (d % 3) + case when d <= 7 then 1 else 0 end) loop
      v_pid := ((v_prod -> v_names[1 + ((d * 3 + i * 5) % 8)]) ->> 'id')::uuid;
      v_price := ((v_prod -> v_names[1 + ((d * 3 + i * 5) % 8)]) ->> 'price')::bigint;
      v_qty := 1 + ((d + i) % 3);
      perform public.record_sale(v_biz, md5('mta-demo-walkin-' || d || '-' || i)::uuid,
        jsonb_build_array(jsonb_build_object('product_id', v_pid, 'description', v_names[1 + ((d * 3 + i * 5) % 8)], 'quantity', v_qty, 'unit_price_kobo', v_price)),
        v_qty * v_price, null, null, null, null, v_today - d);
    end loop;
  end loop;

  -- Named customers on credit (who owes what is the heart of the demo).
  -- (customer, product, qty, paid naira, days ago, repaid naira later or 0, repay days ago)
  for c in select * from (values
      ('Alhaji Musa', 'Rice (50kg bag)',       4, 150000, 12, 60000, 6),
      ('Alhaji Musa', 'Sugar (bag)',           2,  40000,  4,     0, 0),
      ('Mama Tunde',  'Beans (bag)',           2,  60000, 10, 20000, 3),
      ('Mama Tunde',  'Tomato paste (carton)', 3,  20000,  1,     0, 0),
      ('Juwon',       'Rice (50kg bag)',       1,  40000,  3,     0, 0),
      ('Chinedu',     'Vegetable oil (25L)',   2,  70000,  6, 10000, 2),
      ('Bisi',        'Garri (bag)',           2,  50000,  2,     0, 0),
      ('Aisha',       'Indomie (carton)',      5,  47500,  5,     0, 0),
      ('Iya Bose',    'Semovita (bag)',        3,  30000,  8, 24000, 4)
    ) as t(cust, prod, qty, paid, ago, repaid, repaid_ago)
  loop
    v_price := ((v_prod -> c.prod) ->> 'price')::bigint;
    v_total := c.qty * v_price;
    v_paid := least(c.paid * 100, v_total);
    v_res := public.record_sale(v_biz, md5('mta-demo-credit-' || c.cust || c.prod || c.ago)::uuid,
      jsonb_build_array(jsonb_build_object('product_id', ((v_prod -> c.prod) ->> 'id')::uuid, 'description', c.prod, 'quantity', c.qty, 'unit_price_kobo', v_price)),
      v_paid, (v_cust ->> c.cust)::uuid, null, null, c.cust || ' order', v_today - c.ago);
    v_tx := (v_res ->> 'transaction_id')::uuid;
    if c.repaid > 0 then
      perform public.record_repayment(v_biz, md5('mta-demo-repay-' || c.cust || c.prod || c.ago)::uuid, v_tx,
        least(c.repaid * 100, v_total - v_paid), 'transfer', v_today - c.repaid_ago, (v_cust ->> c.cust)::uuid);
    end if;
  end loop;

  -- Expenses across the three weeks.
  perform public.record_expense(v_biz, md5('mta-demo-exp-1')::uuid, 'stock_purchase', 34000000, 'Rice restock (5 bags)', 'transfer', v_today - 15);
  perform public.record_expense(v_biz, md5('mta-demo-exp-2')::uuid, 'rent', 5000000, 'Shop rent (month)', 'transfer', v_today - 14);
  perform public.record_expense(v_biz, md5('mta-demo-exp-3')::uuid, 'transport', 400000, 'Okada to Oja Oba market', 'cash', v_today - 9);
  perform public.record_expense(v_biz, md5('mta-demo-exp-4')::uuid, 'electricity', 1200000, 'Prepaid light units', 'transfer', v_today - 7);
  perform public.record_expense(v_biz, md5('mta-demo-exp-5')::uuid, 'packaging', 250000, 'Nylon bags', 'cash', v_today - 4);
  perform public.record_expense(v_biz, md5('mta-demo-exp-6')::uuid, 'staff', 1500000, 'Shop boy weekly pay', 'cash', v_today - 2);
  perform public.record_expense(v_biz, md5('mta-demo-exp-7')::uuid, 'transport', 350000, 'Delivery to Alhaji Musa', 'cash', v_today - 1);

  -- Bring two products below their thresholds so the stock outlook has warnings to show.
  update public.products set quantity_in_stock = 3 where business_id = v_biz and name = 'Rice (50kg bag)';
  update public.products set quantity_in_stock = 2 where business_id = v_biz and name = 'Tomato paste (carton)';

  raise notice 'MTA demo data ready for business %.', v_biz;
end;
$$;
