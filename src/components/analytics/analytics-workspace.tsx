"use client";

import { useMemo, useState } from "react";
import { Download, Bookmark, RotateCcw } from "lucide-react";
import type { SavedReport } from "../../../supabase/functions/_shared/muyiwa/analytics/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import * as api from "@/lib/analytics/api";
import { toCsv, nairaCell, type Cell } from "@/lib/analytics/csv";
import { DEFAULT_STATE, fromDefinition, toDefinition, type ViewState } from "@/lib/analytics/definition";
import { PRESETS, compareRange, describePeriod, lagosToday, presetIdOf, resolvePeriod, safeBucket } from "@/lib/analytics/ranges";
import { useLoad } from "@/lib/analytics/use-load";
import { combineLoads, GENERIC_LOAD_ERROR } from "@/lib/analytics/load-status";
import { formatKobo } from "@/lib/utils";
import { SERIES_COLOR, TrendChart } from "./charts";
import { ForecastPanel } from "./forecast-panel";
import { CustomersPanel, Definitions, InventoryPanel, Notes, OverviewCards, ProductsPanel, type DrillKind } from "./panels";
import { ReportsPanel, SaveReportDialog } from "./reports-panel";

type Tab = "overview" | "trend" | "products" | "customers" | "inventory" | "forecast" | "reports";
const TABS: { value: Tab; label: string }[] = [
  { value: "overview", label: "Overview" }, { value: "trend", label: "Trend" }, { value: "products", label: "Products" },
  { value: "customers", label: "Customers" }, { value: "inventory", label: "Stock" }, { value: "forecast", label: "Forecast" }, { value: "reports", label: "Saved" },
];
type Option = { id: string; name: string };

