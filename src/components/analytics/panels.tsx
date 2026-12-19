"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowRight, ArrowUp, ChevronDown, ChevronUp } from "lucide-react";
import type { Customers, CustomerStat, Inventory, Overview, Products } from "../../../supabase/functions/_shared/muyiwa/analytics/types";
import { delta } from "../../../supabase/functions/_shared/muyiwa/analytics/compare";
import { Card } from "@/components/ui/card";
import { cn, formatKobo } from "@/lib/utils";
import { NOTE_TEXT } from "@/lib/analytics/definition";
import { STATUS_TEXT, relativeDays } from "@/lib/analytics/text";
import { BarList } from "./charts";

export type DrillKind = "all" | "sale" | "repayment" | "expense";

function Money({ kobo, className }: { kobo: number | null | undefined; className?: string }) {
  return <span className={cn("tabular", className)}>{kobo === null || kobo === undefined ? "—" : formatKobo(kobo)}</span>;
}

function ChangeChip({ current, previous, label }: { current: number | null; previous: number | null | undefined; label: string }) {
  if (current === null || previous === null || previous === undefined) return null;
  const d = delta(current, previous);
  const Icon = d.direction === "up" || d.direction === "new" ? ArrowUp : d.direction === "down" ? ArrowDown : ArrowRight;
  const text = d.direction === "new" ? "new" : d.direction === "flat" ? "no change" : `${Math.abs(d.change_pct ?? 0)}%`;
  return (
    <p className="mt-1.5 flex items-center gap-1 text-xs text-ink-muted" title={`${formatKobo(previous)} ${label}`}>
      <Icon className="h-3 w-3" aria-hidden />
      <span className="tabular">{text}</span>
      <span>vs {label}: <span className="tabular">{formatKobo(previous)}</span></span>
    </p>
  );
}

type CardSpec = { key: string; label: string; help: string; value: number | null; prev?: number | null; drill?: DrillKind; to?: "customers" };

export function OverviewCards({ o, cmp, cmpLabel, onDrill, onGo }: {
  o: Overview; cmp?: Overview | null; cmpLabel?: string; onDrill: (kind: DrillKind, title: string) => void; onGo: (tab: "customers") => void;
}) {
  const gp = o.gross_profit;
  const cards: CardSpec[] = [
    { key: "revenue", label: "Revenue", help: `${o.sales_count} ${o.sales_count === 1 ? "sale" : "sales"}, cash and credit`, value: o.revenue_kobo, prev: cmp?.revenue_kobo, drill: "sale" },
    { key: "cash", label: "Cash received", help: "Paid at the time of sale plus repayments", value: o.cash_received_kobo, prev: cmp?.cash_received_kobo, drill: "repayment" },
    { key: "expenses", label: "Expenses", help: "Everything recorded as spent", value: o.expenses_kobo, prev: cmp?.expenses_kobo, drill: "expense" },
    { key: "result", label: "Operating result", help: "Revenue minus expenses (not net profit)", value: o.operating_result_kobo, prev: cmp?.operating_result_kobo, drill: "all" },
    { key: "debt", label: "Owed to you today", help: o.receivables ? `${o.receivables.customers_owing} ${o.receivables.customers_owing === 1 ? "customer owes" : "customers owe"} you` : "Not available for a product filter", value: o.receivables?.outstanding_kobo ?? null, to: "customers" },
    { key: "gp", label: "Gross profit (known costs)", help: gp.coverage_pct === null ? "No sales in this period" : `On ${gp.coverage_pct}% of revenue whose cost is recorded`, value: gp.covered_gross_profit_kobo },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
      {cards.map((c) => {
        const body = (
          <>
            <p className="text-sm font-medium text-ink-muted">{c.label}</p>
            <p className={cn("tabular mt-2 text-2xl font-semibold tracking-tight", c.value === null ? "text-ink-subtle" : "text-ink")}>{c.value === null ? "—" : formatKobo(c.value)}</p>
            <p className="mt-1 text-xs text-ink-subtle">{c.help}</p>
            {cmp && c.prev !== undefined && <ChangeChip current={c.value} previous={c.prev} label={cmpLabel ?? "earlier"} />}
          </>
        );
        const click = c.drill ? () => onDrill(c.drill!, c.label) : c.to ? () => onGo(c.to!) : undefined;
        return (
          <Card key={c.key} className="p-0">
            {click ? (
              <button type="button" onClick={click} className="block w-full rounded-[inherit] p-4 text-left hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 sm:p-5" aria-label={`${c.label}: open the records behind this`}>{body}</button>
            ) : <div className="p-4 sm:p-5">{body}</div>}
          </Card>
        );
      })}
    </div>
  );
}

