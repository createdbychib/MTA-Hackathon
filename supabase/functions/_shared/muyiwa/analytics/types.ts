// Shapes returned by the analytics SQL functions (migration 12). Money is integer kobo.
// `null` means "cannot be attributed under the current filters", never "zero".

export type Filters = { customer_id: string | null; product_id: string | null };

export type Overview = {
  from: string;
  to: string;
  filters: Filters;
  sales_count: number;
  revenue_kobo: number;
  avg_sale_kobo: number | null;
  paid_at_sale_kobo: number | null;
  credit_given_kobo: number | null;
  repayments_received_kobo: number | null;
  cash_received_kobo: number | null;
  expenses_kobo: number | null;
  expenses_by_category: { category: string; amount_kobo: number }[] | null;
  operating_result_kobo: number | null;
  receivables: { outstanding_kobo: number; customers_owing: number; as_of: string } | null;
  gross_profit: {
    covered_revenue_kobo: number;
    covered_cost_kobo: number;
    covered_gross_profit_kobo: number | null;
    coverage_pct: number | null;
    basis: "current_product_cost";
  };
  notes: string[];
};

export type Bucket = {
  bucket_start: string;
  from: string;
  to: string;
  complete: boolean;
  sales_count: number;
  revenue_kobo: number;
  paid_at_sale_kobo: number | null;
  repayments_kobo: number | null;
  cash_received_kobo: number | null;
  expenses_kobo: number | null;
};
export type Series = { bucket: "day" | "week" | "month"; from: string; to: string; as_of: string; buckets: Bucket[] };

export type ProductRow = {
  key: string;
  product_id: string | null;
  name: string;
  linked: boolean;
  quantity: number;
  revenue_kobo: number;
  sales_count: number;
  avg_unit_price_kobo: number | null;
  first_sold: string;
  last_sold: string;
  unit: string | null;
  stock: number | null;
  low_stock_threshold: number | null;
  cost_kobo: number | null;
};
export type Products = {
  from: string;
  to: string;
  products: ProductRow[];
  unsold_in_stock: { product_id: string; name: string; unit: string | null; stock: number; cost_kobo: number | null; last_sold_ever: string | null }[];
  notes: string[];
};

export type CustomerStat = {
  customer_id: string;
  name: string;
  purchases: number;
  bought_kobo: number;
  avg_basket_kobo: number | null;
  repaid_kobo: number | null;
  outstanding_kobo: number | null;
  first_purchase: string | null;
  last_purchase: string | null;
  days_since_last: number | null;
  avg_gap_days: number | null;
};
export type Customers = { from: string; to: string; as_of: string; customers: CustomerStat[]; notes: string[] };

export type InventoryRow = {
  product_id: string;
  name: string;
  unit: string | null;
  stock: number | null;
  low_stock_threshold: number | null;
  cost_kobo: number | null;
  price_kobo: number | null;
  sold_last_30_days: number;
  status: "out" | "low" | "ok" | "unknown";
  days_of_cover: number | null;
};
export type Inventory = { as_of: string; window_days: number; stock_source: "manual"; products: InventoryRow[]; notes: string[] };

export type TxRow = {
  kind: "sale" | "repayment" | "expense";
  id: string;
  reference: string | null;
  date: string;
  customer_id: string | null;
  customer_name: string | null;
  description: string | null;
  amount_kobo: number;
  outstanding_kobo: number | null;
};
export type Transactions = { from: string; to: string; total: number; limit: number; offset: number; amount_scope: "whole_record" | "product_lines"; rows: TxRow[] };

// ── Report definitions (validated again by the database) ────────────────
export const REPORT_METRICS = ["revenue", "cash_received", "expenses", "operating_result", "outstanding", "sales_count", "gross_profit_covered"] as const;
export type ReportMetric = (typeof REPORT_METRICS)[number];
export type ReportView = "overview" | "trend" | "products" | "customers" | "inventory" | "forecast" | "compare";
export type ReportPeriod =
  | { type: "rolling"; days: number }
  | { type: "calendar"; unit: "week" | "month"; offset: number }
  | { type: "fixed"; from: string; to: string };
export type ReportDefinition = {
  version: 1;
  view: ReportView;
  metrics: ReportMetric[];
  period: ReportPeriod;
  compare?: "previous_period" | "last_year";
  filters: { customer_id?: string; product_id?: string };
  bucket: "day" | "week" | "month";
  chart: { type: "line" | "bar" | "table"; metric: ReportMetric };
  forecast?: { bucket: "week" | "month"; horizon: number };
};

export type RunResult = {
  as_of: string;
  period: { from: string; to: string };
  overview: Overview;
  compare_period?: { from: string; to: string };
  compare_overview?: Overview;
  series?: Series;
  products?: Products;
  customers?: Customers;
  inventory?: Inventory;
};
export type SavedReport = {
  id: string;
  business_id: string;
  title: string;
  description: string | null;
  definition: ReportDefinition;
  refresh: "live" | "snapshot";
  snapshot_at: string | null;
  created_at: string;
  updated_at: string;
};
