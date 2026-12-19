// Forecasting, comparison and grounding: pure, deterministic, hand-checked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COMFORTABLE_HISTORY, MIN_HISTORY, forecast, nextBucketStart, type SeriesPoint } from "../../supabase/functions/_shared/muyiwa/analytics/forecast.ts";
import { categoryChanges, delta, periodLengthDays } from "../../supabase/functions/_shared/muyiwa/analytics/compare.ts";
import { collectFacts, groundNarrative, numbersIn } from "../../supabase/functions/_shared/muyiwa/analytics/grounding.ts";

const weeks = (values: number[], lastIncomplete = false): SeriesPoint[] =>
  values.map((v, i) => ({ start: new Date(Date.UTC(2026, 8, 7) + i * 7 * 86_400_000).toISOString().slice(0, 10), value: v, complete: !(lastIncomplete && i === values.length - 1) }));

test("forecast: refuses when there is too little history (never fabricates)", () => {
  const r = forecast(weeks([100, 200, 150, 120, 180]), { bucket: "week", horizon: 4 });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, "insufficient_history");
    assert.equal(r.have, 5);
    assert.equal(r.need, MIN_HISTORY.week);
  }
});

test("forecast: leading empty weeks are not history", () => {
  const r = forecast(weeks([0, 0, 0, 0, 100, 120, 90, 110, 100, 95]), { bucket: "week", horizon: 2 });
  assert.equal(r.ok, false); // only 6 weeks since the first sale
  if (!r.ok) assert.equal(r.have, 6);
});

test("forecast: no activity at all", () => {
  const r = forecast(weeks([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), { bucket: "week", horizon: 2 });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "no_activity");
});

test("forecast: months need 4 complete months", () => {
  const m = (v: number[]): SeriesPoint[] => v.map((x, i) => ({ start: `2026-0${i + 1}-01`, value: x, complete: true }));
  assert.equal(forecast(m([100, 200, 300]), { bucket: "month", horizon: 1 }).ok, false);
  const ok = forecast(m([100, 200, 150, 170]), { bucket: "month", horizon: 1 });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.confidence, "low");
    assert.ok(ok.limitations.includes("short_history"));
    assert.equal(ok.forecast[0].start, "2026-05-01");
  }
});

