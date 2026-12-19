// Deterministic planning: the model chose a `kind` and a period preset; this turns that into explicit tool
// steps. A step names an allow-listed read-only database function. Arguments are built here, never by the model.
import type { AllowedRpc } from "../types.ts";
import { addDays, compareRange, resolvePreset, type AnalysisKind, type AnalysisSpec, type DateRange } from "./analysis.ts";

export type StepId = "overview" | "overview_compare" | "customers" | "inventory" | "products" | "series";
/** Progress wording is chosen by the app from this code; the server never sends sentences. */
export type Step = { id: StepId; rpc: AllowedRpc; args: Record<string, unknown> };
export type PlannedTask = { range: DateRange; compare: DateRange | null; steps: Step[] };

export const MAX_STEPS = 4;

export function planSteps(spec: AnalysisSpec, businessId: string, today: string): PlannedTask {
  const range = resolvePreset(spec.period, today);
  const b = { p_business_id: businessId };
  const overview = (id: "overview" | "overview_compare", r: DateRange): Step => ({
    id, rpc: "analytics_overview", args: { ...b, p_from: r.from, p_to: r.to, p_customer_id: null, p_product_id: null },
  });
  const need: Record<AnalysisKind, () => { compare: DateRange | null; steps: Step[] }> = {
    period_summary: () => {
      const cmp = spec.compare ? compareRange(range, spec.compare) : null;
      return { compare: cmp, steps: [overview("overview", range), ...(cmp ? [overview("overview_compare", cmp)] : [])] };
    },
    period_compare: () => {
      const cmp = compareRange(range, spec.compare ?? "previous_period");
      return { compare: cmp, steps: [overview("overview", range), overview("overview_compare", cmp)] };
    },
    expense_change: () => {
      const cmp = compareRange(range, spec.compare ?? "previous_period");
      return { compare: cmp, steps: [overview("overview", range), overview("overview_compare", cmp)] };
    },
    business_impact: () => {
      const cmp = compareRange(range, "previous_period");
      return { compare: cmp, steps: [overview("overview", range), overview("overview_compare", cmp)] };
    },
    top_debtors: () => ({ compare: null, steps: [{ id: "customers", rpc: "analytics_customers", args: { ...b, p_from: range.from, p_to: range.to, p_customer_id: null, p_product_id: null } }] }),
    inactive_customers: () => ({ compare: null, steps: [{ id: "customers", rpc: "analytics_customers", args: { ...b, p_from: range.from, p_to: range.to, p_customer_id: null, p_product_id: null } }] }),
    restock_list: () => ({ compare: null, steps: [{ id: "inventory", rpc: "analytics_inventory", args: { ...b } }] }),
    restock_advice: () => ({
      compare: null,
      steps: [
        { id: "inventory", rpc: "analytics_inventory", args: { ...b } },
        { id: "products", rpc: "analytics_products", args: { ...b, p_from: range.from, p_to: range.to, p_customer_id: null } },
      ],
    }),
    // One chained review: how the period went, who owes most, and whether stock covers what is coming.
    // Three read-only steps; each later part of the answer is built from facts, never from the model.
    day_review: () => ({
      compare: null,
      steps: [
        overview("overview", range),
        { id: "customers", rpc: "analytics_customers", args: { ...b, p_from: range.from, p_to: range.to, p_customer_id: null, p_product_id: null } },
        { id: "inventory", rpc: "analytics_inventory", args: { ...b } },
      ],
    }),
    forecast: () => {
      // 30 weekly buckets ending today; the forecaster trims leading empty weeks and drops the in-progress one.
      const from = addDays(today, -7 * 30);
      return { compare: null, steps: [{ id: "series", rpc: "analytics_timeseries", args: { ...b, p_from: from, p_to: today, p_bucket: "week", p_customer_id: null, p_product_id: null } }] };
    },
  };
  const { compare, steps } = need[spec.kind]();
  if (steps.length > MAX_STEPS) throw new Error("plan too long");
  return { range, compare, steps };
}
