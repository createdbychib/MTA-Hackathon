// What "keep tracking this" would save: a report DEFINITION (never figures). The database validates it again.
import type { ReportDefinition, ReportPeriod } from "../analytics/types.ts";
import type { AnalysisSpec, PeriodPreset } from "./analysis.ts";

const PERIOD: Record<PeriodPreset, ReportPeriod | null> = {
  today: { type: "rolling", days: 1 },
  yesterday: null, // a moving "yesterday" is not a useful saved report
  this_week: { type: "calendar", unit: "week", offset: 0 },
  last_week: { type: "calendar", unit: "week", offset: 1 },
  this_month: { type: "calendar", unit: "month", offset: 0 },
  last_month: { type: "calendar", unit: "month", offset: 1 },
  last_7_days: { type: "rolling", days: 7 },
  last_30_days: { type: "rolling", days: 30 },
  last_90_days: { type: "rolling", days: 90 },
};

export type WorkspaceView = "overview" | "trend" | "products" | "customers" | "inventory" | "forecast";
export const VIEW_FOR: Record<AnalysisSpec["kind"], WorkspaceView> = {
  period_summary: "overview", period_compare: "overview", expense_change: "overview", business_impact: "overview",
  top_debtors: "customers", inactive_customers: "customers", restock_list: "inventory", restock_advice: "inventory", forecast: "forecast", day_review: "overview",
};

export function definitionFor(spec: AnalysisSpec): ReportDefinition | null {
  const period = PERIOD[spec.period];
  if (!period) return null;
  const view = VIEW_FOR[spec.kind];
  const base: ReportDefinition = {
    version: 1, view, metrics: ["revenue", "expenses", "operating_result"], period, filters: {}, bucket: "week",
    chart: { type: "line", metric: "revenue" },
  };
  if (spec.compare && view === "overview") base.compare = spec.compare;
  if (view === "forecast") return { ...base, period: { type: "rolling", days: 210 }, metrics: ["revenue"], forecast: { bucket: "week", horizon: spec.horizon ?? 4 } };
  if (view === "customers") return { ...base, metrics: ["outstanding", "revenue"] };
  if (view === "inventory") return { ...base, metrics: ["revenue"] };
  return base;
}
