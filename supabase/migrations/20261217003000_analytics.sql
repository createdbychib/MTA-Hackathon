-- ═════════════════════════════════════════════════════════════════════════
-- Migration 12: analytics engine and saved reports (Prototype 1.2).
--
-- Every figure here is computed by PostgreSQL from the append-only ledger.
-- Nothing is stored except report DEFINITIONS (and an optional snapshot the
-- database itself computes). The read functions are SECURITY INVOKER and call
-- private.require_member, so RLS and membership apply on top of an explicit
-- business filter in every query.
--
-- What is exact and what is not (also returned to callers as `notes`):
--   • revenue, cash received, expenses, receivables are exact ledger sums.
--   • "operating result" = sales revenue − recorded expenses. It is NOT net
--     profit: stock purchases are expenses and sales are not matched to cost.
--   • gross profit is computed ONLY for sale lines linked to a product whose
--     cost is set, using today's cost. It is reported with its coverage and is
--     never extrapolated to the lines whose cost is unknown.
--   • receivables are as of today, not as of the end of the chosen period.
--   • stock levels are the figures the trader entered; sales do not reduce them.
--   • a product filter limits figures to that product's sale lines; cash,
--     expenses and receivables cannot be attributed to a product and are null.
-- ═════════════════════════════════════════════════════════════════════════

-- ── helpers ──────────────────────────────────────────────────────────────
create or replace function private.a_bucket(p_d date, p_bucket text)
returns date language sql immutable set search_path = '' as $$
  select case p_bucket
    when 'day' then p_d
    when 'week' then date_trunc('week', p_d::timestamp)::date
    when 'month' then date_trunc('month', p_d::timestamp)::date
  end
$$;

create or replace function private.a_bucket_end(p_start date, p_bucket text)
returns date language sql immutable set search_path = '' as $$
  select case p_bucket
    when 'day' then p_start
    when 'week' then p_start + 6
    when 'month' then ((p_start::timestamp + interval '1 month')::date - 1)
  end
$$;

create or replace function private.a_check_range(p_from date, p_to date)
returns void language plpgsql immutable set search_path = '' as $$
begin
  if p_from is null or p_to is null or p_from > p_to then
    perform private.invalid('Choose a valid date range.', 'invalid_range');
  end if;
  if p_to - p_from > 1100 then
    perform private.invalid('Choose a range of three years or less.', 'range_too_long');
  end if;
end;
$$;

-- Confirmed sales in scope, one row per sale. With a product filter, the
-- amount is that product's lines only and the paid amount is unknown (null).
create or replace function private.a_sale_rows(
  p_business uuid, p_from date, p_to date, p_customer uuid, p_product uuid)
returns table (transaction_id uuid, customer_id uuid, d date, revenue_kobo bigint, paid_kobo bigint)
language sql stable set search_path = '' as $$
  select t.id, t.customer_id, t.transaction_date, t.total_amount_kobo, t.amount_paid_kobo
    from public.transactions t
   where p_product is null and t.business_id = p_business and t.status = 'confirmed'
     and t.transaction_date between p_from and p_to
     and (p_customer is null or t.customer_id = p_customer)
  union all
  select t.id, t.customer_id, t.transaction_date, sum(i.line_total_kobo)::bigint, null::bigint
    from public.transactions t
    join public.transaction_items i on i.transaction_id = t.id
   where p_product is not null and i.product_id = p_product
     and t.business_id = p_business and t.status = 'confirmed'
     and t.transaction_date between p_from and p_to
     and (p_customer is null or t.customer_id = p_customer)
   group by t.id, t.customer_id, t.transaction_date
$$;

