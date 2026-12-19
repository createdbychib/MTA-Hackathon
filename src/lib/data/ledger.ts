import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { asResult, type CustomerBalance, type FinancialSummary } from "@/lib/ledger/shared";
import type { Database, HistoryRow } from "@/types/database";

export type CustomerBalanceRow = Database["public"]["Functions"]["get_customer_balances"]["Returns"][number];
type Loaded<T> = { ok: true; data: T } | { ok: false; message: string };

const LOAD_ERROR = "We couldn't load your records. Please refresh to try again.";

/** All reads run with the user's session: RLS + in-function membership checks apply. */
export async function loadHistory(
  businessId: string,
  kind: "sale" | "repayment" | "expense" | "all",
  opts: { customerId?: string; limit?: number } = {},
): Promise<Loaded<HistoryRow[]>> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false, message: LOAD_ERROR };
  const { data, error } = await supabase.rpc("get_transaction_history", {
    p_business_id: businessId,
    p_kind: kind,
    p_customer_id: opts.customerId ?? null,
    p_limit: opts.limit ?? 100,
  });
  return error ? { ok: false, message: LOAD_ERROR } : { ok: true, data: data ?? [] };
}

export async function loadCustomerBalances(businessId: string): Promise<Loaded<CustomerBalanceRow[]>> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false, message: LOAD_ERROR };
  const { data, error } = await supabase.rpc("get_customer_balances", { p_business_id: businessId });
  return error ? { ok: false, message: LOAD_ERROR } : { ok: true, data: data ?? [] };
}

export async function loadCustomerBalance(
  businessId: string,
  customerId: string,
): Promise<Loaded<CustomerBalance> | { ok: false; notFound: true; message: string }> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false, message: LOAD_ERROR };
  const { data, error } = await supabase.rpc("get_customer_balance", {
    p_business_id: businessId,
    p_customer_id: customerId,
  });
  if (error) {
    if (error.hint === "customer_not_found" || error.code === "22P02") {
      return { ok: false, notFound: true, message: "Customer not found." };
    }
    return { ok: false, message: LOAD_ERROR };
  }
  return { ok: true, data: asResult<CustomerBalance>(data, "customer_id") };
}

export async function loadSummary(businessId: string): Promise<Loaded<FinancialSummary>> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false, message: LOAD_ERROR };
  const { data, error } = await supabase.rpc("get_business_financial_summary", { p_business_id: businessId });
  return error ? { ok: false, message: LOAD_ERROR } : { ok: true, data: asResult<FinancialSummary>(data, "today") };
}

export async function loadProductsForSale(businessId: string) {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return [];
  const { data } = await supabase
    .from("products")
    .select("id, name, unit, selling_price_kobo")
    .eq("business_id", businessId)
    .order("name")
    .limit(500);
  return data ?? [];
}
