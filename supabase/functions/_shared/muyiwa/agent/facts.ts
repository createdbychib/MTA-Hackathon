// Turns raw step results into FACTS: the only figures the agent may state. Pure and deterministic.
// Every number here comes from the database (or from arithmetic on those numbers); the model's wording is
// checked against this object (groundNarrative) and discarded if it quotes anything else.
import type { Customers, Inventory, Overview, Products, Series } from "../analytics/types.ts";
import { categoryChanges, delta, periodLengthDays, type Delta } from "../analytics/compare.ts";
import { forecast, type ForecastRefusal, type ForecastResult } from "../analytics/forecast.ts";
import type { AnalysisSpec, DateRange } from "./analysis.ts";

export const INACTIVE_AFTER_DAYS = 30;

/** A money comparison. Keys end in _kobo so the guard and the model-facing conversion treat them as money. */
export type MoneyDelta = { current_kobo: number; previous_kobo: number; change_kobo: number; change_pct: number | null; direction: Delta["direction"] };
export type CategoryDelta = MoneyDelta & { category: string; share_of_increase_pct: number | null };
const moneyDelta = (d: Delta): MoneyDelta => ({ current_kobo: d.current, previous_kobo: d.previous, change_kobo: d.change, change_pct: d.change_pct, direction: d.direction });

export type Facts = {
  kind: AnalysisSpec["kind"];
  period: DateRange;
  /** Length of the period in days, so "in the last 30 days" is a grounded figure. */
  period_days: number;
  compare: DateRange | null;
  notes: string[];
  summary?: { sales_count: number; revenue_kobo: number; cash_received_kobo: number | null; expenses_kobo: number | null; operating_result_kobo: number | null; outstanding_kobo: number | null };
  comparison?: { revenue: MoneyDelta; expenses: MoneyDelta | null; operating_result: MoneyDelta | null; sales_count: Delta };
  categories?: CategoryDelta[];
  debtors?: { total_kobo: number; count: number; rows: { name: string; outstanding_kobo: number }[] };
  inactive?: { count: number; threshold_days: number; rows: { name: string; days_since_last: number; outstanding_kobo: number | null }[] };
  restock?: { out: string[]; low: { name: string; stock: number; unit: string | null }[]; unknown_count: number };
  forecast?: { ok: true; bucket: "week" | "month"; method: string; confidence: "low" | "moderate"; weeks_of_history: number; next: { point_kobo: number; low_kobo: number; high_kobo: number }; horizon: { start: string; point_kobo: number; low_kobo: number; high_kobo: number }[]; mae_kobo: number; in_progress_actual_kobo: number | null; trend_warning: boolean }
    | { ok: false; reason: "insufficient_history" | "no_activity"; have: number; need: number };
  advice?: { asked_for: string | null; match: null | { name: string; unit: string | null; stock: number | null; status: string; sold_last_30_days: number; days_of_cover: number | null; revenue_30d_kobo: number | null }; others_low: string[] };
  topic?: string | null;
};

export type StepResults = Partial<{ overview: Overview; overview_compare: Overview; customers: Customers; inventory: Inventory; products: Products; series: Series }>;

const cats = (o: Overview) => o.expenses_by_category ?? [];
const summaryOf = (o: Overview): NonNullable<Facts["summary"]> => ({
  sales_count: o.sales_count, revenue_kobo: o.revenue_kobo, cash_received_kobo: o.cash_received_kobo, expenses_kobo: o.expenses_kobo,
  operating_result_kobo: o.operating_result_kobo, outstanding_kobo: o.receivables?.outstanding_kobo ?? null,
});
const uniq = (a: string[]) => [...new Set(a)];