-- ── overview ─────────────────────────────────────────────────────────────
create or replace function private.a_overview(
  p_business uuid, p_from date, p_to date, p_customer uuid, p_product uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_today   date := private.lagos_date();
  v_pf      boolean := p_product is not null;
  v_scoped  boolean := p_product is not null or p_customer is not null;
  v_n       bigint;
  v_rev     bigint;
  v_paid    bigint;
  v_repaid  bigint := 0;
  v_exp     bigint;
  v_cats    jsonb;
  v_recv    bigint;
  v_owing   integer;
  v_cov_rev bigint;
  v_cov_cost bigint;
  v_notes   jsonb := '[]'::jsonb;
begin
  select count(*), coalesce(sum(revenue_kobo), 0), coalesce(sum(paid_kobo), 0)
    into v_n, v_rev, v_paid
    from private.a_sale_rows(p_business, p_from, p_to, p_customer, p_product);

  if not v_pf then
    select coalesce(sum(r.amount_kobo), 0) into v_repaid
      from public.repayments r
     where r.business_id = p_business and r.status = 'confirmed'
       and r.payment_date between p_from and p_to
       and (p_customer is null or r.customer_id = p_customer);

    select coalesce(sum(x.o), 0), (count(distinct x.customer_id) filter (where x.o > 0))::integer
      into v_recv, v_owing
      from (select t.customer_id, private.sale_outstanding(t.id) as o
              from public.transactions t
             where t.business_id = p_business and t.status = 'confirmed' and t.customer_id is not null
               and (p_customer is null or t.customer_id = p_customer)) x;
  end if;

  if not v_scoped then
    select coalesce(sum(amount_kobo), 0) into v_exp
      from public.expenses
     where business_id = p_business and status = 'confirmed' and expense_date between p_from and p_to;
    select coalesce(jsonb_agg(jsonb_build_object('category', s.category, 'amount_kobo', s.amt) order by s.amt desc, s.category), '[]'::jsonb)
      into v_cats
      from (select category, sum(amount_kobo)::bigint as amt from public.expenses
             where business_id = p_business and status = 'confirmed' and expense_date between p_from and p_to
             group by category) s;
  end if;

  select coalesce(sum(i.line_total_kobo), 0), coalesce(sum(round(i.quantity * p.purchase_cost_kobo)), 0)
    into v_cov_rev, v_cov_cost
    from public.transactions t
    join public.transaction_items i on i.transaction_id = t.id
    join public.products p on p.id = i.product_id and p.business_id = p_business
   where t.business_id = p_business and t.status = 'confirmed'
     and t.transaction_date between p_from and p_to
     and (p_customer is null or t.customer_id = p_customer)
     and (p_product is null or i.product_id = p_product)
     and p.purchase_cost_kobo is not null;

  if v_scoped then v_notes := v_notes || '"filtered_scope"'::jsonb; end if;
  if v_pf then v_notes := v_notes || '"product_filter_limits_figures"'::jsonb; end if;
  if v_rev > 0 and v_cov_rev < v_rev then v_notes := v_notes || '"gross_profit_partial"'::jsonb; end if;
  if v_cov_rev = 0 then v_notes := v_notes || '"gross_profit_unavailable"'::jsonb; end if;
  v_notes := v_notes || '"stock_levels_are_manual"'::jsonb;

  return jsonb_build_object(
    'from', p_from, 'to', p_to,
    'filters', jsonb_build_object('customer_id', p_customer, 'product_id', p_product),
    'sales_count', v_n,
    'revenue_kobo', v_rev,
    'avg_sale_kobo', case when v_n > 0 then round(v_rev::numeric / v_n)::bigint end,
    'paid_at_sale_kobo', case when v_pf then null else v_paid end,
    'credit_given_kobo', case when v_pf then null else v_rev - v_paid end,
    'repayments_received_kobo', case when v_pf then null else v_repaid end,
    'cash_received_kobo', case when v_pf then null else v_paid + v_repaid end,
    'expenses_kobo', case when v_scoped then null else v_exp end,
    'expenses_by_category', case when v_scoped then null else v_cats end,
    'operating_result_kobo', case when v_scoped then null else v_rev - v_exp end,
    'receivables', case when v_pf then null else jsonb_build_object(
        'outstanding_kobo', v_recv, 'customers_owing', v_owing, 'as_of', v_today) end,
    'gross_profit', jsonb_build_object(
        'covered_revenue_kobo', v_cov_rev,
        'covered_cost_kobo', v_cov_cost,
        'covered_gross_profit_kobo', case when v_cov_rev > 0 then v_cov_rev - v_cov_cost end,
        'coverage_pct', case when v_rev > 0 then round(v_cov_rev::numeric * 100 / v_rev, 1) end,
        'basis', 'current_product_cost'),
    'notes', v_notes
  );
end;
$$;

-- ── time series (every bucket is returned, including empty ones) ─────────
create or replace function private.a_timeseries(
  p_business uuid, p_from date, p_to date, p_bucket text, p_customer uuid, p_product uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_today  date := private.lagos_date();
  v_pf     boolean := p_product is not null;
  v_scoped boolean := p_product is not null or p_customer is not null;
  v_rows   jsonb;
begin
  if p_bucket not in ('day', 'week', 'month') then
    perform private.invalid('Choose day, week or month.', 'invalid_bucket');
  end if;
  if p_bucket = 'day' and p_to - p_from > 400 then
    perform private.invalid('Daily view is limited to about 13 months. Use weeks or months.', 'too_many_buckets');
  end if;

  with b as (
    select distinct private.a_bucket(g::date, p_bucket) as bs
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g
  ), s as (
    select private.a_bucket(d, p_bucket) as bs, count(*) as n, sum(revenue_kobo) as rev, sum(paid_kobo) as paid
      from private.a_sale_rows(p_business, p_from, p_to, p_customer, p_product) group by 1
  ), r as (
    select private.a_bucket(payment_date, p_bucket) as bs, sum(amount_kobo) as amt
      from public.repayments
     where not v_pf and business_id = p_business and status = 'confirmed'
       and payment_date between p_from and p_to and (p_customer is null or customer_id = p_customer)
     group by 1
  ), e as (
    select private.a_bucket(expense_date, p_bucket) as bs, sum(amount_kobo) as amt
      from public.expenses
     where not v_scoped and business_id = p_business and status = 'confirmed'
       and expense_date between p_from and p_to
     group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'bucket_start', b.bs,
           'from', greatest(b.bs, p_from),
           'to', least(private.a_bucket_end(b.bs, p_bucket), p_to),
           'complete', (b.bs >= p_from and private.a_bucket_end(b.bs, p_bucket) <= p_to
                        and private.a_bucket_end(b.bs, p_bucket) < v_today),
           'sales_count', coalesce(s.n, 0),
           'revenue_kobo', coalesce(s.rev, 0),
           'paid_at_sale_kobo', case when v_pf then null else coalesce(s.paid, 0) end,
           'repayments_kobo', case when v_pf then null else coalesce(r.amt, 0) end,
           'cash_received_kobo', case when v_pf then null else coalesce(s.paid, 0) + coalesce(r.amt, 0) end,
           'expenses_kobo', case when v_scoped then null else coalesce(e.amt, 0) end
         ) order by b.bs), '[]'::jsonb)
    into v_rows
    from b left join s using (bs) left join r using (bs) left join e using (bs);

  return jsonb_build_object('bucket', p_bucket, 'from', p_from, 'to', p_to, 'as_of', v_today, 'buckets', v_rows);
end;
$$;