function download(filename: string, rows: Cell[][]) {
  const blob = new Blob(["\uFEFF" + toCsv(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AnalyticsWorkspace({ businessId, customers, products, initial }: { businessId: string; customers: Option[]; products: Option[]; initial?: { tab: Tab; state: ViewState } }) {
  const today = useMemo(() => lagosToday(), []);
  const [state, setState] = useState<ViewState>(initial?.state ?? DEFAULT_STATE);
  const [tab, setTab] = useState<Tab>(initial?.tab ?? "overview");
  const [custom, setCustom] = useState({ from: today, to: today });
  const [drill, setDrill] = useState<{ title: string; from: string; to: string; kind: DrillKind } | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [reportsVersion, setReportsVersion] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  const range = resolvePeriod(state.period, today);
  const bucket = safeBucket(range, state.bucket);
  const cmp = compareRange(range, state.compare);
  const scope = { businessId, customerId: state.customerId, productId: state.productId };
  const sk = `${businessId}|${range.from}|${range.to}|${state.customerId}|${state.productId}`;

  const needsOverview = tab === "overview";
  const ov = useLoad(needsOverview || tab === "trend" ? `ov|${sk}` : null, () => api.overview(scope, range.from, range.to));
  const ovCmp = useLoad(cmp && (needsOverview || tab === "trend") ? `ovc|${businessId}|${cmp.from}|${cmp.to}|${state.customerId}|${state.productId}` : null, () => api.overview(scope, cmp!.from, cmp!.to));
  const series = useLoad(tab === "overview" || tab === "trend" ? `ts|${sk}|${bucket}` : null, () => api.timeseries(scope, range.from, range.to, bucket));
  const seriesCmp = useLoad(cmp && tab === "trend" ? `tsc|${businessId}|${cmp.from}|${cmp.to}|${state.customerId}|${state.productId}|${bucket}` : null, () => api.timeseries(scope, cmp!.from, cmp!.to, bucket));
  const prods = useLoad(tab === "products" ? `pr|${businessId}|${range.from}|${range.to}|${state.customerId}` : null, () => api.products(scope, range.from, range.to));
  const custs = useLoad(tab === "customers" ? `cu|${sk}` : null, () => api.customers(scope, range.from, range.to));
  const inv = useLoad(tab === "inventory" ? `inv|${businessId}` : null, () => api.inventory(businessId));

  const filtered = state.customerId !== null || state.productId !== null;
  const set = (patch: Partial<ViewState>) => setState((s) => ({ ...s, ...patch }));
  const cmpLabel = state.compare === "last_year" ? "last year" : "previous period";
  const nameOf = (list: Option[], id: string | null) => list.find((x) => x.id === id)?.name;

  const view = tab === "overview" ? "overview" : tab === "trend" ? "trend" : tab === "products" ? "products" : tab === "customers" ? "customers" : tab === "inventory" ? "inventory" : null;
  const definition = view ? toDefinition(state, view, bucket) : null;

  function exportCurrent() {
    const d = `${range.from}_${range.to}`;
    if (tab === "overview" && ov.data) {
      const o = ov.data;
      download(`mta-overview-${d}.csv`, [["metric", "naira"], ["Revenue", nairaCell(o.revenue_kobo)], ["Cash received", nairaCell(o.cash_received_kobo)], ["Expenses", nairaCell(o.expenses_kobo)], ["Operating result", nairaCell(o.operating_result_kobo)], ["Owed to you today", nairaCell(o.receivables?.outstanding_kobo)], ["Gross profit on known costs", nairaCell(o.gross_profit.covered_gross_profit_kobo)]]);
    } else if (tab === "trend" && series.data) {
      download(`mta-trend-${d}.csv`, [["period_start", "period_end", "complete", "sales", "revenue", "cash_received", "expenses"], ...series.data.buckets.map((b) => [b.from, b.to, b.complete, b.sales_count, nairaCell(b.revenue_kobo), nairaCell(b.cash_received_kobo), nairaCell(b.expenses_kobo)])]);
    } else if (tab === "products" && prods.data) {
      download(`mta-products-${d}.csv`, [["product", "linked", "quantity", "revenue", "avg_unit_price", "last_sold", "stock"], ...prods.data.products.map((p) => [p.name, p.linked, p.quantity, nairaCell(p.revenue_kobo), nairaCell(p.avg_unit_price_kobo), p.last_sold, p.stock])]);
    } else if (tab === "customers" && custs.data) {
      download(`mta-customers-${d}.csv`, [["customer", "purchases", "bought", "repaid", "owes_today", "last_purchase", "avg_days_between_purchases"], ...custs.data.customers.map((c) => [c.name, c.purchases, nairaCell(c.bought_kobo), nairaCell(c.repaid_kobo), nairaCell(c.outstanding_kobo), c.last_purchase, c.avg_gap_days])]);
    } else if (tab === "inventory" && inv.data) {
      download(`mta-stock-${inv.data.as_of}.csv`, [["product", "stock", "status", "sold_last_30_days", "days_of_cover"], ...inv.data.products.map((p) => [p.name, p.stock, p.status, p.sold_last_30_days, p.days_of_cover])]);
    }
  }
  const exportable = tab !== "reports" && tab !== "forecast";

  function openSaved(r: SavedReport) {
    setState(fromDefinition(r.definition));
    const v = r.definition.view;
    setTab(v === "overview" || v === "trend" || v === "products" || v === "customers" || v === "inventory" ? v : "trend");
  }

  const first = tab === "overview" || tab === "trend" ? ov : tab === "products" ? prods : tab === "customers" ? custs : tab === "inventory" ? inv : null;
  // Everything the open tab shows, so a failed or slow chart or comparison is reported, not silently missing.
  const needed = tab === "overview" ? [ov, series, ...(cmp ? [ovCmp] : [])] : tab === "trend" ? [ov, series, ...(cmp ? [seriesCmp] : [])] : first ? [first] : [];
  const status = combineLoads(needed);

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 px-4 py-6 md:px-8 md:py-8">
      <PageHeader
        title="Analytics"
        description={`${describePeriod(state.period)} · ${range.from} to ${range.to} · Lagos time`}
        action={
          <div className="flex gap-2">
            {definition && <Button variant="secondary" size="sm" onClick={() => setSaveOpen(true)}><Bookmark className="h-4 w-4" aria-hidden />Save</Button>}
            {exportable && <Button variant="secondary" size="sm" onClick={exportCurrent} disabled={!first?.data}><Download className="h-4 w-4" aria-hidden />CSV</Button>}
          </div>
        }
      />

      {tab !== "reports" && tab !== "inventory" && (
        <Card className="p-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Select label="Period" value={presetIdOf(state.period)} onChange={(e) => {
              const id = e.target.value;
              if (id === "custom") set({ period: { type: "fixed", from: custom.from, to: custom.to } });
              else { const p = PRESETS.find((x) => x.id === id); if (p) set({ period: p.period }); }
            }}>
              {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              <option value="custom">Custom dates…</option>
              {presetIdOf(state.period) === "other" && <option value="other">{describePeriod(state.period)}</option>}
            </Select>
            {tab !== "forecast" && (
              <Select label="Compare with" value={state.compare} onChange={(e) => set({ compare: e.target.value as ViewState["compare"] })}>
                <option value="none">Nothing</option><option value="previous_period">Previous period</option><option value="last_year">Same dates last year</option>
              </Select>
            )}
            <Select label="Customer" value={state.customerId ?? ""} onChange={(e) => set({ customerId: e.target.value || null })}>
              <option value="">All customers</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            {tab !== "products" && (
              <Select label="Product" value={state.productId ?? ""} onChange={(e) => set({ productId: e.target.value || null })}>
                <option value="">All products</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            )}
          </div>
          {state.period.type === "fixed" && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Input type="date" label="From" max={today} value={state.period.from} onChange={(e) => { const v = { ...custom, from: e.target.value }; setCustom(v); if (v.from && v.to && v.from <= v.to) set({ period: { type: "fixed", from: v.from, to: v.to } }); }} />
              <Input type="date" label="To" max={today} value={state.period.to} onChange={(e) => { const v = { ...custom, to: e.target.value }; setCustom(v); if (v.from && v.to && v.from <= v.to) set({ period: { type: "fixed", from: v.from, to: v.to } }); }} />
            </div>
          )}
          {filtered && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-ink-muted">
              <span>Showing:</span>
              {state.customerId && <span className="rounded-full border border-line px-2.5 py-0.5 text-ink">{nameOf(customers, state.customerId)}</span>}
              {state.productId && <span className="rounded-full border border-line px-2.5 py-0.5 text-ink">{nameOf(products, state.productId)}</span>}
              <button type="button" onClick={() => set({ customerId: null, productId: null })} className="inline-flex items-center gap-1 text-brand-700 hover:underline"><RotateCcw className="h-3 w-3" aria-hidden />Clear filters</button>
            </div>
          )}
        </Card>
      )}

      <SegmentedTabs label="Analytics sections" idPrefix="an" options={TABS} value={tab} onChange={setTab} />

      <div role="tabpanel" id={`an-panel-${tab}`} aria-labelledby={`an-tab-${tab}`} aria-busy={status.busy} className="space-y-4">
        {status.kind === "error" && (
          <Notice tone="danger">
            {status.partial ? "Part of this page couldn't be loaded. " : ""}{status.partial && status.message === GENERIC_LOAD_ERROR ? "Please try again." : status.message}{" "}
            <button type="button" className="font-medium underline" onClick={status.retry}>Try again</button>
          </Notice>
        )}
        {status.kind === "stale_error" && (
          <Notice tone="warning">
            {status.reason === "refresh"
              ? "We couldn't refresh these figures. You're seeing the last ones that loaded, which may be out of date."
              : "We couldn't load figures for what you chose. You're still seeing the ones for your previous choice."}{" "}
            <button type="button" className="font-medium underline" onClick={status.retry}>Try again</button>
          </Notice>
        )}
        {status.kind === "updating" && <p className="text-xs text-ink-subtle" role="status">Updating…</p>}
        {status.kind === "loading" && <p className="py-10 text-center text-sm text-ink-muted" role="status">Calculating from your records…</p>}

        <div className={status.dim ? "opacity-60 transition-opacity" : undefined}>
          {tab === "overview" && ov.data && (
            <div className="space-y-4">
              {ov.data.sales_count === 0 && ov.data.expenses_kobo === 0 && ov.data.repayments_received_kobo === 0 && <Notice>No records in this period. Try a longer period, or record a sale with Muyiwa.</Notice>}
              <OverviewCards o={ov.data} cmp={state.compare !== "none" ? ovCmp.data : null} cmpLabel={cmpLabel}
                onDrill={(kind, title) => setDrill({ title, from: range.from, to: range.to, kind })} onGo={(t) => setTab(t)} />
              {series.data && series.data.buckets.length > 0 && (
                <Card className="p-4 sm:p-5">
                  <h3 className="mb-2 text-sm font-semibold text-ink">Revenue{ov.data.expenses_kobo !== null && " and expenses"}, by {bucket}</h3>
                  <TrendChart bucketKind={bucket} buckets={series.data.buckets}
                    series={[{ key: "revenue", label: "Revenue", color: SERIES_COLOR.revenue, value: (b) => b.revenue_kobo }, ...(ov.data.expenses_kobo !== null ? [{ key: "expenses", label: "Expenses", color: SERIES_COLOR.expenses, value: (b: { expenses_kobo: number | null }) => b.expenses_kobo }] : [])]}
                    onSelect={(i) => { const b = series.data!.buckets[i]; setDrill({ title: `${b.from}${b.from === b.to ? "" : ` to ${b.to}`}`, from: b.from, to: b.to, kind: "all" }); }} />
                </Card>
              )}
              <Definitions />
              <Notes codes={ov.data.notes} />
            </div>
          )}

          {tab === "trend" && series.data && ov.data && (
            <div className="space-y-4">
              <Card className="p-4 sm:p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-ink">By {bucket}</h3>
                  <label className="flex items-center gap-2 text-sm text-ink-muted">Group by
                    <select aria-label="Group by" value={state.bucket} onChange={(e) => set({ bucket: e.target.value as ViewState["bucket"] })} className="h-9 rounded-lg border border-line-strong bg-surface px-2 text-sm text-ink">
                      <option value="auto">Automatic</option><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option>
                    </select>
                  </label>
                </div>
                <TrendChart bucketKind={bucket} buckets={series.data.buckets}
                  series={[
                    { key: "revenue", label: "Revenue", color: SERIES_COLOR.revenue, value: (b) => b.revenue_kobo },
                    ...(ov.data.cash_received_kobo !== null ? [{ key: "cash", label: "Cash received", color: SERIES_COLOR.cash, value: (b: { cash_received_kobo: number | null }) => b.cash_received_kobo }] : []),
                    ...(ov.data.expenses_kobo !== null ? [{ key: "expenses", label: "Expenses", color: SERIES_COLOR.expenses, value: (b: { expenses_kobo: number | null }) => b.expenses_kobo }] : []),
                  ]}
                  compare={cmp && seriesCmp.data ? { label: `Revenue, ${cmpLabel}`, values: seriesCmp.data.buckets.map((b) => b.revenue_kobo) } : null}
                  onSelect={(i) => { const b = series.data!.buckets[i]; setDrill({ title: `${b.from}${b.from === b.to ? "" : ` to ${b.to}`}`, from: b.from, to: b.to, kind: "all" }); }} />
                {cmp && <p className="mt-2 text-xs text-ink-subtle">The dashed line is revenue for {cmp.from} to {cmp.to}, lined up period by period.</p>}
              </Card>
              <details className="rounded-lg border border-line bg-surface">
                <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-ink">Show as a table</summary>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[32rem] text-sm">
                    <thead className="border-y border-line bg-canvas text-left text-xs text-ink-muted"><tr><th className="px-3 py-2 font-medium">Period</th><th className="px-3 py-2 text-right font-medium">Sales</th><th className="px-3 py-2 text-right font-medium">Revenue</th><th className="px-3 py-2 text-right font-medium">Cash received</th><th className="px-3 py-2 text-right font-medium">Expenses</th></tr></thead>
                    <tbody className="divide-y divide-line">
                      {series.data.buckets.map((b) => (
                        <tr key={b.bucket_start}><td className="px-3 py-2">{b.from}{b.from !== b.to && ` – ${b.to}`}{!b.complete && <span className="ml-2 text-xs text-ink-subtle">in progress</span>}</td><td className="tabular px-3 py-2 text-right">{b.sales_count}</td><td className="tabular px-3 py-2 text-right">{formatKobo(b.revenue_kobo)}</td><td className="tabular px-3 py-2 text-right">{b.cash_received_kobo === null ? "—" : formatKobo(b.cash_received_kobo)}</td><td className="tabular px-3 py-2 text-right">{b.expenses_kobo === null ? "—" : formatKobo(b.expenses_kobo)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
              <Notes codes={ov.data.notes} />
            </div>
          )}

          {tab === "products" && prods.data && <ProductsPanel data={prods.data} onPick={(id) => { set({ productId: id }); setTab("trend"); }} />}
          {tab === "customers" && custs.data && <CustomersPanel data={custs.data} onPick={(id) => { set({ customerId: id }); setTab("overview"); }} />}
          {tab === "inventory" && inv.data && <InventoryPanel data={inv.data} />}
        </div>

        {tab === "forecast" && <ForecastPanel businessId={businessId} customerId={state.customerId} productId={state.productId} onExport={(rows) => download("mta-forecast.csv", rows)} />}
        {tab === "reports" && <ReportsPanel businessId={businessId} refreshKey={reportsVersion} onOpenInWorkspace={openSaved} />}
      </div>

      {drill && <DrillDialog scope={scope} drill={drill} onClose={() => setDrill(null)} />}
      {saveOpen && definition && (
        <SaveReportDialog open onClose={() => setSaveOpen(false)} businessId={businessId} definition={definition}
          suggestedTitle={`${TABS.find((t) => t.value === tab)!.label} · ${describePeriod(state.period)}`}
          onSaved={(r) => { setReportsVersion((v) => v + 1); setToast(`Saved “${r.title}”. Find it under Saved.`); setTimeout(() => setToast(null), 5000); }} />
      )}
      {toast && <div role="status" className="fixed inset-x-4 bottom-24 z-40 mx-auto max-w-sm rounded-lg bg-ink px-4 py-3 text-sm text-white shadow-lg md:bottom-8">{toast}</div>}
    </div>
  );
}

function DrillDialog({ scope, drill, onClose }: { scope: { businessId: string; customerId: string | null; productId: string | null }; drill: { title: string; from: string; to: string; kind: DrillKind }; onClose: () => void }) {
  const [kind, setKind] = useState<DrillKind>(drill.kind);
  const [limit, setLimit] = useState(50);
  const res = useLoad(`dr|${scope.businessId}|${drill.from}|${drill.to}|${kind}|${scope.customerId}|${scope.productId}|${limit}`, () => api.transactions(scope, drill.from, drill.to, kind, limit, 0));

  async function exportAll() {
    const rows: Cell[][] = [["type", "reference", "date", "customer", "description", "amount", "still_owed"]];
    for (let off = 0; off < 2000; off += 200) {
      const page = await api.transactions(scope, drill.from, drill.to, kind, 200, off);
      for (const r of page.rows) rows.push([r.kind, r.reference, r.date, r.customer_name, r.description, nairaCell(r.amount_kobo), nairaCell(r.outstanding_kobo)]);
      if (off + 200 >= page.total) break;
    }
    download(`mta-records-${drill.from}_${drill.to}.csv`, rows);
  }

  return (
    <Dialog open onClose={onClose} title={drill.title} description={`${drill.from} to ${drill.to}`}
      footer={<><Button variant="secondary" onClick={exportAll} disabled={!res.data || res.data.total === 0}>Download CSV</Button><Button onClick={onClose}>Close</Button></>}>
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Record type">
          {([["all", "All"], ["sale", "Sales"], ["repayment", "Repayments"], ["expense", "Expenses"]] as const).map(([v, l]) => (
            <button key={v} type="button" aria-pressed={kind === v} onClick={() => { setKind(v); setLimit(50); }} className={`rounded-full border px-3 py-1 text-sm ${kind === v ? "border-brand-600 bg-brand-50 text-brand-700" : "border-line-strong text-ink-muted hover:bg-canvas"}`}>{l}</button>
          ))}
        </div>
        {res.error && <Notice tone="danger">{res.error}</Notice>}
        {res.loading && !res.data && <p className="text-sm text-ink-muted" role="status">Loading…</p>}
        {res.data && res.data.rows.length === 0 && <p className="py-4 text-center text-sm text-ink-muted">No records.</p>}
        {res.data && res.data.amount_scope === "product_lines" && <Notice>Amounts are for the selected product&apos;s lines only.</Notice>}
        {res.data && res.data.rows.length > 0 && (
          <ul className="divide-y divide-line text-sm">
            {res.data.rows.map((r) => (
              <li key={r.kind + r.id} className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{r.kind === "sale" ? "Sale" : r.kind === "repayment" ? "Repayment" : "Expense"} <span className="font-normal text-ink-subtle">{r.reference}</span></p>
                  <p className="truncate text-xs text-ink-muted">{r.date}{r.customer_name ? ` · ${r.customer_name}` : ""}{r.description ? ` · ${r.description}` : ""}</p>
                </div>
                <div className="shrink-0 text-right"><p className="tabular text-ink">{formatKobo(r.amount_kobo)}</p>{r.outstanding_kobo ? <p className="tabular text-xs text-ink-muted">owes {formatKobo(r.outstanding_kobo)}</p> : null}</div>
              </li>
            ))}
          </ul>
        )}
        {res.data && res.data.total > res.data.rows.length && <Button variant="secondary" size="sm" onClick={() => setLimit((l) => l + 50)} loading={res.loading}>Show more ({res.data.total - res.data.rows.length} left)</Button>}
      </div>
    </Dialog>
  );
}
