// Transparent forecasting: a moving average or simple exponential smoothing, chosen by how well each
// would have predicted the trader's own recent periods. No seasonality, no trend, no machine learning.
// Everything here is deterministic and unit-tested. It refuses (ok:false) rather than inventing a forecast.

export type SeriesPoint = { start: string; value: number; complete: boolean };
export type ForecastBucket = "week" | "month";
export type ForecastMethod = "moving_average" | "exponential_smoothing";

/** Fewest complete periods (after leading empty ones are dropped) that a forecast needs. */
export const MIN_HISTORY: Record<ForecastBucket, number> = { week: 8, month: 4 };
/** Below this many periods the forecast is labelled low confidence. */
export const COMFORTABLE_HISTORY: Record<ForecastBucket, number> = { week: 12, month: 6 };
const MA_WINDOW: Record<ForecastBucket, number> = { week: 4, month: 3 };
const Z80 = 1.2816; // 80% two-sided normal quantile

export type ForecastPoint = { start: string; point: number; low: number; high: number; low_clipped: boolean };

export type ForecastRefusal = {
  ok: false;
  reason: "insufficient_history" | "no_activity";
  bucket: ForecastBucket;
  have: number;
  need: number;
};
export type ForecastResult = {
  ok: true;
  bucket: ForecastBucket;
  method: ForecastMethod;
  params: { window?: number; alpha?: number };
  /** The complete periods the forecast learned from (actuals). */
  history: SeriesPoint[];
  excluded_incomplete: number;
  trimmed_leading_empty: number;
  forecast: ForecastPoint[];
  interval_pct: 80;
  backtest: { points: number; mae: number; mape_pct: number | null };
  confidence: "low" | "moderate";
  trend_warning: boolean;
  /** Set when the first forecast period has already started: what has actually happened in it so far. */
  in_progress: { start: string; actual_so_far: number } | null;
  /** Machine codes; the app and agent supply the wording. */
  assumptions: string[];
  limitations: string[];
};