export function Notes({ codes }: { codes: string[] }) {
  const texts = codes.map((c) => NOTE_TEXT[c]).filter(Boolean);
  if (!texts.length) return null;
  return (
    <ul className="space-y-1 text-xs leading-relaxed text-ink-muted">
      {texts.map((t) => <li key={t} className="flex gap-2"><span aria-hidden>•</span><span>{t}</span></li>)}
    </ul>
  );
}

export function Definitions() {
  return (
    <details className="rounded-lg border border-line bg-canvas px-4 py-3 text-sm text-ink-muted">
      <summary className="cursor-pointer font-medium text-ink">How these figures are defined</summary>
      <dl className="mt-3 space-y-2">
        <div><dt className="font-medium text-ink">Revenue</dt><dd>The value of confirmed sales in the period, whether or not they were paid yet.</dd></div>
        <div><dt className="font-medium text-ink">Cash received</dt><dd>What customers paid when buying, plus repayments received in the period.</dd></div>
        <div><dt className="font-medium text-ink">Owed to you</dt><dd>Unpaid balances on sales, as of today.</dd></div>
        <div><dt className="font-medium text-ink">Operating result</dt><dd>Revenue minus recorded expenses. Stock purchases count as expenses and aren&apos;t matched to the goods sold, so this is not net profit.</dd></div>
        <div><dt className="font-medium text-ink">Gross profit (known costs)</dt><dd>Sale value minus cost, only for sale lines linked to a product that has a cost, using today&apos;s cost. Never estimated for the rest.</dd></div>
      </dl>
    </details>
  );
}

// ── tables ───────────────────────────────────────────────────────────────
function SortHead<K extends string>({ k, sort, set, children, right }: { k: K; sort: { k: K; dir: 1 | -1 }; set: (s: { k: K; dir: 1 | -1 }) => void; children: React.ReactNode; right?: boolean }) {
  const active = sort.k === k;
  return (
    <th scope="col" aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className={cn("px-3 py-2 font-medium", right && "text-right")}>
      <button type="button" onClick={() => set({ k, dir: active ? (sort.dir === 1 ? -1 : 1) : -1 })} className="inline-flex items-center gap-1 hover:text-ink">
        {children}
        {active && (sort.dir === 1 ? <ChevronUp className="h-3 w-3" aria-hidden /> : <ChevronDown className="h-3 w-3" aria-hidden />)}
      </button>
    </th>
  );
}