-- ── products ─────────────────────────────────────────────────────────────
create or replace function private.a_products(p_business uuid, p_from date, p_to date, p_customer uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_sold   jsonb;
  v_unsold jsonb;
begin
  -- Linked lines group by product; unlinked lines group by their description.
  select coalesce(jsonb_agg(to_jsonb(x) order by x.revenue_kobo desc, x.name), '[]'::jsonb) into v_sold
  from (
    select coalesce(i.product_id::text, 'd:' || lower(btrim(i.description))) as key,
           max(i.product_id::text) as product_id,
           coalesce(max(p.name), (array_agg(i.description order by i.created_at desc))[1]) as name,
           (max(i.product_id::text) is not null) as linked,
           sum(i.quantity) as quantity,
           sum(i.line_total_kobo)::bigint as revenue_kobo,
           count(distinct i.transaction_id)::integer as sales_count,
           case when sum(i.quantity) > 0 then round(sum(i.line_total_kobo)::numeric / sum(i.quantity))::bigint end as avg_unit_price_kobo,
           min(t.transaction_date) as first_sold,
           max(t.transaction_date) as last_sold,
           max(p.unit) as unit,
           max(p.quantity_in_stock) as stock,
           max(p.low_stock_threshold) as low_stock_threshold,
           max(p.purchase_cost_kobo) as cost_kobo
      from public.transactions t
      join public.transaction_items i on i.transaction_id = t.id
      left join public.products p on p.id = i.product_id and p.business_id = p_business
     where t.business_id = p_business and t.status = 'confirmed'
       and t.transaction_date between p_from and p_to
       and (p_customer is null or t.customer_id = p_customer)
     group by 1
     order by sum(i.line_total_kobo) desc, 3
     limit 100
  ) x;

  select coalesce(jsonb_agg(to_jsonb(u) order by u.name), '[]'::jsonb) into v_unsold
  from (
    select p.id::text as product_id, p.name, p.unit, p.quantity_in_stock as stock, p.purchase_cost_kobo as cost_kobo,
           (select max(t.transaction_date) from public.transaction_items i
              join public.transactions t on t.id = i.transaction_id
             where i.product_id = p.id and t.status = 'confirmed') as last_sold_ever
      from public.products p
     where p.business_id = p_business and coalesce(p.quantity_in_stock, 0) > 0
       and not exists (select 1 from public.transaction_items i
                         join public.transactions t on t.id = i.transaction_id
                        where i.product_id = p.id and t.status = 'confirmed'
                          and t.transaction_date between p_from and p_to)
     limit 100
  ) u;

  return jsonb_build_object('from', p_from, 'to', p_to, 'products', v_sold, 'unsold_in_stock', v_unsold,
                            'notes', '["unlinked_lines_grouped_by_description","stock_levels_are_manual"]'::jsonb);
end;
$$;

-- ── customers ────────────────────────────────────────────────────────────
create or replace function private.a_customers(
  p_business uuid, p_from date, p_to date, p_customer uuid, p_product uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_today date := private.lagos_date();
  v_pf    boolean := p_product is not null;
  v_rows  jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(x) order by x.bought_kobo desc, x.outstanding_kobo desc nulls last, x.name), '[]'::jsonb)
    into v_rows
  from (
    select c.id::text as customer_id, c.name,
           coalesce(s.n, 0)::integer as purchases,
           coalesce(s.rev, 0)::bigint as bought_kobo,
           case when s.n > 0 then round(s.rev::numeric / s.n)::bigint end as avg_basket_kobo,
           case when v_pf then null else coalesce(rp.amt, 0)::bigint end as repaid_kobo,
           case when v_pf then null else coalesce(o.amt, 0)::bigint end as outstanding_kobo,
           h.first_purchase, h.last_purchase,
           case when h.last_purchase is not null then v_today - h.last_purchase end as days_since_last,
           case when h.dates >= 2 then round((h.last_purchase - h.first_purchase)::numeric / (h.dates - 1), 1) end as avg_gap_days
      from public.customers c
      left join (select customer_id, count(*) n, sum(revenue_kobo) rev
                   from private.a_sale_rows(p_business, p_from, p_to, p_customer, p_product)
                  group by customer_id) s on s.customer_id = c.id
      left join (select customer_id, sum(amount_kobo) amt from public.repayments
                  where business_id = p_business and status = 'confirmed' and payment_date between p_from and p_to
                  group by customer_id) rp on rp.customer_id = c.id
      left join (select t.customer_id, sum(private.sale_outstanding(t.id)) amt from public.transactions t
                  where t.business_id = p_business and t.status = 'confirmed' and t.customer_id is not null
                  group by t.customer_id) o on o.customer_id = c.id
      left join (select customer_id, min(transaction_date) first_purchase, max(transaction_date) last_purchase,
                        count(distinct transaction_date) dates
                   from public.transactions
                  where business_id = p_business and status = 'confirmed' and customer_id is not null
                  group by customer_id) h on h.customer_id = c.id
     where c.business_id = p_business and (p_customer is null or c.id = p_customer)
     limit 300
  ) x;
  return jsonb_build_object('from', p_from, 'to', p_to, 'as_of', v_today, 'customers', v_rows,
                            'notes', '["recency_uses_all_history","outstanding_is_as_of_today"]'::jsonb);
end;
$$;

