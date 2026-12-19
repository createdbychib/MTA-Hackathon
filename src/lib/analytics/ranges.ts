// Period maths for the Analytics workspace. Business dates are Africa/Lagos calendar dates (YYYY-MM-DD).
// resolvePeriod mirrors private.a_resolve_period in migration 12 (same examples are tested on both sides).
import type { ReportPeriod } from "../../../supabase/functions/_shared/muyiwa/analytics/types";

export type CompareMode = "none" | "previous_period" | "last_year";
export type Bucket = "day" | "week" | "month";
export type DateRange = { from: string; to: string };

const DAY = 86_400_000;
const parse = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function lagosToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export const addDays = (iso: string, n: number) => fmt(parse(iso) + n * DAY);
export const daysBetween = (from: string, to: string) => Math.round((parse(to) - parse(from)) / DAY) + 1;
const mondayOf = (iso: string) => {
  const dow = new Date(parse(iso)).getUTCDay(); // 0 = Sunday
  return addDays(iso, -((dow + 6) % 7));
};
const monthStart = (iso: string, offset = 0) => {
  const d = new Date(parse(iso));
  return fmt(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - offset, 1));
};
const monthEnd = (startIso: string) => {
  const d = new Date(parse(startIso));
  return fmt(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
};

export function resolvePeriod(p: ReportPeriod, today: string): DateRange {
  if (p.type === "rolling") return { from: addDays(today, -(p.days - 1)), to: today };
  if (p.type === "fixed") return { from: p.from, to: p.to };
  if (p.unit === "week") {
    const from = addDays(mondayOf(today), -7 * p.offset);
    const end = addDays(from, 6);
    return { from, to: end > today ? today : end };
  }
  const from = monthStart(today, p.offset);
  const end = monthEnd(from);
  return { from, to: end > today ? today : end };
}

/** Same calendar dates one year earlier; 29 Feb falls back to 28 Feb (as PostgreSQL does). */
function yearEarlier(iso: string): string {
  const d = new Date(parse(iso));
  const y = d.getUTCFullYear() - 1;
  const lastDay = new Date(Date.UTC(y, d.getUTCMonth() + 1, 0)).getUTCDate();
  return fmt(Date.UTC(y, d.getUTCMonth(), Math.min(d.getUTCDate(), lastDay)));
}

export function compareRange(r: DateRange, mode: CompareMode): DateRange | null {
  if (mode === "none") return null;
  if (mode === "last_year") return { from: yearEarlier(r.from), to: yearEarlier(r.to) };
  const len = daysBetween(r.from, r.to);
  return { from: addDays(r.from, -len), to: addDays(r.from, -1) };
}

/** A readable default: days up to a month, weeks up to ~6 months, months beyond. */
export function autoBucket(r: DateRange): Bucket {
  const n = daysBetween(r.from, r.to);
  return n <= 31 ? "day" : n <= 190 ? "week" : "month";
}

const MAX_DAILY = 400;
export function safeBucket(r: DateRange, wanted: Bucket | "auto"): Bucket {
  const b = wanted === "auto" ? autoBucket(r) : wanted;
  return b === "day" && daysBetween(r.from, r.to) > MAX_DAILY ? "week" : b;
}

export const PRESETS: { id: string; label: string; period: ReportPeriod }[] = [
  { id: "7d", label: "Last 7 days", period: { type: "rolling", days: 7 } },
  { id: "30d", label: "Last 30 days", period: { type: "rolling", days: 30 } },
  { id: "90d", label: "Last 90 days", period: { type: "rolling", days: 90 } },
  { id: "this_week", label: "This week", period: { type: "calendar", unit: "week", offset: 0 } },
  { id: "this_month", label: "This month", period: { type: "calendar", unit: "month", offset: 0 } },
  { id: "last_month", label: "Last month", period: { type: "calendar", unit: "month", offset: 1 } },
];

export function presetIdOf(p: ReportPeriod): string {
  const hit = PRESETS.find((x) => JSON.stringify(x.period) === JSON.stringify(p));
  return hit ? hit.id : p.type === "fixed" ? "custom" : "other";
}

export function describePeriod(p: ReportPeriod): string {
  const hit = PRESETS.find((x) => JSON.stringify(x.period) === JSON.stringify(p));
  if (hit) return hit.label;
  if (p.type === "rolling") return `Last ${p.days} days`;
  if (p.type === "calendar") return p.offset === 0 ? `This ${p.unit}` : `${p.offset} ${p.unit}s ago`;
  return `${p.from} to ${p.to}`;
}
