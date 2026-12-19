"use client";

// Home (Prototype 1.5): yesterday at a glance, the last 7 days, stock outlook, and calculated insights.
// Every figure comes from the same database functions the Analytics page uses (PostgreSQL does the
// arithmetic; nothing is estimated here except the stock-out date, which is simply stock ÷ the
// 30-day average daily sales and is hidden — with the reason — when there isn't enough history).
// It stays mounted under the compact Muyiwa panel, so the trader can talk and watch the numbers move.

import { useCallback, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowRight, Banknote, HandCoins, Package, ReceiptText, RefreshCw, Wallet } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { InsightsPanel } from "@/components/summary/insights-panel";
import { TrendChart, SERIES_COLOR } from "@/components/analytics/charts";
import { inventory, overview, timeseries } from "@/lib/analytics/api";
import { addDays, lagosToday } from "@/lib/analytics/ranges";
import { useLoad } from "@/lib/analytics/use-load";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { usePrefs } from "@/components/prefs/prefs-provider";
import { stockOutlook } from "@/lib/analytics/stock-outlook";
import { cn, formatKobo } from "@/lib/utils";

function Tile({ label, value, sub, icon: Icon, tone }: { label: string; value: string | null; sub?: string; icon: typeof Wallet; tone?: "warn" }) {
  return (
    <Card className="p-3.5">
      <div className="flex items-center gap-1.5 text-xs text-ink-muted">
        <Icon className="h-3.5 w-3.5" aria-hidden />
        {label}
      </div>
      <p className={cn("mt-1 text-xl font-semibold tabular-nums tracking-tight", tone === "warn" ? "text-warning-700" : "text-ink")}>{value ?? "—"}</p>
      {sub && <p className="mt-0.5 text-xs text-ink-subtle">{sub}</p>}
    </Card>
  );
}

