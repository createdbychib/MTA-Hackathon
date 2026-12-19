"use client";

import { useMemo, useState } from "react";
import { forecast, type ForecastResult, type SeriesPoint } from "../../../supabase/functions/_shared/muyiwa/analytics/forecast";
import type { Series } from "../../../supabase/functions/_shared/muyiwa/analytics/types";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import * as api from "@/lib/analytics/api";
import { addDays, daysBetween, lagosToday } from "@/lib/analytics/ranges";
import { ASSUMPTION_TEXT, FORECAST_METHOD_TEXT, LIMITATION_TEXT } from "@/lib/analytics/text";
import { useLoad } from "@/lib/analytics/use-load";
import { formatKobo } from "@/lib/utils";
import { SERIES_COLOR, TrendChart } from "./charts";

type Metric = "revenue" | "expenses" | "cash_received";
const METRIC: Record<Metric, { label: string; color: string; pick: (b: Series["buckets"][number]) => number | null }> = {
  revenue: { label: "Revenue", color: SERIES_COLOR.revenue, pick: (b) => b.revenue_kobo },
  expenses: { label: "Expenses", color: SERIES_COLOR.expenses, pick: (b) => b.expenses_kobo },
  cash_received: { label: "Cash received", color: SERIES_COLOR.cash, pick: (b) => b.cash_received_kobo },
};

