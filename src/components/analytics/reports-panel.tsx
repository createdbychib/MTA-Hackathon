"use client";

import { useRef, useState } from "react";
import { BookmarkCheck, RefreshCw, Trash2 } from "lucide-react";
import type { ReportDefinition, RunResult, SavedReport } from "../../../supabase/functions/_shared/muyiwa/analytics/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import * as api from "@/lib/analytics/api";
import { describePeriod } from "@/lib/analytics/ranges";
import { useLoad } from "@/lib/analytics/use-load";
import { CustomersPanel, InventoryPanel, Notes, OverviewCards, ProductsPanel } from "./panels";
import { SERIES_COLOR, TrendChart } from "./charts";

const VIEW_LABEL: Record<string, string> = { overview: "Overview", trend: "Trend", compare: "Comparison", products: "Products", customers: "Customers", inventory: "Inventory", forecast: "Forecast" };
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }).format(new Date(iso)) : "");

export function SaveReportDialog({ open, onClose, businessId, definition, suggestedTitle, onSaved }: {
  open: boolean; onClose: () => void; businessId: string; definition: ReportDefinition; suggestedTitle: string; onSaved: (r: SavedReport) => void;
}) {
  const [title, setTitle] = useState(suggestedTitle);
  const [description, setDescription] = useState("");
  const [refresh, setRefresh] = useState<"live" | "snapshot">("live");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(crypto.randomUUID()); // one key per dialog: a retry or double tap cannot save twice

  async function save() {
    setBusy(true); setError(null);
    try {
      const res = await api.saveReport(businessId, key.current, title.trim(), description.trim(), definition, refresh);
      onSaved(res.report);
      onClose();
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn't save."); } finally { setBusy(false); }
  }

  return (
    <Dialog open={open} onClose={onClose} dismissible={!busy} title="Save as a report" description="Saves what you're looking at: its dates, filters and comparison. It does not copy your records."
      footer={<><Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={save} loading={busy} disabled={title.trim().length === 0}>Save report</Button></>}>
      <div className="space-y-4">
        <Input label="Title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
        <Input label="Description (optional)" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-ink">When you open it</legend>
          <label className="flex gap-2 text-sm text-ink-muted"><input type="radio" name="refresh" checked={refresh === "live"} onChange={() => setRefresh("live")} className="mt-1" /><span><span className="font-medium text-ink">Show current figures</span> (recalculated from your records each time)</span></label>
          <label className="flex gap-2 text-sm text-ink-muted"><input type="radio" name="refresh" checked={refresh === "snapshot"} onChange={() => setRefresh("snapshot")} className="mt-1" /><span><span className="font-medium text-ink">Keep a snapshot</span> (figures as they are right now, until you refresh it)</span></label>
        </fieldset>
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Dialog>
  );
}

/** A saved report's results, read-only. Live reports are recomputed by the database when opened. */
export function ReportResult({ run, onOpenInWorkspace }: { run: { report: SavedReport; mode: "live" | "snapshot"; computed_at: string; results: RunResult }; onOpenInWorkspace?: () => void }) {
  const { results: r, report } = run;
  const kind = (r.series?.bucket ?? "week") as "day" | "week" | "month";
  return (
    <div className="space-y-4">
      <Notice>
        {run.mode === "snapshot" ? <>Snapshot taken {when(run.computed_at)}. These figures won&apos;t change until you refresh the snapshot.</> : <>Live: recalculated from your records just now.</>}{" "}
        Period: {r.period.from} to {r.period.to}.
      </Notice>
      <OverviewCards o={r.overview} cmp={r.compare_overview ?? null} cmpLabel={report.definition.compare === "last_year" ? "last year" : "previous period"} onDrill={() => {}} onGo={() => {}} />
      {r.series && (
        <Card className="p-4 sm:p-5">
          <TrendChart bucketKind={kind} buckets={r.series.buckets} series={[
            { key: "revenue", label: "Revenue", color: SERIES_COLOR.revenue, value: (b) => b.revenue_kobo },
            ...(r.overview.expenses_kobo !== null ? [{ key: "expenses", label: "Expenses", color: SERIES_COLOR.expenses, value: (b: { expenses_kobo: number | null }) => b.expenses_kobo }] : []),
          ]} />
        </Card>
      )}
      {r.products && <ProductsPanel data={r.products} onPick={() => {}} />}
      {r.customers && <CustomersPanel data={r.customers} onPick={() => {}} />}
      {r.inventory && <InventoryPanel data={r.inventory} />}
      <Notes codes={r.overview.notes} />
      {onOpenInWorkspace && report.definition.view !== "forecast" && <Button variant="secondary" size="sm" onClick={onOpenInWorkspace}>Open in the workspace to explore</Button>}
    </div>
  );
}

export function ReportsPanel({ businessId, refreshKey, onOpenInWorkspace }: { businessId: string; refreshKey: number; onOpenInWorkspace: (r: SavedReport) => void }) {
  const list = useLoad<SavedReport[]>(`reports|${businessId}|${refreshKey}`, () => api.listReports(businessId));
  const [openId, setOpenId] = useState<string | null>(null);
  const run = useLoad<Awaited<ReturnType<typeof api.runReport>>>(openId ? `run|${openId}` : null, () => api.runReport(businessId, openId!));
  const [renaming, setRenaming] = useState<SavedReport | null>(null);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<SavedReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusy(id); setErr(null);
    try { await fn(); list.reload(); if (openId === id) run.reload(); } catch (e) { setErr(e instanceof Error ? e.message : "Something went wrong."); } finally { setBusy(null); }
  }

  if (list.loading && !list.data) return <p className="py-8 text-center text-sm text-ink-muted" role="status">Loading saved reports…</p>;
  if (list.error && !list.data) return <Notice tone="danger">{list.error}</Notice>;
  const rows = list.data ?? [];
  if (rows.length === 0) return <EmptyState icon={BookmarkCheck} title="No saved reports yet" description="Save what you're looking at, or ask Muyiwa to keep tracking an analysis, and it will appear here." />;

  return (
    <div className="space-y-4">
      {err && <Notice tone="danger">{err}</Notice>}
      <ul className="space-y-3">
        {rows.map((r) => (
          <li key={r.id}>
            <Card className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate text-base font-semibold text-ink">{r.title}</h3>
                  {r.description && <p className="text-sm text-ink-muted">{r.description}</p>}
                  <p className="mt-1 text-xs text-ink-subtle">{VIEW_LABEL[r.definition.view]} · {describePeriod(r.definition.period)}{r.definition.compare ? " · with comparison" : ""} · {r.refresh === "snapshot" ? `Snapshot ${when(r.snapshot_at)}` : "Live"} · updated {when(r.updated_at)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant={openId === r.id ? "primary" : "secondary"} onClick={() => setOpenId(openId === r.id ? null : r.id)}>{openId === r.id ? "Close" : "Open"}</Button>
                  {r.refresh === "snapshot" && <Button size="sm" variant="ghost" loading={busy === r.id} onClick={() => act(r.id, () => api.refreshSnapshot(businessId, r.id))} aria-label={`Refresh snapshot of ${r.title}`}><RefreshCw className="h-4 w-4" aria-hidden /></Button>}
                  <Button size="sm" variant="ghost" onClick={() => { setRenaming(r); setName(r.title); }}>Rename</Button>
                  <Button size="sm" variant="ghost" onClick={() => setDeleting(r)} aria-label={`Delete ${r.title}`}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                </div>
              </div>
              {openId === r.id && (
                <div className="mt-4 border-t border-line pt-4">
                  {run.loading && !run.data && <p className="text-sm text-ink-muted" role="status">Opening…</p>}
                  {run.error && <Notice tone="danger">{run.error}</Notice>}
                  {run.data && run.data.report.id === r.id && <ReportResult run={run.data} onOpenInWorkspace={() => onOpenInWorkspace(r)} />}
                </div>
              )}
            </Card>
          </li>
        ))}
      </ul>

      <Dialog open={renaming !== null} onClose={() => setRenaming(null)} title="Rename report" footer={<><Button variant="secondary" onClick={() => setRenaming(null)}>Cancel</Button><Button disabled={!name.trim()} onClick={() => { const r = renaming!; setRenaming(null); void act(r.id, () => api.updateReport(businessId, r.id, { title: name.trim() })); }}>Save</Button></>}>
        <Input label="Title" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Dialog>
      <Dialog open={deleting !== null} onClose={() => setDeleting(null)} title="Delete this report?" description="This removes the saved report. Your sales, expenses and customers are not affected."
        footer={<><Button variant="secondary" onClick={() => setDeleting(null)}>Keep it</Button><Button onClick={() => { const r = deleting!; setDeleting(null); if (openId === r.id) setOpenId(null); void act(r.id, () => api.deleteReport(businessId, r.id)); }}>Delete report</Button></>}>
        <p className="text-sm text-ink-muted">“{deleting?.title}”</p>
      </Dialog>
    </div>
  );
}
