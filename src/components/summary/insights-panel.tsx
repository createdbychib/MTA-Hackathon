"use client";

// Proactive insights (Prototype 1.4). Every observation is CALCULATED in code from database
// results (three read-only queries, loaded in parallel). Nothing here is written by AI and
// nothing is predicted. Each source loads independently: if one fails, the others still show
// and the panel says which part is missing. Actions only open a conversation with Muyiwa;
// anything that would change records still goes through its confirmation card.

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, HandCoins, Lightbulb, Package, RefreshCw, TrendingDown, TrendingUp } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { addDays, lagosToday } from "@/lib/analytics/ranges";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { cn, formatKobo } from "@/lib/utils";

type Ov = { revenue_kobo: number; sales_count: number; credit_given_kobo: number | null; expenses_kobo: number | null };
type Debtor = { name: string; outstanding_kobo: number };
type StockRow = { name: string; quantity: number | null; unit: string | null; low: boolean; low_stock_threshold: number | null };
type Slot<T> = { state: "loading" } | { state: "ok"; data: T } | { state: "error" };

type Insight = { id: string; icon: React.ReactNode; tone: "good" | "warn" | "neutral"; fact: string; action?: { label: string; ask: string } };

export function computeInsights(week: Ov | null, prev: Ov | null, debtors: Debtor[] | null, stock: StockRow[] | null): Insight[] {
  const out: Insight[] = [];
  if (week && prev && week.sales_count > 0 && prev.revenue_kobo > 0) {
    const pct = Math.round(((week.revenue_kobo - prev.revenue_kobo) / prev.revenue_kobo) * 100);
    const up = pct >= 0;
    out.push({
      id: "trend",
      icon: up ? <TrendingUp className="h-4 w-4" aria-hidden /> : <TrendingDown className="h-4 w-4" aria-hidden />,
      tone: pct >= 5 ? "good" : pct <= -5 ? "warn" : "neutral",
      fact: `Sales in the last 7 days: ${formatKobo(week.revenue_kobo)} from ${week.sales_count} ${week.sales_count === 1 ? "sale" : "sales"} — ${pct === 0 ? "the same as" : `${up ? "up" : "down"} ${Math.abs(pct)}% on`} the 7 days before (${formatKobo(prev.revenue_kobo)}).`,
      action: { label: "Ask why", ask: "Compare this week with last week" },
    });
  } else if (week && week.sales_count > 0) {
    out.push({ id: "trend", icon: <TrendingUp className="h-4 w-4" aria-hidden />, tone: "neutral", fact: `Sales in the last 7 days: ${formatKobo(week.revenue_kobo)} from ${week.sales_count} ${week.sales_count === 1 ? "sale" : "sales"}. No sales the 7 days before to compare with.` });
  }
  if (week && week.revenue_kobo > 0 && (week.credit_given_kobo ?? 0) > 0) {
    const share = Math.round(((week.credit_given_kobo ?? 0) / week.revenue_kobo) * 100);
    if (share >= 30) {
      out.push({ id: "credit", icon: <HandCoins className="h-4 w-4" aria-hidden />, tone: "warn", fact: `${share}% of the last 7 days' sales (${formatKobo(week.credit_given_kobo ?? 0)}) were on credit.`, action: { label: "Who owes me?", ask: "Who owes me?" } });
    }
  }
  if (debtors && debtors.length) {
    const owing = debtors.filter((d) => d.outstanding_kobo > 0).sort((a, b) => b.outstanding_kobo - a.outstanding_kobo);
    if (owing.length) {
      const total = owing.reduce((s, d) => s + d.outstanding_kobo, 0);
      const top = owing[0];
      out.push({
        id: "debt",
        icon: <HandCoins className="h-4 w-4" aria-hidden />,
        tone: "warn",
        fact: `${owing.length} ${owing.length === 1 ? "customer owes" : "customers owe"} ${formatKobo(total)}. ${top.name} owes the most: ${formatKobo(top.outstanding_kobo)}.`,
        action: { label: `Remind ${top.name}`, ask: `Remind ${top.name} to pay` },
      });
    }
  }
  if (stock) {
    const low = stock.filter((r) => r.low);
    if (low.length) {
      const names = low.slice(0, 3).map((r) => `${r.name} (${r.quantity ?? 0}${r.unit ? ` ${r.unit}` : ""})`).join(", ");
      out.push({ id: "stock", icon: <Package className="h-4 w-4" aria-hidden />, tone: "warn", fact: `Running low: ${names}${low.length > 3 ? ` and ${low.length - 3} more` : ""}.`, action: { label: "Check stock", ask: "Check my stock" } });
    }
  }
  return out;
}