const DAY = 86_400_000;
const parse = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function nextBucketStart(iso: string, bucket: ForecastBucket): string {
  if (bucket === "week") return fmt(parse(iso) + 7 * DAY);
  const d = new Date(parse(iso));
  return fmt(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function maErrors(y: number[], w: number): { idx: number; err: number }[] {
  const out: { idx: number; err: number }[] = [];
  for (let t = w; t < y.length; t++) out.push({ idx: t, err: y[t] - mean(y.slice(t - w, t)) });
  return out;
}

function sesRun(y: number[], alpha: number): { level: number; errors: { idx: number; err: number }[] } {
  let level = mean(y.slice(0, Math.min(3, y.length)));
  const errors: { idx: number; err: number }[] = [];
  for (let t = 0; t < y.length; t++) {
    if (t > 0) errors.push({ idx: t, err: y[t] - level });
    level = alpha * y[t] + (1 - alpha) * level;
  }
  return { level, errors };
}

const sumAbs = (e: { err: number }[]) => e.reduce((s, x) => s + Math.abs(x.err), 0);

export function forecast(
  points: SeriesPoint[],
  opts: { bucket: ForecastBucket; horizon: number; asOf?: string },
): ForecastResult | ForecastRefusal {
  const { bucket } = opts;
  const horizon = Math.min(Math.max(Math.floor(opts.horizon), 1), 12);
  const sorted = [...points].sort((a, b) => a.start.localeCompare(b.start));
  const complete = sorted.filter((p) => p.complete);
  const excluded = sorted.length - complete.length;
  const first = complete.findIndex((p) => p.value > 0);
  if (first < 0) return { ok: false, reason: "no_activity", bucket, have: 0, need: MIN_HISTORY[bucket] };
  const hist = complete.slice(first);
  const need = MIN_HISTORY[bucket];
  if (hist.length < need) return { ok: false, reason: "insufficient_history", bucket, have: hist.length, need };

  const y = hist.map((p) => p.value);
  const n = y.length;
  const w = Math.min(MA_WINDOW[bucket], n - 1);
  const k0 = Math.max(w, 3); // compare methods on the same periods

  const ma = maErrors(y, w).filter((e) => e.idx >= k0);
  let best: { alpha: number; level: number; errors: { idx: number; err: number }[] } | null = null;
  for (let a = 1; a <= 9; a++) {
    const alpha = a / 10;
    const run = sesRun(y, alpha);
    const errors = run.errors.filter((e) => e.idx >= k0);
    if (!best || sumAbs(errors) < sumAbs(best.errors) - 1e-9) best = { alpha, level: run.level, errors };
  }
  const ses = best!;
  const useSes = sumAbs(ses.errors) < sumAbs(ma) - 1e-9; // ties go to the simpler moving average
  const method: ForecastMethod = useSes ? "exponential_smoothing" : "moving_average";
  const errs = useSes ? ses.errors : ma;
  const level = useSes ? ses.level : mean(y.slice(n - w));

  const m = errs.length;
  const mae = sumAbs(errs) / m;
  const rmse = m >= 2 ? Math.sqrt(errs.reduce((s, e) => s + e.err * e.err, 0) / (m - 1)) : mae * 1.25;
  const nz = errs.filter((e) => y[e.idx] > 0);
  const mape = nz.length ? (nz.reduce((s, e) => s + Math.abs(e.err) / y[e.idx], 0) / nz.length) * 100 : null;

  const lastStart = hist[hist.length - 1].start;
  const out: ForecastPoint[] = [];
  // Forecast periods begin right after the last COMPLETE period (an in-progress one is the first forecast).
  let start = nextBucketStart(lastStart, bucket);
  for (let h = 1; h <= horizon; h++) {
    const se = useSes ? rmse * Math.sqrt(1 + (h - 1) * ses.alpha * ses.alpha) : rmse;
    const lowRaw = level - Z80 * se;
    out.push({
      start,
      point: Math.round(level),
      low: Math.max(0, Math.round(lowRaw)),
      high: Math.round(level + Z80 * se),
      low_clipped: lowRaw < 0,
    });
    start = nextBucketStart(start, bucket);
  }

  const half = Math.floor(n / 2);
  const m1 = mean(y.slice(0, half));
  const m2 = mean(y.slice(n - half));
  const trend = m1 > 0 && Math.abs(m2 - m1) / m1 > 0.3;

  const inProgressPoint = sorted.find((p) => !p.complete && p.start === out[0].start);
  const inProgress =
    opts.asOf && parse(out[0].start) <= parse(opts.asOf) && inProgressPoint
      ? { start: out[0].start, actual_so_far: inProgressPoint.value }
      : null;

  const limitations = ["no_seasonality_or_events", "no_external_factors"];
  if (n < COMFORTABLE_HISTORY[bucket]) limitations.push("short_history");
  if (trend) limitations.push("trend_may_lag");
  if (hist.some((p) => p.value === 0)) limitations.push("empty_periods_included");
  if (out.some((p) => p.low_clipped)) limitations.push("lower_bound_clipped_at_zero");
  if (excluded > 0) limitations.push("in_progress_period_excluded");

  return {
    ok: true,
    bucket,
    method,
    params: useSes ? { alpha: ses.alpha } : { window: w },
    history: hist,
    excluded_incomplete: excluded,
    trimmed_leading_empty: first,
    forecast: out,
    interval_pct: 80,
    backtest: { points: m, mae: Math.round(mae), mape_pct: mape === null ? null : Math.round(mape * 10) / 10 },
    confidence: n < COMFORTABLE_HISTORY[bucket] ? "low" : "moderate",
    trend_warning: trend,
    in_progress: inProgress,
    assumptions: ["recent_level_continues", "no_trend_modelled", "interval_from_past_errors"],
    limitations,
  };
}