test("forecast: alternating 100/200 weeks → moving average of last 4 = 150, MAE 50 (hand-calculated)", () => {
  const r = forecast(weeks([100, 200, 100, 200, 100, 200, 100, 200]), { bucket: "week", horizon: 2 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.method, "moving_average");
  assert.equal(r.params.window, 4);
  assert.equal(r.forecast[0].point, 150);
  assert.equal(r.forecast[1].point, 150);
  assert.equal(r.backtest.points, 4);
  assert.equal(r.backtest.mae, 50);
  // errors are ±50 → sample sd = sqrt(4×2500/3) = 57.735; 80% half-width = 1.2816 × 57.735 = 73.99
  assert.equal(r.forecast[0].low, 76);
  assert.equal(r.forecast[0].high, 224);
  assert.equal(r.forecast[0].start, "2026-11-02");
});

test("forecast: a flat series has a flat forecast and a zero-width interval", () => {
  const r = forecast(weeks(Array(10).fill(1000)), { bucket: "week", horizon: 3 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.forecast.map((f) => [f.low, f.point, f.high]), [[1000, 1000, 1000], [1000, 1000, 1000], [1000, 1000, 1000]]);
  assert.equal(r.backtest.mae, 0);
  assert.equal(r.trend_warning, false);
});

test("forecast: the unfinished period is excluded from learning and reported as in progress", () => {
  const r = forecast(weeks([100, 100, 100, 100, 100, 100, 100, 100, 40], true), { bucket: "week", horizon: 2, asOf: "2026-11-04" });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.excluded_incomplete, 1);
  assert.equal(r.history.length, 8);
  assert.equal(r.forecast[0].point, 100); // the partial 40 did not drag it down
  assert.deepEqual(r.in_progress, { start: "2026-11-02", actual_so_far: 40 });
  assert.ok(r.limitations.includes("in_progress_period_excluded"));
});

test("forecast: history are actuals only; forecast starts after the last complete period", () => {
  const input = weeks([50, 80, 60, 90, 70, 85, 65, 95, 75, 88]);
  const r = forecast(input, { bucket: "week", horizon: 3 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.history.length, 10);
  assert.ok(r.forecast.every((f) => f.start > r.history[r.history.length - 1].start));
  assert.ok(r.forecast.every((f) => f.low <= f.point && f.point <= f.high && f.low >= 0));
  const widths = r.forecast.map((f) => f.high - f.low);
  assert.ok(widths[2] >= widths[0], "uncertainty never narrows with distance");
});

test("forecast: a steep ramp warns that a level forecast will lag", () => {
  const r = forecast(weeks([100, 150, 200, 260, 330, 400, 480, 560, 650, 750]), { bucket: "week", horizon: 1 });
  assert.equal(r.ok, true);
  if (r.ok) assert.ok(r.trend_warning && r.limitations.includes("trend_may_lag"));
});

test("forecast: very noisy data clips the lower bound at zero and says so", () => {
  const r = forecast(weeks([10, 900, 5, 1200, 0, 800, 20, 1000, 15, 950]), { bucket: "week", horizon: 1 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.forecast[0].low, 0);
  assert.equal(r.forecast[0].low_clipped, true);
  assert.ok(r.limitations.includes("lower_bound_clipped_at_zero"));
  assert.ok(r.limitations.includes("empty_periods_included") || r.history.every((p) => p.value > 0));
});

test("forecast: confidence is low below the comfortable length and moderate at it", () => {
  const short = forecast(weeks(Array(8).fill(100)), { bucket: "week", horizon: 1 });
  const long = forecast(weeks(Array(COMFORTABLE_HISTORY.week).fill(100)), { bucket: "week", horizon: 1 });
  assert.ok(short.ok && short.confidence === "low");
  assert.ok(long.ok && long.confidence === "moderate");
});

test("forecast: horizon is clamped to 1–12", () => {
  const r = forecast(weeks(Array(10).fill(100)), { bucket: "week", horizon: 99 });
  assert.ok(r.ok && r.forecast.length === 12);
  const z = forecast(weeks(Array(10).fill(100)), { bucket: "week", horizon: 0 });
  assert.ok(z.ok && z.forecast.length === 1);
});

test("forecast: bucket arithmetic", () => {
  assert.equal(nextBucketStart("2026-12-14", "week"), "2026-12-21");
  assert.equal(nextBucketStart("2026-11-01", "month"), "2026-12-01");
  assert.equal(nextBucketStart("2026-12-01", "month"), "2027-01-01");
});

test("compare: deltas, new activity and zero baselines", () => {
  assert.deepEqual(delta(150, 100), { current: 150, previous: 100, change: 50, change_pct: 50, direction: "up" });
  assert.deepEqual(delta(80, 100), { current: 80, previous: 100, change: -20, change_pct: -20, direction: "down" });
  assert.equal(delta(100, 100).direction, "flat");
  const fromZero = delta(500, 0);
  assert.equal(fromZero.change_pct, null);
  assert.equal(fromZero.direction, "new");
  assert.equal(delta(0, 0).direction, "flat");
  assert.equal(delta(1, 3).change_pct, -66.7);
});

test("compare: expense drivers ranked by increase with their share of the total rise", () => {
  const rows = categoryChanges(
    [{ category: "transport", amount_kobo: 30000 }, { category: "rent", amount_kobo: 100000 }, { category: "packaging", amount_kobo: 10000 }],
    [{ category: "transport", amount_kobo: 10000 }, { category: "rent", amount_kobo: 100000 }, { category: "staff", amount_kobo: 40000 }],
  );
  assert.deepEqual(rows.map((r) => r.category), ["transport", "packaging", "rent", "staff"]);
  assert.equal(rows[0].change, 20000);
  assert.equal(rows[0].change_pct, 200);
  assert.equal(rows[0].share_of_increase_pct, 66.7); // 20,000 of the 30,000 total rise
  assert.equal(rows[1].share_of_increase_pct, 33.3);
  assert.equal(rows[1].change_pct, null); // packaging is new
  assert.equal(rows[3].change, -40000);
  assert.equal(rows[3].share_of_increase_pct, null);
  assert.equal(periodLengthDays("2026-12-01", "2026-12-31"), 31);
});

test("grounding: figures that exist in the facts pass; invented ones are caught", () => {
  const facts = { revenue_kobo: 51_000_000, sales_count: 3, coverage_pct: 82.4, period: { from: "2026-12-01", to: "2026-12-17" }, top: [{ name: "Rice" }, { name: "Garri" }] };
  assert.ok(groundNarrative("You made ₦510,000 from 3 sales between 1 and 17 December 2026.", facts).ok);
  assert.ok(groundNarrative("That is about ₦510k, with cost known on 82.4% of it.", facts).ok);
  assert.ok(groundNarrative("Two products led the list.", facts).ok);
  const bad = groundNarrative("You made ₦520,000 from 4 sales, up 15%.", facts);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.ungrounded, ["520,000", "4", "15%"]);
  assert.equal(groundNarrative("Margins are 85%.", facts).ok, false);
});

test("grounding: kobo facts are matched in naira, and parsing handles suffixes", () => {
  assert.ok(collectFacts({ a_kobo: 12_345_00 }).includes(12345));
  assert.deepEqual(numbersIn("₦1.2m and 5 k and 12%").map((t) => t.value), [1_200_000, 5000, 12]);
  assert.equal(groundNarrative("Sales were ₦9,999,999.", { x_kobo: 50 }).ok, false);
});