export function InsightsPanel({ businessId }: { businessId: string }) {
  const router = useRouter();
  const m = useMuyiwa();
  const [week, setWeek] = useState<Slot<Ov>>({ state: "loading" });
  const [prev, setPrev] = useState<Slot<Ov>>({ state: "loading" });
  const [debtors, setDebtors] = useState<Slot<Debtor[]>>({ state: "loading" });
  const [stock, setStock] = useState<Slot<StockRow[]>>({ state: "loading" });

  const load = useCallback(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const today = lagosToday();
    const from = addDays(today, -6);
    setWeek({ state: "loading" });
    setPrev({ state: "loading" });
    setDebtors({ state: "loading" });
    setStock({ state: "loading" });
    // Independent, read-only, in parallel: one failure never hides the others.
    void supabase.rpc("analytics_overview", { p_business_id: businessId, p_from: from, p_to: today })
      .then(({ data, error }) => setWeek(error || !data ? { state: "error" } : { state: "ok", data: data as unknown as Ov }));
    void supabase.rpc("analytics_overview", { p_business_id: businessId, p_from: addDays(from, -7), p_to: addDays(from, -1) })
      .then(({ data, error }) => setPrev(error || !data ? { state: "error" } : { state: "ok", data: data as unknown as Ov }));
    void supabase.rpc("get_customer_balances", { p_business_id: businessId })
      .then(({ data, error }) => setDebtors(error || !data ? { state: "error" } : { state: "ok", data: data as unknown as Debtor[] }));
    void supabase.rpc("get_stock_overview", { p_business_id: businessId })
      .then(({ data, error }) => setStock(error || !data ? { state: "error" } : { state: "ok", data: ((data as unknown as { products: StockRow[] }).products ?? []) }));
  }, [businessId]);
  useEffect(load, [load]);

  const val = <T,>(s: Slot<T>) => (s.state === "ok" ? s.data : null);
  const loading = [week, prev, debtors, stock].some((s) => s.state === "loading");
  const failed = [week, debtors, stock].filter((s) => s.state === "error").length;
  const insights = computeInsights(val(week), val(prev), val(debtors), val(stock));

  async function ask(text: string) {
    router.push("/assistant");
    await m.sendText(text);
  }

  return (
    <section aria-labelledby="insights-heading" className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 id="insights-heading" className="text-sm font-semibold uppercase tracking-wide text-ink-subtle">Insights</h2>
        <button type="button" onClick={load} disabled={loading} className="inline-flex items-center gap-1 text-xs text-ink-muted hover:text-ink disabled:opacity-50">
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden />Refresh
        </button>
      </div>
      <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4" aria-busy={loading}>
        {loading && insights.length === 0 ? (
          <p className="text-sm text-ink-muted">Calculating from your records…</p>
        ) : insights.length === 0 && failed === 0 ? (
          <p className="text-sm text-ink-muted">Nothing stands out yet. Insights appear as you record sales, debts and stock.</p>
        ) : (
          <ul className="space-y-3">
            {insights.map((i) => (
              <li key={i.id} className="flex gap-3">
                <span className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full", i.tone === "good" ? "bg-brand-50 text-brand-700" : i.tone === "warn" ? "bg-warning-50 text-warning-700" : "bg-canvas text-ink-muted")}>{i.icon}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-ink">{i.fact}</p>
                  {i.action && (
                    <button type="button" onClick={() => void ask(i.action!.ask)} className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
                      <Lightbulb className="h-3 w-3" aria-hidden />Suggestion: {i.action.label}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {failed > 0 && !loading && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-warning-700" role="status">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden />Part of this couldn&apos;t be loaded{stock.state === "error" ? " (stock needs the latest database update)" : ""}. The rest is up to date — tap Refresh to try again.
          </p>
        )}
        <p className="mt-3 text-[11px] text-ink-subtle">Facts are calculated from your saved records. Suggestions are only suggestions; nothing changes until you confirm it.</p>
      </div>
    </section>
  );
}
