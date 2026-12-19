// Browser-side analytics reads. Every call is a database function running with the trader's own session:
// RLS and membership checks apply, and all aggregation happens in PostgreSQL (nothing is downloaded and summed here).
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { Json } from "@/types/database";
import type {
  Customers, Inventory, Overview, Products, ReportDefinition, RunResult, SavedReport, Series, Transactions,
} from "../../../supabase/functions/_shared/muyiwa/analytics/types";
import { GENERIC_LOAD_ERROR } from "./load-status";
import type { Bucket } from "./ranges";

export class AnalyticsError extends Error {
  constructor(message: string, readonly hint: string | null = null) {
    super(message);
  }
}

const FRIENDLY: Record<string, string> = {
  invalid_range: "Choose a valid date range.",
  range_too_long: "Choose a range of three years or less.",
  too_many_buckets: "That range is too long for a daily view. Use weeks or months.",
  forbidden: "You don't have access to this business.",
  report_limit: "You have 50 saved reports. Delete one to save another.",
  invalid_definition: "That report can't be saved as it is.",
};

type Scope = { businessId: string; customerId?: string | null; productId?: string | null };

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new AnalyticsError("Sign-in isn't set up yet.");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.rpc as any)(fn, args);
  if (error) {
    const hint = (error.hint as string | null) ?? null;
    throw new AnalyticsError((hint && FRIENDLY[hint]) || GENERIC_LOAD_ERROR, hint);
  }
  return data as T;
}

export const overview = (s: Scope, from: string, to: string) =>
  call<Overview>("analytics_overview", { p_business_id: s.businessId, p_from: from, p_to: to, p_customer_id: s.customerId ?? null, p_product_id: s.productId ?? null });
export const timeseries = (s: Scope, from: string, to: string, bucket: Bucket) =>
  call<Series>("analytics_timeseries", { p_business_id: s.businessId, p_from: from, p_to: to, p_bucket: bucket, p_customer_id: s.customerId ?? null, p_product_id: s.productId ?? null });
export const products = (s: Scope, from: string, to: string) =>
  call<Products>("analytics_products", { p_business_id: s.businessId, p_from: from, p_to: to, p_customer_id: s.customerId ?? null });
export const customers = (s: Scope, from: string, to: string) =>
  call<Customers>("analytics_customers", { p_business_id: s.businessId, p_from: from, p_to: to, p_customer_id: s.customerId ?? null, p_product_id: s.productId ?? null });
export const inventory = (businessId: string) => call<Inventory>("analytics_inventory", { p_business_id: businessId });
export const transactions = (s: Scope, from: string, to: string, kind: "all" | "sale" | "repayment" | "expense", limit = 50, offset = 0) =>
  call<Transactions>("analytics_transactions", { p_business_id: s.businessId, p_from: from, p_to: to, p_kind: kind, p_customer_id: s.customerId ?? null, p_product_id: s.productId ?? null, p_limit: limit, p_offset: offset });

export const listReports = (businessId: string) => call<SavedReport[]>("analytics_list_reports", { p_business_id: businessId });
export const runReport = (businessId: string, id: string) =>
  call<{ report: SavedReport; mode: "live" | "snapshot"; computed_at: string; results: RunResult }>("analytics_run_report", { p_business_id: businessId, p_report_id: id });
export const saveReport = (businessId: string, key: string, title: string, description: string, def: ReportDefinition, refresh: "live" | "snapshot") =>
  call<{ replayed: boolean; report: SavedReport }>("analytics_save_report", {
    p_business_id: businessId, p_idempotency_key: key, p_title: title, p_description: description || null, p_definition: def as unknown as Json, p_refresh: refresh,
  });
export const updateReport = (businessId: string, id: string, patch: { title?: string; description?: string; refresh?: "live" | "snapshot" }) =>
  call<{ report: SavedReport }>("analytics_update_report", { p_business_id: businessId, p_report_id: id, p_title: patch.title ?? null, p_description: patch.description ?? null, p_refresh: patch.refresh ?? null });
export const refreshSnapshot = (businessId: string, id: string) => call<{ report: SavedReport }>("analytics_refresh_snapshot", { p_business_id: businessId, p_report_id: id });
export const deleteReport = (businessId: string, id: string) => call<{ deleted: boolean }>("analytics_delete_report", { p_business_id: businessId, p_report_id: id });