export function buildFacts(spec: AnalysisSpec, range: DateRange, compare: DateRange | null, r: StepResults, asOf: string): Facts {
  const f: Facts = { kind: spec.kind, period: range, period_days: periodLengthDays(range.from, range.to), compare, notes: [] };
  const o = r.overview, c = r.overview_compare;
  switch (spec.kind) {
    case "period_summary":
    case "period_compare":
    case "expense_change":
    case "business_impact": {
      if (!o) throw new Error("missing overview");
      f.summary = summaryOf(o);
      f.notes.push(...o.notes);
      if (c) {
        f.comparison = {
          revenue: moneyDelta(delta(o.revenue_kobo, c.revenue_kobo)),
          expenses: o.expenses_kobo !== null && c.expenses_kobo !== null ? moneyDelta(delta(o.expenses_kobo, c.expenses_kobo)) : null,
          operating_result: o.operating_result_kobo !== null && c.operating_result_kobo !== null ? moneyDelta(delta(o.operating_result_kobo, c.operating_result_kobo)) : null,
          sales_count: delta(o.sales_count, c.sales_count),
        };
        if (spec.kind === "expense_change" || spec.kind === "business_impact") f.categories = categoryChanges(cats(o), cats(c)).slice(0, 4).map((x) => ({ category: x.category, ...moneyDelta({ current: x.current, previous: x.previous, change: x.change, change_pct: x.change_pct, direction: x.change === 0 ? "flat" : x.change > 0 ? (x.previous === 0 ? "new" : "up") : "down" }), share_of_increase_pct: x.share_of_increase_pct }));
      }
      if (spec.kind === "business_impact") f.topic = spec.topic;
      break;
    }
    case "day_review": {
      if (!o) throw new Error("missing overview");
      f.summary = summaryOf(o);
      f.notes.push(...o.notes);
      const rows = (r.customers?.customers ?? []).filter((x) => (x.outstanding_kobo ?? 0) > 0).sort((a, b) => (b.outstanding_kobo ?? 0) - (a.outstanding_kobo ?? 0));
      f.debtors = { total_kobo: rows.reduce((s, x) => s + (x.outstanding_kobo ?? 0), 0), count: rows.length, rows: rows.slice(0, 3).map((x) => ({ name: x.name, outstanding_kobo: x.outstanding_kobo ?? 0 })) };
      const inv = r.inventory;
      if (inv) {
        // The product the trader named; otherwise the stocked product that is lowest (out/low first, then least cover).
        const q = spec.product?.toLowerCase() ?? null;
        const named = q ? inv.products.find((p) => p.name.toLowerCase() === q) ?? inv.products.find((p) => p.name.toLowerCase().includes(q) || q.includes(p.name.toLowerCase())) : null;
        const lowest = [...inv.products].filter((p) => p.status === "low" || p.status === "out").sort((a, b) => (a.days_of_cover ?? 1e9) - (b.days_of_cover ?? 1e9))[0] ?? null;
        const hit = named ?? lowest;
        f.advice = {
          asked_for: spec.product,
          match: hit ? { name: hit.name, unit: hit.unit, stock: hit.stock, status: hit.status, sold_last_30_days: hit.sold_last_30_days, days_of_cover: hit.days_of_cover, revenue_30d_kobo: null } : null,
          others_low: inv.products.filter((p) => (p.status === "low" || p.status === "out") && p.product_id !== hit?.product_id).map((p) => p.name).slice(0, 6),
        };
        f.notes.push("stock_is_manual");
      }
      break;
    }
    case "top_debtors": {
      const rows = (r.customers?.customers ?? []).filter((x) => (x.outstanding_kobo ?? 0) > 0).sort((a, b) => (b.outstanding_kobo ?? 0) - (a.outstanding_kobo ?? 0));
      f.debtors = { total_kobo: rows.reduce((s, x) => s + (x.outstanding_kobo ?? 0), 0), count: rows.length, rows: rows.slice(0, 5).map((x) => ({ name: x.name, outstanding_kobo: x.outstanding_kobo ?? 0 })) };
      break;
    }
    case "inactive_customers": {
      const rows = (r.customers?.customers ?? [])
        .filter((x) => x.days_since_last !== null && x.days_since_last > INACTIVE_AFTER_DAYS)
        .sort((a, b) => (b.days_since_last ?? 0) - (a.days_since_last ?? 0));
      f.inactive = { count: rows.length, threshold_days: INACTIVE_AFTER_DAYS, rows: rows.slice(0, 5).map((x) => ({ name: x.name, days_since_last: x.days_since_last ?? 0, outstanding_kobo: x.outstanding_kobo })) };
      f.notes.push("recency_uses_all_history");
      break;
    }
    case "restock_list": {
      const inv = r.inventory;
      if (!inv) throw new Error("missing inventory");
      f.restock = {
        out: inv.products.filter((p) => p.status === "out").map((p) => p.name).slice(0, 10),
        low: inv.products.filter((p) => p.status === "low").slice(0, 10).map((p) => ({ name: p.name, stock: p.stock ?? 0, unit: p.unit })),
        unknown_count: inv.products.filter((p) => p.status === "unknown").length,
      };
      f.notes.push("stock_is_manual");
      break;
    }
    case "restock_advice": {
      const inv = r.inventory;
      if (!inv) throw new Error("missing inventory");
      const q = spec.product?.toLowerCase() ?? null;
      const hit = q ? inv.products.find((p) => p.name.toLowerCase() === q) ?? inv.products.find((p) => p.name.toLowerCase().includes(q) || q.includes(p.name.toLowerCase())) : null;
      const sold = hit ? (r.products?.products ?? []).find((p) => p.product_id === hit.product_id) : null;
      f.advice = {
        asked_for: spec.product,
        match: hit ? { name: hit.name, unit: hit.unit, stock: hit.stock, status: hit.status, sold_last_30_days: hit.sold_last_30_days, days_of_cover: hit.days_of_cover, revenue_30d_kobo: sold?.revenue_kobo ?? null } : null,
        others_low: inv.products.filter((p) => (p.status === "low" || p.status === "out") && p.product_id !== hit?.product_id).map((p) => p.name).slice(0, 6),
      };
      f.notes.push("stock_is_manual");
      break;
    }
    case "forecast": {
      const s = r.series;
      if (!s) throw new Error("missing series");
      const res: ForecastResult | ForecastRefusal = forecast(s.buckets.map((b) => ({ start: b.bucket_start, value: b.revenue_kobo, complete: b.complete })), { bucket: "week", horizon: spec.horizon ?? 4, asOf });
      f.forecast = res.ok
        ? {
            ok: true, bucket: res.bucket, method: res.method, confidence: res.confidence, weeks_of_history: res.history.length,
            next: { point_kobo: res.forecast[0].point, low_kobo: res.forecast[0].low, high_kobo: res.forecast[0].high },
            horizon: res.forecast.map((x) => ({ start: x.start, point_kobo: x.point, low_kobo: x.low, high_kobo: x.high })),
            mae_kobo: res.backtest.mae, in_progress_actual_kobo: res.in_progress?.actual_so_far ?? null, trend_warning: res.trend_warning,
          }
        : { ok: false, reason: res.reason, have: res.have, need: res.need };
      break;
    }
  }
  f.notes = uniq(f.notes);
  return f;
}
