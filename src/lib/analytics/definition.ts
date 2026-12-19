// The workspace's view state ⇄ a saved report definition. The database validates definitions again.
import type { ReportDefinition, ReportMetric, ReportPeriod, ReportView } from "../../../supabase/functions/_shared/muyiwa/analytics/types";
import { type Bucket, type CompareMode } from "./ranges.ts";

export type ViewState = {
  period: ReportPeriod;
  compare: CompareMode;
  customerId: string | null;
  productId: string | null;
  bucket: Bucket | "auto";
};

export const DEFAULT_STATE: ViewState = { period: { type: "rolling", days: 30 }, compare: "none", customerId: null, productId: null, bucket: "auto" };

const DEFAULT_METRICS: Record<ReportView, ReportMetric[]> = {
  overview: ["revenue", "cash_received", "expenses", "operating_result", "outstanding"],
  trend: ["revenue", "expenses"],
  compare: ["revenue", "expenses"],
  products: ["revenue"],
  customers: ["revenue", "outstanding"],
  inventory: ["sales_count"],
  forecast: ["revenue"],
};

export function toDefinition(s: ViewState, view: ReportView, bucket: Bucket, metrics?: ReportMetric[], forecast?: { bucket: "week" | "month"; horizon: number }): ReportDefinition {
  const m = metrics ?? DEFAULT_METRICS[view];
  const def: ReportDefinition = {
    version: 1,
    view,
    metrics: m,
    period: s.period,
    filters: { ...(s.customerId ? { customer_id: s.customerId } : {}), ...(s.productId ? { product_id: s.productId } : {}) },
    bucket,
    chart: { type: view === "products" || view === "customers" ? "table" : "line", metric: m[0] },
  };
  if (s.compare !== "none") def.compare = s.compare;
  if (forecast) def.forecast = forecast;
  return def;
}

export function fromDefinition(d: ReportDefinition): ViewState {
  return {
    period: d.period,
    compare: d.compare ?? "none",
    customerId: d.filters.customer_id ?? null,
    productId: d.filters.product_id ?? null,
    bucket: d.bucket,
  };
}

/** Plain-English notes the database attaches to figures (codes → words). */
export const NOTE_TEXT: Record<string, string> = {
  filtered_scope: "Filters are on: some figures can't be split by customer or product and are shown as “—”.",
  product_filter_limits_figures: "With a product selected, only that product's sale lines are counted. Cash received, expenses and debts can't be attributed to a product.",
  gross_profit_partial: "Gross profit covers only sales of products with a recorded cost, at today's cost. It is not extended to the rest.",
  gross_profit_unavailable: "No sales in this period are linked to a product with a recorded cost, so gross profit can't be calculated.",
  stock_levels_are_manual: "Stock levels are the numbers you entered. Sales don't reduce them automatically.",
  unlinked_lines_grouped_by_description: "Sale lines not linked to a product are grouped by what was typed.",
  recency_uses_all_history: "“Last purchase” and “days between purchases” use all of a customer's history, not just this period.",
  outstanding_is_as_of_today: "Outstanding debt is as of today, not the end of the period.",
  sales_velocity_counts_only_product_linked_lines: "Days of cover uses only sales linked to a product.",
};