export function HomeDashboard({ businessId, businessName }: { businessId: string; businessName: string }) {
  const router = useRouter();
  const m = useMuyiwa();
  const { prefs } = usePrefs();
  const today = lagosToday();
  const yesterday = addDays(today, -1);
  const scope = { businessId };

  const y = useLoad(`y:${businessId}:${yesterday}`, () => overview(scope, yesterday, yesterday));
  const week = useLoad(`w:${businessId}:${today}`, () => timeseries(scope, addDays(today, -6), today, "day"));
  const inv = useLoad(`i:${businessId}:${today}`, () => inventory(businessId));

  // Refresh the figures after Muyiwa saves something, so the trader watches the dashboard update.
  const saved = m.messages.filter((x) => x.structured_data?.autosaved || x.structured_data?.card?.type === "result").length;
  const seen = useRef(saved);
  const { reload: r1 } = y, { reload: r2 } = week, { reload: r3 } = inv;
  useEffect(() => {
    if (saved !== seen.current) {
      seen.current = saved;
      r1(); r2(); r3();
    }
  }, [saved, r1, r2, r3]);
  const refresh = useCallback(() => { r1(); r2(); r3(); }, [r1, r2, r3]);

  const o = y.data;
  const credit = o?.credit_given_kobo ?? null;
  const cashSales = o?.paid_at_sale_kobo ?? null;
  const rows = (inv.data?.products ?? []).filter((p) => p.status !== "ok" || p.sold_last_30_days > 0).slice(0, 6);
  const dayLabel = new Intl.DateTimeFormat("en-NG", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${yesterday}T00:00:00Z`));
  const ask = (text: string) => {
    router.push("/assistant");
    void m.sendText(text);
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 px-4 py-5 md:px-8 md:py-8">
      <header className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-ink-subtle">{businessName}</p>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Yesterday</h1>
          <p className="text-sm text-ink-muted">{dayLabel} · Lagos time</p>
        </div>
        <button type="button" onClick={refresh} className="inline-flex items-center gap-1 text-xs text-ink-muted hover:text-ink">
          <RefreshCw className={cn("h-3.5 w-3.5", (y.loading || week.loading || inv.loading) && "animate-spin")} aria-hidden />
          Refresh
        </button>
      </header>

      {y.error && !o && <Notice tone="danger">{y.error}</Notice>}

      <section aria-label="Yesterday's sales" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Sales" value={o ? formatKobo(o.revenue_kobo) : null} sub={o ? `${o.sales_count} ${o.sales_count === 1 ? "sale" : "sales"}` : undefined} icon={ReceiptText} />
        <Tile label="Cash at sale" value={cashSales !== null ? formatKobo(cashSales) : null} sub={credit !== null ? `${formatKobo(credit)} on credit` : undefined} icon={Banknote} />
        <Tile label="Collected" value={o?.cash_received_kobo != null ? formatKobo(o.cash_received_kobo) : null} sub={o?.repayments_received_kobo ? `incl. ${formatKobo(o.repayments_received_kobo)} repayments` : "cash in, all sources"} icon={Wallet} />
        <Tile label="Still owed to you" value={o?.receivables ? formatKobo(o.receivables.outstanding_kobo) : null} sub={o?.receivables ? `${o.receivables.customers_owing} ${o.receivables.customers_owing === 1 ? "customer" : "customers"}` : undefined} icon={HandCoins} tone="warn" />
      </section>
      {o && o.sales_count === 0 && <p className="-mt-2 text-sm text-ink-muted">No sales were recorded yesterday. Tell Muyiwa about one and it will appear here.</p>}

      <section aria-labelledby="week-h" className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 id="week-h" className="text-sm font-semibold uppercase tracking-wide text-ink-subtle">Last 7 days</h2>
          <Link href="/analytics" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">More <ArrowRight className="h-3 w-3" aria-hidden /></Link>
        </div>
        <Card className="p-3">
          {week.data && week.data.buckets.some((b) => b.sales_count > 0 || (b.expenses_kobo ?? 0) > 0) ? (
            <TrendChart
              buckets={week.data.buckets}
              bucketKind="day"
              series={[
                { key: "revenue", label: "Sales", color: SERIES_COLOR.revenue, value: (b) => b.revenue_kobo },
                { key: "cash", label: "Cash in", color: SERIES_COLOR.cash, value: (b) => b.cash_received_kobo },
              ]}
            />
          ) : week.loading ? (
            <p className="py-8 text-center text-sm text-ink-muted">Loading the week…</p>
          ) : week.error ? (
            <p className="py-8 text-center text-sm text-danger-700">{week.error}</p>
          ) : (
            <p className="py-8 text-center text-sm text-ink-muted">No sales in the last 7 days yet.</p>
          )}
        </Card>
      </section>

      <section aria-labelledby="stock-h" className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 id="stock-h" className="text-sm font-semibold uppercase tracking-wide text-ink-subtle">Stock outlook</h2>
          <Link href="/customers" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">Stock <ArrowRight className="h-3 w-3" aria-hidden /></Link>
        </div>
        <Card className="divide-y divide-line">
          {inv.error && !inv.data && <p className="p-4 text-sm text-danger-700">{inv.error}</p>}
          {!inv.error && !inv.data && <p className="p-4 text-sm text-ink-muted">Loading stock…</p>}
          {inv.data && rows.length === 0 && <p className="p-4 text-sm text-ink-muted">No stock tracked yet. Say “I received 10 bags of rice” and Muyiwa will start counting.</p>}
          {rows.map((p) => {
            const s = stockOutlook(p, today);
            return (
              <button key={p.product_id} type="button" onClick={() => ask(`How long will my ${p.name} last?`)} className="flex w-full items-start gap-3 p-3.5 text-left hover:bg-canvas">
                <span className={cn("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full", s.tone === "bad" ? "bg-danger-50 text-danger-700" : s.tone === "warn" ? "bg-warning-50 text-warning-700" : "bg-canvas text-ink-muted")}>
                  {s.tone === "bad" ? <AlertTriangle className="h-4 w-4" aria-hidden /> : <Package className="h-4 w-4" aria-hidden />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-medium text-ink">{p.name}</span>
                    <span className="shrink-0 text-sm tabular-nums text-ink">{p.stock ?? "—"}{p.unit ? ` ${p.unit}` : ""}</span>
                  </span>
                  <span className={cn("block text-xs", s.tone === "bad" ? "text-danger-700" : s.tone === "warn" ? "text-warning-700" : "text-ink-subtle")}>{s.text}</span>
                </span>
              </button>
            );
          })}
        </Card>
      </section>

      <InsightsPanel businessId={businessId} />

      <section aria-label="Quick actions" className="flex flex-wrap gap-2 pb-2">
        {["Who owes me money?", "How much did I sell yesterday?", "Check my stock"].map((q) => (
          <button key={q} type="button" onClick={() => ask(q)} className="rounded-full border border-line bg-surface px-3.5 py-2 text-sm text-ink hover:bg-canvas active:scale-[0.98]">
            {q}
          </button>
        ))}
        {prefs.interactionMode === "voice" && <span className="self-center text-xs text-ink-subtle">…or just say it: tap Live on the Muyiwa tab.</span>}
      </section>
    </div>
  );
}