-- ── inventory ────────────────────────────────────────────────────────────
create or replace function private.a_inventory(p_business uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_today date := private.lagos_date();
  v_rows  jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(x) order by x.rank, x.name), '[]'::jsonb) into v_rows
  from (
    select p.id::text as product_id, p.name, p.unit,
           p.quantity_in_stock as stock, p.low_stock_threshold, p.purchase_cost_kobo as cost_kobo,
           p.selling_price_kobo as price_kobo,
           coalesce(s.q, 0) as sold_last_30_days,
           case when p.quantity_in_stock is null then 'unknown'
                when p.quantity_in_stock = 0 then 'out'
                when p.low_stock_threshold is not null and p.quantity_in_stock <= p.low_stock_threshold then 'low'
                else 'ok' end as status,
           case when p.quantity_in_stock is null then 3
                when p.quantity_in_stock = 0 then 0
                when p.low_stock_threshold is not null and p.quantity_in_stock <= p.low_stock_threshold then 1
                else 2 end as rank,
           case when p.quantity_in_stock is not null and coalesce(s.q, 0) > 0
                then round(p.quantity_in_stock / (s.q / 30.0), 1) end as days_of_cover
      from public.products p
      left join (select i.product_id, sum(i.quantity) q
                   from public.transaction_items i join public.transactions t on t.id = i.transaction_id
                  where t.business_id = p_business and t.status = 'confirmed' and i.product_id is not null
                    and t.transaction_date > v_today - 30
                  group by i.product_id) s on s.product_id = p.id
     where p.business_id = p_business
     limit 300
  ) x;
  return jsonb_build_object('as_of', v_today, 'window_days', 30, 'stock_source', 'manual', 'products', v_rows,
                            'notes', '["stock_levels_are_manual","sales_velocity_counts_only_product_linked_lines"]'::jsonb);
end;
$$;

-- ── drill-down: the records behind a figure ──────────────────────────────
create or replace function private.a_transactions(
  p_business uuid, p_from date, p_to date, p_kind text, p_customer uuid, p_product uuid,
  p_limit integer, p_offset integer)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_rows  jsonb;
  v_total bigint;
begin
  if p_kind not in ('all', 'sale', 'repayment', 'expense') then
    perform private.invalid('Unknown record type.', 'invalid_kind');
  end if;
  p_limit := least(greatest(coalesce(p_limit, 50), 1), 200);
  p_offset := greatest(coalesce(p_offset, 0), 0);

  with u as (
    select 'sale'::text as kind, t.id, t.reference_number as reference, t.transaction_date as d,
           t.customer_id, c.name as customer_name, t.description, sr.revenue_kobo as amount_kobo,
           private.sale_outstanding(t.id) as outstanding_kobo, t.created_at
      from private.a_sale_rows(p_business, p_from, p_to, p_customer, p_product) sr
      join public.transactions t on t.id = sr.transaction_id
      left join public.customers c on c.id = t.customer_id and c.business_id = p_business
     where p_kind in ('all', 'sale')
    union all
    select 'repayment', r.id, r.reference_number, r.payment_date, r.customer_id, c.name, null, r.amount_kobo, null, r.created_at
      from public.repayments r left join public.customers c on c.id = r.customer_id and c.business_id = p_business
     where p_product is null and p_kind in ('all', 'repayment') and r.business_id = p_business
       and r.status = 'confirmed' and r.payment_date between p_from and p_to
       and (p_customer is null or r.customer_id = p_customer)
    union all
    select 'expense', e.id, e.reference_number, e.expense_date, null, null, coalesce(e.description, e.category), e.amount_kobo, null, e.created_at
      from public.expenses e
     where p_product is null and p_customer is null and p_kind in ('all', 'expense') and e.business_id = p_business
       and e.status = 'confirmed' and e.expense_date between p_from and p_to
  ), page as (
    select * from u order by d desc, created_at desc, id limit p_limit offset p_offset
  )
  select (select count(*) from u),
         coalesce(jsonb_agg(jsonb_build_object(
           'kind', kind, 'id', id, 'reference', reference, 'date', d, 'customer_id', customer_id,
           'customer_name', customer_name, 'description', description, 'amount_kobo', amount_kobo,
           'outstanding_kobo', outstanding_kobo) order by d desc, created_at desc, id), '[]'::jsonb)
    into v_total, v_rows from page;

  return jsonb_build_object('from', p_from, 'to', p_to, 'total', v_total, 'limit', p_limit, 'offset', p_offset,
                            'amount_scope', case when p_product is null then 'whole_record' else 'product_lines' end,
                            'rows', v_rows);
end;
$$;

