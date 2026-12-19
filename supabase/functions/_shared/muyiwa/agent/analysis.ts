// What the model may ask for, and nothing else. Gemini picks a `kind` and a period PRESET from fixed lists;
// it never supplies SQL, dates, tool names or arguments. Code expands the choice into steps (steps.ts).

export const ANALYSIS_KINDS = [
  "period_summary", // how did I do (today / this week / this month ...)
  "period_compare", // this period vs the previous one (or the same dates last year)
  "top_debtors", // who owes me most
  "restock_list", // what is out of stock or running low
  "expense_change", // why did my expenses go up / down
  "inactive_customers", // who has stopped buying
  "forecast", // what will I sell next week / month
  "business_impact", // a general development (inflation, fuel price...) -> what it means for THIS shop
  "restock_advice", // should I restock X now
  "day_review", // chained: how the period went → who owes most → does the stock of a product cover what is coming
] as const;
export type AnalysisKind = (typeof ANALYSIS_KINDS)[number];

export const PERIOD_PRESETS = ["today", "yesterday", "this_week", "last_week", "this_month", "last_month", "last_7_days", "last_30_days", "last_90_days"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export const COMPARE_MODES = ["previous_period", "last_year"] as const;
export type CompareMode = (typeof COMPARE_MODES)[number];

/** Whether the request names another task already running (decided by the model only when one exists). */
export const TASK_RELATIONS = ["new", "modify", "queue"] as const;
export type TaskRelation = (typeof TASK_RELATIONS)[number];

export type AnalysisSpec = {
  kind: AnalysisKind;
  period: PeriodPreset;
  compare: CompareMode | null;
  /** Forecast length in weeks (forecast only), 1-12. */
  horizon: number | null;
  /** The product the trader asked about, in their own words (restock_advice), or null. Matched against the trader's own products by code. */
  product: string | null;
  /** The outside development the trader asked about (business_impact), in their own words, or null. Treated as data. */
  topic: string | null;
  relation: TaskRelation;
};

export const DEFAULT_PERIOD: Record<AnalysisKind, PeriodPreset> = {
  period_summary: "today", period_compare: "this_week", top_debtors: "last_30_days", restock_list: "last_30_days",
  expense_change: "this_month", inactive_customers: "last_90_days", forecast: "last_90_days",
  business_impact: "last_30_days", restock_advice: "last_30_days", day_review: "yesterday",
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

/** Strict validation of the model's `analysis` block. Anything unknown is rejected (null), never guessed. */
export function validateAnalysis(raw: unknown): AnalysisSpec | null {
  if (!isObj(raw)) return null;
  const kind = (ANALYSIS_KINDS as readonly string[]).includes(raw.kind as string) ? (raw.kind as AnalysisKind) : null;
  if (!kind) return null;
  const period = (PERIOD_PRESETS as readonly string[]).includes(raw.period as string) ? (raw.period as PeriodPreset) : DEFAULT_PERIOD[kind];
  const compare = (COMPARE_MODES as readonly string[]).includes(raw.compare as string) ? (raw.compare as CompareMode) : null;
  const h = typeof raw.horizon === "number" && Number.isFinite(raw.horizon) ? Math.min(Math.max(Math.round(raw.horizon), 1), 12) : null;
  const relation = (TASK_RELATIONS as readonly string[]).includes(raw.relation as string) ? (raw.relation as TaskRelation) : "new";
  return {
    kind, period,
    compare: kind === "period_compare" ? (compare ?? "previous_period") : compare,
    horizon: kind === "forecast" ? (h ?? 4) : null,
    product: kind === "restock_advice" || kind === "day_review" ? text(raw.product, 80) : null,
    topic: kind === "business_impact" ? text(raw.topic, 120) : null,
    relation,
  };
}

// ── Dates (Lagos business dates, plain YYYY-MM-DD) ───────────────────────
export type DateRange = { from: string; to: string };
const DAY = 86_400_000;
const parse = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => fmt(parse(iso) + n * DAY);
const dow = (iso: string) => (new Date(parse(iso)).getUTCDay() + 6) % 7; // Monday = 0

export function resolvePreset(p: PeriodPreset, today: string): DateRange {
  const monday = addDays(today, -dow(today));
  const monthStart = `${today.slice(0, 8)}01`;
  switch (p) {
    case "today": return { from: today, to: today };
    case "yesterday": return { from: addDays(today, -1), to: addDays(today, -1) };
    case "this_week": return { from: monday, to: today };
    case "last_week": return { from: addDays(monday, -7), to: addDays(monday, -1) };
    case "this_month": return { from: monthStart, to: today };
    case "last_month": { const end = addDays(monthStart, -1); return { from: `${end.slice(0, 8)}01`, to: end }; }
    case "last_7_days": return { from: addDays(today, -6), to: today };
    case "last_30_days": return { from: addDays(today, -29), to: today };
    case "last_90_days": return { from: addDays(today, -89), to: today };
  }
}

/** The comparison range: the same number of days immediately before, or the same dates a year earlier (Feb 29 clamps). */
export function compareRange(r: DateRange, mode: CompareMode): DateRange {
  if (mode === "previous_period") {
    const len = Math.round((parse(r.to) - parse(r.from)) / DAY) + 1;
    return { from: addDays(r.from, -len), to: addDays(r.from, -1) };
  }
  const back = (iso: string) => {
    const y = Number(iso.slice(0, 4)) - 1;
    const md = iso.slice(5);
    return md === "02-29" ? `${y}-02-28` : `${y}-${md}`;
  };
  return { from: back(r.from), to: back(r.to) };
}