export function ForecastPanel({ businessId, customerId, productId, onExport }: { businessId: string; customerId: string | null; productId: string | null; onExport: (rows: (string | number | null)[][]) => void }) {
  const [metric, setMetric] = useState<Metric>("revenue");
  const [bucket, setBucket] = useState<"week" | "month">("week");
  const [horizon, setHorizon] = useState(4);
  const today = useMemo(() => lagosToday(), []);

  // History window: ~30 weeks or ~14 months, always ending today.
  const from = bucket === "week" ? addDays(today, -7 * 30) : addDays(today, -31 * 14);
  const key = `fc|${businessId}|${bucket}|${customerId}|${productId}|${today}`;
  const hist = useLoad<Series>(key, () => api.timeseries({ businessId, customerId, productId }, from, today, bucket));

  const result = useMemo(() => {
    if (!hist.data) return null;
    const m = METRIC[metric];
    const pts: SeriesPoint[] = [];
    for (const b of hist.data.buckets) {
      const v = m.pick(b);
      if (v === null) return { blocked: true as const };
      pts.push({ start: b.bucket_start, value: v, complete: b.complete });
    }
    return { blocked: false as const, r: forecast(pts, { bucket, horizon, asOf: today }) };
  }, [hist.data, metric, bucket, horizon, today]);

  const ok: ForecastResult | null = result && !result.blocked && result.r.ok ? result.r : null;

  function exportRows() {
    if (!ok) return;
    onExport([
      ["kind", "period_start", "value_naira", "low_naira", "high_naira"],
      ...ok.history.map((p) => ["actual", p.start, p.value / 100, null, null]),
      ...ok.forecast.map((f) => ["forecast", f.start, f.point / 100, f.low / 100, f.high / 100]),
    ]);
  }

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Select label="What to forecast" value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
            {Object.entries(METRIC).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
          <Select label="Per" value={bucket} onChange={(e) => { setBucket(e.target.value as "week" | "month"); setHorizon(e.target.value === "week" ? 4 : 3); }}>
            <option value="week">Week</option>
            <option value="month">Month</option>
          </Select>
          <Select label="How far ahead" value={horizon} onChange={(e) => setHorizon(Number(e.target.value))}>
            {(bucket === "week" ? [1, 2, 4, 8, 12] : [1, 2, 3, 6]).map((n) => <option key={n} value={n}>{n} {bucket}{n > 1 ? "s" : ""}</option>)}
          </Select>
        </div>
      </Card>

      {hist.error && <Notice tone="danger">{hist.error}</Notice>}
      {hist.loading && !hist.data && <p className="py-8 text-center text-sm text-ink-muted" role="status">Loading your history…</p>}
      {result?.blocked && <Notice tone="warning">This figure can&apos;t be split by the customer or product you selected, so it can&apos;t be forecast. Clear the filter to forecast it.</Notice>}

      {result && !result.blocked && !result.r.ok && (
        <Card className="p-5">
          <h3 className="text-base font-semibold text-ink">Not enough history to forecast yet</h3>
          <p className="mt-2 text-sm text-ink-muted">
            {result.r.reason === "no_activity"
              ? "There are no recorded figures to learn from yet."
              : `A forecast needs at least ${result.r.need} complete ${bucket}s of activity. You have ${result.r.have} since your first sale. Keep recording and it will appear automatically.`}
          </p>
          <p className="mt-2 text-xs text-ink-subtle">MTA won&apos;t draw a forecast from too little data. It would only look precise.</p>
        </Card>
      )}

      {ok && (
        <>
          <Card className="p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm text-ink-muted">Expected {METRIC[metric].label.toLowerCase()} next {bucket}</p>
                <p className="tabular text-2xl font-semibold text-ink">{formatKobo(ok.forecast[0].point)}</p>
                <p className="text-sm text-ink-muted">Likely between <span className="tabular text-ink">{formatKobo(ok.forecast[0].low)}</span> and <span className="tabular text-ink">{formatKobo(ok.forecast[0].high)}</span></p>
                {ok.in_progress && <p className="mt-1 text-xs text-ink-subtle">This {bucket} is already under way: <span className="tabular">{formatKobo(ok.in_progress.actual_so_far)}</span> so far (actual).</p>}
              </div>
              <span className="rounded-full border border-line px-2.5 py-1 text-xs text-ink-muted">{ok.confidence === "low" ? "Low confidence" : "Moderate confidence"}</span>
            </div>
            <div className="mt-4">
              <TrendChart
                bucketKind={bucket}
                buckets={hist.data!.buckets.filter((b) => b.bucket_start >= ok.history[0].start)}
                series={[{ key: metric, label: `${METRIC[metric].label} (actual)`, color: METRIC[metric].color, value: (b) => METRIC[metric].pick(b) }]}
                projection={{ points: ok.forecast, color: METRIC[metric].color, label: "Forecast and likely range" }}
              />
            </div>
          </Card>

          <Card className="space-y-3 p-4 text-sm sm:p-5">
            <h3 className="text-base font-semibold text-ink">How this forecast was made</h3>
            <dl className="space-y-2 text-ink-muted">
              <div><dt className="font-medium text-ink">Method</dt><dd>{ok.method === "moving_average" ? FORECAST_METHOD_TEXT.moving_average(ok.params, bucket) : FORECAST_METHOD_TEXT.exponential_smoothing(ok.params)}</dd></div>
              <div><dt className="font-medium text-ink">Learned from</dt><dd>{ok.history.length} complete {bucket}s ({ok.history[0].start} to {ok.history[ok.history.length - 1].start}). Actual figures are drawn as solid lines; the forecast is dashed and shaded.</dd></div>
              <div><dt className="font-medium text-ink">How well it would have done</dt><dd>On your last {ok.backtest.points} periods it missed by about <span className="tabular">{formatKobo(ok.backtest.mae)}</span> on average{ok.backtest.mape_pct !== null && <> (<span className="tabular">{ok.backtest.mape_pct}%</span>)</>}.</dd></div>
              <div><dt className="font-medium text-ink">Assumptions</dt><dd><ul className="list-disc space-y-0.5 pl-5">{ok.assumptions.map((a) => <li key={a}>{ASSUMPTION_TEXT[a]}</li>)}</ul></dd></div>
              <div><dt className="font-medium text-ink">Limits</dt><dd><ul className="list-disc space-y-0.5 pl-5">{ok.limitations.map((a) => <li key={a}>{LIMITATION_TEXT[a]}</li>)}</ul></dd></div>
            </dl>
            <button type="button" onClick={exportRows} className="text-sm font-medium text-brand-700 hover:underline">Download forecast as CSV</button>
          </Card>
        </>
      )}
      <p className="text-xs text-ink-subtle">History window: {daysBetween(from, today)} days to today. Forecasts are statistical guides from your own records, not promises.</p>
    </div>
  );
}