-- ── public read API ──────────────────────────────────────────────────────
create or replace function public.analytics_overview(
  p_business_id uuid, p_from date, p_to date, p_customer_id uuid default null, p_product_id uuid default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  perform private.require_member(p_business_id);
  perform private.a_check_range(p_from, p_to);
  return private.a_overview(p_business_id, p_from, p_to, p_customer_id, p_product_id);
end;
$$;

create or replace function public.analytics_timeseries(
  p_business_id uuid, p_from date, p_to date, p_bucket text default 'day',
  p_customer_id uuid default null, p_product_id uuid default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  perform private.require_member(p_business_id);
  perform private.a_check_range(p_from, p_to);
  return private.a_timeseries(p_business_id, p_from, p_to, p_bucket, p_customer_id, p_product_id);
end;
$$;

create or replace function public.analytics_products(
  p_business_id uuid, p_from date, p_to date, p_customer_id uuid default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  perform private.require_member(p_business_id);
  perform private.a_check_range(p_from, p_to);
  return private.a_products(p_business_id, p_from, p_to, p_customer_id);
end;
$$;

create or replace function public.analytics_customers(
  p_business_id uuid, p_from date, p_to date, p_customer_id uuid default null, p_product_id uuid default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  perform private.require_member(p_business_id);
  perform private.a_check_range(p_from, p_to);
  return private.a_customers(p_business_id, p_from, p_to, p_customer_id, p_product_id);
end;
$$;

create or replace function public.analytics_inventory(p_business_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  perform private.require_member(p_business_id);
  return private.a_inventory(p_business_id);
end;
$$;

create or replace function public.analytics_transactions(
  p_business_id uuid, p_from date, p_to date, p_kind text default 'all',
  p_customer_id uuid default null, p_product_id uuid default null,
  p_limit integer default 50, p_offset integer default 0)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  perform private.require_member(p_business_id);
  perform private.a_check_range(p_from, p_to);
  return private.a_transactions(p_business_id, p_from, p_to, p_kind, p_customer_id, p_product_id, p_limit, p_offset);
end;
$$;

-- ═════════════════════════════════════════════════════════════════════════
-- Saved analytical reports: definitions, not data.
-- ═════════════════════════════════════════════════════════════════════════
create table public.analytics_reports (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references public.businesses (id) on delete restrict,
  created_by      uuid not null references auth.users (id) on delete restrict,
  title           text not null check (char_length(btrim(title)) between 1 and 80),
  description     text check (description is null or char_length(description) <= 300),
  definition      jsonb not null check (jsonb_typeof(definition) = 'object' and pg_column_size(definition) <= 4096),
  data_source     text not null default 'ledger' check (data_source = 'ledger'),
  refresh         text not null default 'live' check (refresh in ('live', 'snapshot')),
  snapshot        jsonb check (snapshot is null or pg_column_size(snapshot) <= 200000),
  snapshot_at     timestamptz,
  idempotency_key uuid not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint analytics_reports_idem unique (business_id, idempotency_key),
  constraint analytics_reports_snapshot_pair check ((snapshot is null) = (snapshot_at is null)),
  constraint analytics_reports_snapshot_mode check (refresh = 'snapshot' or snapshot is null)
);
create index analytics_reports_business_idx on public.analytics_reports (business_id, updated_at desc);
alter table public.analytics_reports enable row level security;
create policy analytics_reports_select on public.analytics_reports for select to authenticated
  using (private.is_business_member(business_id));
-- No insert/update/delete privilege or policy: writes go through the functions below.
revoke all on public.analytics_reports from anon, authenticated;
grant select on public.analytics_reports to authenticated;

-- Normalises and validates a report definition. Anything unknown is rejected;
-- the result contains only known keys. Customer/product ids must belong to the business.
create or replace function private.a_validate_definition(p_business uuid, p_def jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_metrics_ok text[] := array['revenue','cash_received','expenses','operating_result','outstanding','sales_count','gross_profit_covered'];
  v_views_ok   text[] := array['overview','trend','products','customers','inventory','forecast','compare'];
  v_view   text;
  v_metrics jsonb;
  v_m      text;
  v_period jsonb;
  v_ptype  text;
  v_compare text;
  v_filters jsonb := '{}'::jsonb;
  v_bucket text;
  v_chart  jsonb;
  v_chart_type text;
  v_chart_metric text;
  v_fc     jsonb;
  v_out    jsonb;
  v_days   integer;
  v_cust   uuid;
  v_prod   uuid;
begin
  if p_def is null or jsonb_typeof(p_def) <> 'object' or pg_column_size(p_def) > 4096 then
    perform private.invalid('That report definition is not valid.', 'invalid_definition');
  end if;
  if exists (select 1 from jsonb_object_keys(p_def) k
              where k <> all (array['version','view','metrics','period','compare','filters','bucket','chart','forecast'])) then
    perform private.invalid('That report definition has unknown fields.', 'invalid_definition');
  end if;
  if coalesce(p_def ->> 'version', '1') <> '1' then
    perform private.invalid('Unsupported report version.', 'invalid_definition');
  end if;

  v_view := coalesce(p_def ->> 'view', 'overview');
  if v_view <> all (v_views_ok) then perform private.invalid('Unknown report view.', 'invalid_definition'); end if;

  v_metrics := coalesce(p_def -> 'metrics', '["revenue"]'::jsonb);
  if jsonb_typeof(v_metrics) <> 'array' or jsonb_array_length(v_metrics) not between 1 and 7 then
    perform private.invalid('Choose between 1 and 7 metrics.', 'invalid_definition');
  end if;
  for v_m in select jsonb_array_elements_text(v_metrics) loop
    if v_m <> all (v_metrics_ok) then perform private.invalid('Unknown metric.', 'invalid_definition'); end if;
  end loop;
  select jsonb_agg(distinct m) into v_metrics from jsonb_array_elements_text(v_metrics) m;

  v_period := coalesce(p_def -> 'period', '{"type":"rolling","days":30}'::jsonb);
  if jsonb_typeof(v_period) <> 'object' then perform private.invalid('Invalid period.', 'invalid_definition'); end if;
  v_ptype := v_period ->> 'type';
  if v_ptype = 'rolling' then
    begin v_days := (v_period ->> 'days')::integer; exception when others then v_days := null; end;
    if v_days is null or v_days not between 1 and 366 then perform private.invalid('Rolling period must be 1 to 366 days.', 'invalid_definition'); end if;
    v_period := jsonb_build_object('type', 'rolling', 'days', v_days);
  elsif v_ptype = 'calendar' then
    if (v_period ->> 'unit') not in ('week', 'month') then perform private.invalid('Calendar period must be week or month.', 'invalid_definition'); end if;
    begin v_days := coalesce((v_period ->> 'offset')::integer, 0); exception when others then v_days := null; end;
    if v_days is null or v_days not between 0 and 24 then perform private.invalid('Period offset must be 0 to 24.', 'invalid_definition'); end if;
    v_period := jsonb_build_object('type', 'calendar', 'unit', v_period ->> 'unit', 'offset', v_days);
  elsif v_ptype = 'fixed' then
    begin
      perform private.a_check_range((v_period ->> 'from')::date, (v_period ->> 'to')::date);
    exception when invalid_datetime_format or invalid_text_representation or datetime_field_overflow then
      perform private.invalid('Invalid dates.', 'invalid_definition');
    end;
    v_period := jsonb_build_object('type', 'fixed', 'from', (v_period ->> 'from')::date, 'to', (v_period ->> 'to')::date);
  else
    perform private.invalid('Unknown period type.', 'invalid_definition');
  end if;

  v_compare := p_def ->> 'compare';
  if v_compare is not null and v_compare not in ('previous_period', 'last_year') then
    perform private.invalid('Unknown comparison.', 'invalid_definition');
  end if;

  if p_def ? 'filters' then
    if jsonb_typeof(p_def -> 'filters') <> 'object'
       or exists (select 1 from jsonb_object_keys(p_def -> 'filters') k where k <> all (array['customer_id','product_id'])) then
      perform private.invalid('Invalid filters.', 'invalid_definition');
    end if;
    begin
      v_cust := nullif(p_def -> 'filters' ->> 'customer_id', '')::uuid;
      v_prod := nullif(p_def -> 'filters' ->> 'product_id', '')::uuid;
    exception when invalid_text_representation then
      perform private.invalid('Invalid filters.', 'invalid_definition');
    end;
    if v_cust is not null and not exists (select 1 from public.customers where id = v_cust and business_id = p_business) then
      perform private.invalid('That customer was not found.', 'invalid_definition');
    end if;
    if v_prod is not null and not exists (select 1 from public.products where id = v_prod and business_id = p_business) then
      perform private.invalid('That product was not found.', 'invalid_definition');
    end if;
    v_filters := jsonb_strip_nulls(jsonb_build_object('customer_id', v_cust, 'product_id', v_prod));
  end if;

  v_bucket := coalesce(p_def ->> 'bucket', 'week');
  if v_bucket not in ('day', 'week', 'month') then perform private.invalid('Unknown bucket.', 'invalid_definition'); end if;

  v_chart := coalesce(p_def -> 'chart', '{}'::jsonb);
  if jsonb_typeof(v_chart) <> 'object' then perform private.invalid('Invalid chart.', 'invalid_definition'); end if;
  v_chart_type := coalesce(v_chart ->> 'type', 'line');
  v_chart_metric := coalesce(v_chart ->> 'metric', v_metrics ->> 0);
  if v_chart_type not in ('line', 'bar', 'table') or v_chart_metric <> all (v_metrics_ok) then
    perform private.invalid('Invalid chart.', 'invalid_definition');
  end if;

  v_fc := p_def -> 'forecast';
  if v_fc is not null and jsonb_typeof(v_fc) <> 'null' then
    if jsonb_typeof(v_fc) <> 'object' or (v_fc ->> 'bucket') not in ('week', 'month') then
      perform private.invalid('Invalid forecast.', 'invalid_definition');
    end if;
    begin v_days := (v_fc ->> 'horizon')::integer; exception when others then v_days := null; end;
    if v_days is null or v_days not between 1 and 12 then perform private.invalid('Forecast horizon must be 1 to 12.', 'invalid_definition'); end if;
    v_fc := jsonb_build_object('bucket', v_fc ->> 'bucket', 'horizon', v_days);
  else
    v_fc := null;
  end if;

  v_out := jsonb_build_object('version', 1, 'view', v_view, 'metrics', v_metrics, 'period', v_period,
                              'filters', v_filters, 'bucket', v_bucket,
                              'chart', jsonb_build_object('type', v_chart_type, 'metric', v_chart_metric));
  if v_compare is not null then v_out := v_out || jsonb_build_object('compare', v_compare); end if;
  if v_fc is not null then v_out := v_out || jsonb_build_object('forecast', v_fc); end if;
  return v_out;
end;
$$;

-- Resolves the definition's period against a date (today, in Lagos).
create or replace function private.a_resolve_period(p_def jsonb, p_today date)
returns table (p_from date, p_to date) language plpgsql immutable set search_path = '' as $$
declare
  v_period jsonb := p_def -> 'period';
  v_start  date;
  v_off    integer;
begin
  if v_period ->> 'type' = 'rolling' then
    p_to := p_today; p_from := p_today - ((v_period ->> 'days')::integer - 1);
  elsif v_period ->> 'type' = 'calendar' then
    v_off := (v_period ->> 'offset')::integer;
    if v_period ->> 'unit' = 'week' then
      v_start := date_trunc('week', p_today::timestamp)::date - 7 * v_off;
      p_from := v_start; p_to := least(v_start + 6, p_today);
    else
      v_start := (date_trunc('month', p_today::timestamp) - make_interval(months => v_off))::date;
      p_from := v_start; p_to := least((v_start::timestamp + interval '1 month')::date - 1, p_today);
    end if;
  else
    p_from := (v_period ->> 'from')::date; p_to := (v_period ->> 'to')::date;
  end if;
  return next;
end;
$$;

-- Runs a (validated) definition. Used by "open report" and by snapshots.
create or replace function private.a_run(p_business uuid, p_def jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_today date := private.lagos_date();
  v_from date; v_to date; v_pf date; v_pt date;
  v_cust uuid := nullif(p_def -> 'filters' ->> 'customer_id', '')::uuid;
  v_prod uuid := nullif(p_def -> 'filters' ->> 'product_id', '')::uuid;
  v_view text := p_def ->> 'view';
  v_bucket text := p_def ->> 'bucket';
  v_out jsonb;
begin
  select p_from, p_to into v_from, v_to from private.a_resolve_period(p_def, v_today);
  perform private.a_check_range(v_from, v_to);
  v_out := jsonb_build_object('as_of', v_today, 'period', jsonb_build_object('from', v_from, 'to', v_to));
  v_out := v_out || jsonb_build_object('overview', private.a_overview(p_business, v_from, v_to, v_cust, v_prod));

  if p_def ->> 'compare' = 'previous_period' then
    v_pt := v_from - 1; v_pf := v_pt - (v_to - v_from);
  elsif p_def ->> 'compare' = 'last_year' then
    v_pf := (v_from - interval '1 year')::date; v_pt := (v_to - interval '1 year')::date;
  end if;
  if v_pf is not null then
    v_out := v_out || jsonb_build_object(
      'compare_period', jsonb_build_object('from', v_pf, 'to', v_pt),
      'compare_overview', private.a_overview(p_business, v_pf, v_pt, v_cust, v_prod));
  end if;

  if v_view in ('trend', 'forecast', 'compare', 'overview') then
    v_out := v_out || jsonb_build_object('series', private.a_timeseries(p_business, v_from, v_to, v_bucket, v_cust, v_prod));
  end if;
  if v_view = 'products' then v_out := v_out || jsonb_build_object('products', private.a_products(p_business, v_from, v_to, v_cust)); end if;
  if v_view = 'customers' then v_out := v_out || jsonb_build_object('customers', private.a_customers(p_business, v_from, v_to, v_cust, v_prod)); end if;
  if v_view = 'inventory' then v_out := v_out || jsonb_build_object('inventory', private.a_inventory(p_business)); end if;
  return v_out;
end;
$$;

create or replace function public.analytics_save_report(
  p_business_id uuid, p_idempotency_key uuid, p_title text, p_description text,
  p_definition jsonb, p_refresh text default 'live')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_member(p_business_id);
  v_def jsonb;
  v_row public.analytics_reports%rowtype;
  v_snap jsonb;
begin
  if p_idempotency_key is null then perform private.invalid('Missing request key.', 'invalid_request'); end if;
  if p_refresh not in ('live', 'snapshot') then perform private.invalid('Unknown refresh mode.', 'invalid_definition'); end if;
  perform pg_advisory_xact_lock(hashtextextended('report:' || p_business_id::text || p_idempotency_key::text, 0));

  select * into v_row from public.analytics_reports where business_id = p_business_id and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('replayed', true, 'report', to_jsonb(v_row) - 'snapshot');
  end if;

  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 80 then
    perform private.invalid('Give the report a title of up to 80 characters.', 'invalid_title');
  end if;
  if (select count(*) from public.analytics_reports where business_id = p_business_id) >= 50 then
    perform private.invalid('You have 50 saved reports. Delete one to save another.', 'report_limit');
  end if;
  v_def := private.a_validate_definition(p_business_id, p_definition);
  if p_refresh = 'snapshot' then v_snap := private.a_run(p_business_id, v_def); end if;

  insert into public.analytics_reports (business_id, created_by, title, description, definition, refresh, snapshot, snapshot_at, idempotency_key)
  values (p_business_id, v_uid, btrim(p_title), nullif(btrim(coalesce(p_description, '')), ''), v_def, p_refresh,
          v_snap, case when v_snap is not null then now() end, p_idempotency_key)
  returning * into v_row;

  perform private.log_activity(p_business_id, v_uid, 'analytics_report_saved', v_row.id::text,
          jsonb_build_object('view', v_def ->> 'view', 'refresh', p_refresh));
  return jsonb_build_object('replayed', false, 'report', to_jsonb(v_row) - 'snapshot');
end;
$$;

create or replace function public.analytics_update_report(
  p_business_id uuid, p_report_id uuid, p_title text default null, p_description text default null,
  p_refresh text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_member(p_business_id);
  v_row public.analytics_reports%rowtype;
  v_snap jsonb;
begin
  select * into v_row from public.analytics_reports where id = p_report_id and business_id = p_business_id for update;
  if not found then
    raise exception 'Report not found.' using errcode = '42501', hint = 'report_not_found';
  end if;
  if p_title is not null and char_length(btrim(p_title)) not between 1 and 80 then
    perform private.invalid('Give the report a title of up to 80 characters.', 'invalid_title');
  end if;
  if p_refresh is not null and p_refresh not in ('live', 'snapshot') then
    perform private.invalid('Unknown refresh mode.', 'invalid_definition');
  end if;
  if p_refresh = 'snapshot' then v_snap := private.a_run(p_business_id, v_row.definition); end if;

  update public.analytics_reports set
    title = coalesce(btrim(p_title), title),
    description = case when p_description is null then description else nullif(btrim(p_description), '') end,
    refresh = coalesce(p_refresh, refresh),
    snapshot = case when p_refresh = 'live' then null when p_refresh = 'snapshot' then v_snap else snapshot end,
    snapshot_at = case when p_refresh = 'live' then null when p_refresh = 'snapshot' then now() else snapshot_at end,
    updated_at = now()
  where id = p_report_id returning * into v_row;
  perform private.log_activity(p_business_id, v_uid, 'analytics_report_updated', v_row.id::text, '{}'::jsonb);
  return jsonb_build_object('report', to_jsonb(v_row) - 'snapshot');
end;
$$;

-- Re-takes the snapshot of a snapshot-mode report (computed here, never supplied by the client).
create or replace function public.analytics_refresh_snapshot(p_business_id uuid, p_report_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_member(p_business_id);
  v_row public.analytics_reports%rowtype;
begin
  select * into v_row from public.analytics_reports where id = p_report_id and business_id = p_business_id for update;
  if not found then raise exception 'Report not found.' using errcode = '42501', hint = 'report_not_found'; end if;
  if v_row.refresh <> 'snapshot' then perform private.invalid('This report is not in snapshot mode.', 'not_snapshot'); end if;
  update public.analytics_reports set snapshot = private.a_run(p_business_id, v_row.definition),
         snapshot_at = now(), updated_at = now() where id = p_report_id returning * into v_row;
  perform private.log_activity(p_business_id, v_uid, 'analytics_snapshot_refreshed', v_row.id::text, '{}'::jsonb);
  return jsonb_build_object('report', to_jsonb(v_row) - 'snapshot');
end;
$$;

create or replace function public.analytics_delete_report(p_business_id uuid, p_report_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_member(p_business_id);
  v_n integer;
begin
  delete from public.analytics_reports where id = p_report_id and business_id = p_business_id;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    perform private.log_activity(p_business_id, v_uid, 'analytics_report_deleted', p_report_id::text, '{}'::jsonb);
  end if;
  return jsonb_build_object('deleted', v_n > 0);
end;
$$;

-- Opens a saved report: live figures for live reports, the stored snapshot for snapshot reports.
create or replace function public.analytics_run_report(p_business_id uuid, p_report_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_row public.analytics_reports%rowtype;
begin
  perform private.require_member(p_business_id);
  select * into v_row from public.analytics_reports where id = p_report_id and business_id = p_business_id;
  if not found then raise exception 'Report not found.' using errcode = '42501', hint = 'report_not_found'; end if;
  return jsonb_build_object(
    'report', to_jsonb(v_row) - 'snapshot',
    'mode', v_row.refresh,
    'computed_at', case when v_row.refresh = 'snapshot' then v_row.snapshot_at else now() end,
    'results', case when v_row.refresh = 'snapshot' and v_row.snapshot is not null
                    then v_row.snapshot else private.a_run(p_business_id, v_row.definition) end);
end;
$$;

-- Lists saved reports (definitions and metadata only; snapshots are returned by analytics_run_report).
create or replace function public.analytics_list_reports(p_business_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  perform private.require_member(p_business_id);
  return coalesce((select jsonb_agg(to_jsonb(r) - 'snapshot' - 'idempotency_key' - 'created_by' order by r.updated_at desc)
                     from public.analytics_reports r where r.business_id = p_business_id), '[]'::jsonb);
end;
$$;

-- Runs an unsaved definition (used by the agent to show a result and by "preview before saving").
create or replace function public.analytics_run_definition(p_business_id uuid, p_definition jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  perform private.require_member(p_business_id);
  return private.a_run(p_business_id, private.a_validate_definition(p_business_id, p_definition));
end;
$$;

-- ── grants ───────────────────────────────────────────────────────────────
revoke all on function
  private.a_bucket(date, text), private.a_bucket_end(date, text), private.a_check_range(date, date),
  private.a_sale_rows(uuid, date, date, uuid, uuid), private.a_overview(uuid, date, date, uuid, uuid),
  private.a_timeseries(uuid, date, date, text, uuid, uuid), private.a_products(uuid, date, date, uuid),
  private.a_customers(uuid, date, date, uuid, uuid), private.a_inventory(uuid),
  private.a_transactions(uuid, date, date, text, uuid, uuid, integer, integer),
  private.a_validate_definition(uuid, jsonb), private.a_resolve_period(jsonb, date), private.a_run(uuid, jsonb)
from public;
grant execute on function
  private.a_bucket(date, text), private.a_bucket_end(date, text), private.a_check_range(date, date),
  private.a_sale_rows(uuid, date, date, uuid, uuid), private.a_overview(uuid, date, date, uuid, uuid),
  private.a_timeseries(uuid, date, date, text, uuid, uuid), private.a_products(uuid, date, date, uuid),
  private.a_customers(uuid, date, date, uuid, uuid), private.a_inventory(uuid),
  private.a_transactions(uuid, date, date, text, uuid, uuid, integer, integer),
  private.a_validate_definition(uuid, jsonb), private.a_resolve_period(jsonb, date), private.a_run(uuid, jsonb)
to authenticated;

revoke all on function
  public.analytics_overview(uuid, date, date, uuid, uuid),
  public.analytics_timeseries(uuid, date, date, text, uuid, uuid),
  public.analytics_products(uuid, date, date, uuid),
  public.analytics_customers(uuid, date, date, uuid, uuid),
  public.analytics_inventory(uuid),
  public.analytics_transactions(uuid, date, date, text, uuid, uuid, integer, integer),
  public.analytics_save_report(uuid, uuid, text, text, jsonb, text),
  public.analytics_update_report(uuid, uuid, text, text, text),
  public.analytics_refresh_snapshot(uuid, uuid),
  public.analytics_delete_report(uuid, uuid),
  public.analytics_run_report(uuid, uuid),
  public.analytics_list_reports(uuid),
  public.analytics_run_definition(uuid, jsonb)
from public, anon;
grant execute on function
  public.analytics_overview(uuid, date, date, uuid, uuid),
  public.analytics_timeseries(uuid, date, date, text, uuid, uuid),
  public.analytics_products(uuid, date, date, uuid),
  public.analytics_customers(uuid, date, date, uuid, uuid),
  public.analytics_inventory(uuid),
  public.analytics_transactions(uuid, date, date, text, uuid, uuid, integer, integer),
  public.analytics_save_report(uuid, uuid, text, text, jsonb, text),
  public.analytics_update_report(uuid, uuid, text, text, text),
  public.analytics_refresh_snapshot(uuid, uuid),
  public.analytics_delete_report(uuid, uuid),
  public.analytics_run_report(uuid, uuid),
  public.analytics_list_reports(uuid),
  public.analytics_run_definition(uuid, jsonb)
to authenticated;