export function ProductsPanel({ data, onPick }: { data: Products; onPick: (productId: string) => void }) {
  type K = "name" | "revenue" | "quantity" | "last";
  const [sort, setSort] = useState<{ k: K; dir: 1 | -1 }>({ k: "revenue", dir: -1 });
  const rows = useMemo(() => [...data.products].sort((a, b) => {
    const v = sort.k === "name" ? a.name.localeCompare(b.name) : sort.k === "revenue" ? a.revenue_kobo - b.revenue_kobo : sort.k === "quantity" ? a.quantity - b.quantity : a.last_sold.localeCompare(b.last_sold);
    return v * sort.dir;
  }), [data.products, sort]);
  if (data.products.length === 0 && data.unsold_in_stock.length === 0) return <p className="py-8 text-center text-sm text-ink-muted">No product sales in this period.</p>;
  const top = [...data.products].sort((a, b) => b.revenue_kobo - a.revenue_kobo).slice(0, 6);
  return (
    <div className="space-y-6">
      {top.length > 0 && (
        <Card className="p-4 sm:p-5">
          <h3 className="mb-3 text-sm font-semibold text-ink">Best sellers by revenue</h3>
          <BarList rows={top.map((p) => ({ key: p.key, label: p.name, value: p.revenue_kobo, sub: `${p.quantity} sold${p.unit ? ` (${p.unit})` : ""}`, onClick: p.product_id ? () => onPick(p.product_id!) : undefined }))} />
        </Card>
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full min-w-[34rem] text-sm">
          <caption className="sr-only">Products sold in this period</caption>
          <thead className="border-b border-line bg-canvas text-left text-xs text-ink-muted">
            <tr>
              <SortHead k="name" sort={sort} set={setSort}>Product</SortHead>
              <SortHead k="quantity" sort={sort} set={setSort} right>Qty sold</SortHead>
              <SortHead k="revenue" sort={sort} set={setSort} right>Revenue</SortHead>
              <th scope="col" className="px-3 py-2 text-right font-medium">Avg price</th>
              <SortHead k="last" sort={sort} set={setSort} right>Last sold</SortHead>
              <th scope="col" className="px-3 py-2 text-right font-medium">In stock</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((p) => (
              <tr key={p.key}>
                <td className="px-3 py-2">
                  {p.product_id ? <button type="button" onClick={() => onPick(p.product_id!)} className="text-left font-medium text-ink hover:underline">{p.name}</button> : <span className="text-ink">{p.name}</span>}
                  {!p.linked && <span className="ml-2 text-xs text-ink-subtle">typed, not linked</span>}
                </td>
                <td className="tabular px-3 py-2 text-right">{p.quantity}</td>
                <td className="px-3 py-2 text-right"><Money kobo={p.revenue_kobo} /></td>
                <td className="px-3 py-2 text-right"><Money kobo={p.avg_unit_price_kobo} /></td>
                <td className="px-3 py-2 text-right text-ink-muted">{p.last_sold}</td>
                <td className="tabular px-3 py-2 text-right text-ink-muted">{p.stock ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.unsold_in_stock.length > 0 && (
        <Card className="p-4 sm:p-5">
          <h3 className="text-sm font-semibold text-ink">In stock but not sold in this period</h3>
          <p className="mt-0.5 text-xs text-ink-muted">Possible slow movers. Stock figures are the ones you entered.</p>
          <ul className="mt-3 divide-y divide-line text-sm">
            {data.unsold_in_stock.map((u) => (
              <li key={u.product_id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 truncate text-ink">{u.name}</span>
                <span className="shrink-0 text-xs text-ink-muted"><span className="tabular">{u.stock}</span> {u.unit ?? "in stock"} · last sold {u.last_sold_ever ?? "never"}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

export function CustomersPanel({ data, onPick }: { data: Customers; onPick: (customerId: string) => void }) {
  type K = "name" | "bought" | "owes" | "recency";
  const [sort, setSort] = useState<{ k: K; dir: 1 | -1 }>({ k: "bought", dir: -1 });
  const [show, setShow] = useState<"all" | "owing" | "inactive">("all");
  const rows = useMemo(() => {
    const f = data.customers.filter((c) => show === "all" || (show === "owing" ? (c.outstanding_kobo ?? 0) > 0 : (c.days_since_last ?? Infinity) >= 30));
    const val = (c: CustomerStat) => sort.k === "name" ? c.name : sort.k === "bought" ? c.bought_kobo : sort.k === "owes" ? c.outstanding_kobo ?? 0 : c.days_since_last ?? 1e9;
    return f.sort((a, b) => { const x = val(a), y = val(b); return (typeof x === "string" ? x.localeCompare(y as string) : (x as number) - (y as number)) * sort.dir; });
  }, [data.customers, sort, show]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Customer filter">
        {([["all", "Everyone"], ["owing", "Owe you"], ["inactive", "No purchase in 30+ days"]] as const).map(([v, l]) => (
          <button key={v} type="button" aria-pressed={show === v} onClick={() => setShow(v)} className={cn("rounded-full border px-3 py-1 text-sm", show === v ? "border-brand-600 bg-brand-50 text-brand-700" : "border-line-strong text-ink-muted hover:bg-canvas")}>{l}</button>
        ))}
      </div>
      {rows.length === 0 ? <p className="py-8 text-center text-sm text-ink-muted">No customers match.</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">Customer purchasing and repayments</caption>
            <thead className="border-b border-line bg-canvas text-left text-xs text-ink-muted">
              <tr>
                <SortHead k="name" sort={sort} set={setSort}>Customer</SortHead>
                <th scope="col" className="px-3 py-2 text-right font-medium">Purchases</th>
                <SortHead k="bought" sort={sort} set={setSort} right>Bought</SortHead>
                <th scope="col" className="px-3 py-2 text-right font-medium">Repaid</th>
                <SortHead k="owes" sort={sort} set={setSort} right>Owes today</SortHead>
                <SortHead k="recency" sort={sort} set={setSort} right>Last purchase</SortHead>
                <th scope="col" className="px-3 py-2 text-right font-medium">Buys every</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((c) => (
                <tr key={c.customer_id}>
                  <td className="px-3 py-2"><button type="button" onClick={() => onPick(c.customer_id)} className="text-left font-medium text-ink hover:underline">{c.name}</button></td>
                  <td className="tabular px-3 py-2 text-right">{c.purchases}</td>
                  <td className="px-3 py-2 text-right"><Money kobo={c.bought_kobo} /></td>
                  <td className="px-3 py-2 text-right"><Money kobo={c.repaid_kobo} /></td>
                  <td className="px-3 py-2 text-right"><Money kobo={c.outstanding_kobo} className={(c.outstanding_kobo ?? 0) > 0 ? "font-semibold text-ink" : "text-ink-muted"} /></td>
                  <td className="px-3 py-2 text-right text-ink-muted">{relativeDays(c.days_since_last)}</td>
                  <td className="tabular px-3 py-2 text-right text-ink-muted">{c.avg_gap_days === null ? "—" : `${c.avg_gap_days} ${c.avg_gap_days === 1 ? "day" : "days"}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function InventoryPanel({ data }: { data: Inventory }) {
  const need = data.products.filter((p) => p.status === "out" || p.status === "low");
  if (data.products.length === 0) return <p className="py-8 text-center text-sm text-ink-muted">No products yet. Add products under Customers &amp; Stock.</p>;
  return (
    <div className="space-y-4">
      {need.length > 0 && (
        <Card className="border-warning-200 bg-warning-50 p-4 text-sm text-warning-700">
          <p className="font-semibold">{need.length} {need.length === 1 ? "product needs" : "products need"} restocking attention</p>
          <p className="mt-1">{need.map((p) => p.name).join(", ")}</p>
        </Card>
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full min-w-[34rem] text-sm">
          <caption className="sr-only">Stock levels and sales speed</caption>
          <thead className="border-b border-line bg-canvas text-left text-xs text-ink-muted">
            <tr><th scope="col" className="px-3 py-2 font-medium">Product</th><th scope="col" className="px-3 py-2 text-right font-medium">In stock</th><th scope="col" className="px-3 py-2 font-medium">Status</th><th scope="col" className="px-3 py-2 text-right font-medium">Sold, last 30 days</th><th scope="col" className="px-3 py-2 text-right font-medium">Days of cover</th></tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.products.map((p) => (
              <tr key={p.product_id}>
                <td className="px-3 py-2 font-medium text-ink">{p.name}</td>
                <td className="tabular px-3 py-2 text-right">{p.stock ?? "—"}{p.stock !== null && p.unit ? <span className="text-ink-subtle"> {p.unit}</span> : null}</td>
                <td className="px-3 py-2"><span className={cn("rounded-full border px-2 py-0.5 text-xs", p.status === "out" || p.status === "low" ? "border-warning-200 bg-warning-50 text-warning-700" : "border-line text-ink-muted")}>{STATUS_TEXT[p.status]}</span></td>
                <td className="tabular px-3 py-2 text-right text-ink-muted">{p.sold_last_30_days}</td>
                <td className="tabular px-3 py-2 text-right text-ink-muted">{p.days_of_cover === null ? "—" : p.days_of_cover}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Notes codes={data.notes} />
    </div>
  );
}
