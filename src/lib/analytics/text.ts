// Wording for machine codes produced by the forecast and the analytics functions (English; the agent has its own templates).
export const FORECAST_METHOD_TEXT = {
  moving_average: (p: { window?: number }, bucket: string) => `Moving average of the last ${p.window ?? 0} ${bucket}s. It assumes the next period looks like the recent ones.`,
  exponential_smoothing: (p: { alpha?: number }) => `Exponential smoothing (weight ${p.alpha ?? 0} on the newest period). It follows recent periods more closely than older ones.`,
} as const;

export const ASSUMPTION_TEXT: Record<string, string> = {
  recent_level_continues: "Recent sales levels continue.",
  no_trend_modelled: "No growth or decline is modelled; the forecast is a level, not a slope.",
  interval_from_past_errors: "The range comes from how far this method missed in your past periods (about 8 times in 10).",
};

export const LIMITATION_TEXT: Record<string, string> = {
  no_seasonality_or_events: "It does not know about seasons, festivals, price changes or holidays.",
  no_external_factors: "It uses only your recorded figures, not the wider economy.",
  short_history: "There is not much history yet, so treat this as a rough guide.",
  trend_may_lag: "Your figures have been climbing or falling quickly, so a level forecast will lag behind.",
  empty_periods_included: "Some periods had no sales; they are counted as zero.",
  lower_bound_clipped_at_zero: "The low end of the range would be negative, so it is shown as zero.",
  in_progress_period_excluded: "The period still in progress is not used to learn from.",
};

export const STATUS_TEXT = { out: "Out of stock", low: "Running low", ok: "In stock", unknown: "No stock figure" } as const;

export function relativeDays(n: number | null): string {
  if (n === null) return "never";
  if (n === 0) return "today";
  if (n === 1) return "yesterday";
  return `${n} days ago`;
}
