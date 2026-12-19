-- Validation finding (1.2): analytics_transactions(p_kind => NULL) silently returned zero rows, because
-- `NULL NOT IN (...)` is NULL (so the "unknown record type" check never fired) and every branch filtered on
-- `p_kind IN (...)`. A caller that omits the kind now gets all record types, the same as the declared default.
-- Replaces only the public wrapper; the private function and its validation are unchanged.
create or replace function public.analytics_transactions(
  p_business_id uuid, p_from date, p_to date, p_kind text default 'all',
  p_customer_id uuid default null, p_product_id uuid default null,
  p_limit integer default 50, p_offset integer default 0)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  perform private.require_member(p_business_id);
  perform private.a_check_range(p_from, p_to);
  return private.a_transactions(p_business_id, p_from, p_to, coalesce(p_kind, 'all'), p_customer_id, p_product_id, p_limit, p_offset);
end;
$$;
