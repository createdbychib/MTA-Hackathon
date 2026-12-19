"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, BarChart3, BookmarkPlus, CheckCircle2, Clock3, Copy, Database, FileWarning, Globe, Hourglass, Lightbulb, MessageCircle, Package, XCircle } from "lucide-react";
import { SaveReportDialog } from "@/components/analytics/reports-panel";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { openInAnalyticsHref } from "@/lib/analytics/open-link";
import { NOTE_TEXT } from "@/lib/analytics/definition";
import { Button } from "@/components/ui/button";
import { categoryLabel, formatDate } from "@/lib/ledger/shared";
import { cn, formatKobo } from "@/lib/utils";
import type { Card, PendingStatus } from "@/types/muyiwa";

type Dict = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0));
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

function Row({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: "danger" | "brand" }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd
        className={cn(
          "tabular text-right text-sm",
          strong && "font-semibold",
          tone === "danger" ? "text-danger-700" : tone === "brand" ? "text-brand-700" : "text-ink",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

function Shell({ label, icon, tone, children }: { label: string; icon: React.ReactNode; tone: "records" | "proposal" | "saved" | "muted"; children: React.ReactNode }) {
  const styles = {
    records: "border-line bg-surface",
    proposal: "border-warning-200 bg-warning-50/40",
    saved: "border-brand-200 bg-brand-50/40",
    muted: "border-line bg-canvas",
  }[tone];
  const labelStyles = {
    records: "text-ink-muted",
    proposal: "text-warning-700",
    saved: "text-brand-700",
    muted: "text-ink-subtle",
  }[tone];
  return (
    <div className={cn("mt-2 w-full max-w-sm rounded-xl border p-3", styles)}>
      <p className={cn("mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide", labelStyles)}>
        {icon}
        {label}
      </p>
      {children}
    </div>
  );
}

const KIND_TITLE = { sale: "New sale", repayment: "Repayment", expense: "Expense", customer: "New customer", stock: "Stock change", void: "Remove record" } as const;

/** "10 bags", "2.5 kg" — quantities as the database stored them. */
function qty(q: unknown, unit: unknown): string {
  const n = Number(q);
  const v = Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : "—";
  const u = typeof unit === "string" && unit.trim() ? unit.trim() : "";
  return u ? `${v} ${n === 1 || /s$/i.test(u) ? u : `${u}s`}` : v;
}

function ProposalDetails({ kind, p }: { kind: keyof typeof KIND_TITLE; p: Dict }) {
  if (kind === "sale") {
    const items = (p.items as Dict[] | undefined) ?? [];
    const owed = num(p.outstanding_kobo);
    return (
      <>
        <Row label="Customer" value={str(p.customer_name) || "Walk-in"} />
        {p.new_customer_name ? <p className="pb-1 text-xs text-warning-700">New customer will be added</p> : null}
        <ul className="my-1 divide-y divide-line rounded-lg border border-line bg-surface">
          {items.map((it, i) => (
            <li key={i} className="flex justify-between gap-2 px-2 py-1.5 text-xs">
              <span className="min-w-0 truncate text-ink">
                {str(it.description)} <span className="text-ink-muted">× {str(it.quantity)}</span>
              </span>
              <span className="tabular shrink-0 text-ink">{formatKobo(num(it.line_total_kobo))}</span>
            </li>
          ))}
        </ul>
        <dl>
          <Row label="Total" value={formatKobo(num(p.total_amount_kobo))} strong />
          <Row label="Paid now" value={formatKobo(num(p.amount_paid_kobo))} />
          <Row label="Outstanding" value={formatKobo(owed)} strong tone={owed > 0 ? "danger" : undefined} />
          <Row label="Date" value={formatDate(str(p.transaction_date))} />
        </dl>
      </>
    );
  }
  if (kind === "repayment") {
    const after = num(p.outstanding_after_kobo);
    return (
      <dl>
        <Row label="Customer" value={str(p.customer_name)} />
        <Row label="For sale" value={str(p.transaction_reference)} />
        <Row label="Owed now" value={formatKobo(num(p.outstanding_before_kobo))} />
        <Row label="Paying" value={formatKobo(num(p.amount_kobo))} strong />
        <Row label="Left after" value={formatKobo(after)} strong tone={after > 0 ? "danger" : "brand"} />
        <Row label="Date" value={formatDate(str(p.payment_date))} />
      </dl>
    );
  }
  if (kind === "expense") {
    return (
      <dl>
        <Row label="Category" value={categoryLabel(str(p.category))} />
        {p.description ? <Row label="For" value={str(p.description)} /> : null}
        <Row label="Amount" value={formatKobo(num(p.amount_kobo))} strong />
        <Row label="Date" value={formatDate(str(p.expense_date))} />
      </dl>
    );
  }
  if (kind === "void") {
    return (
      <dl>
        <Row label="Record" value={`${str(p.record_kind)} ${str(p.reference_number)}`} strong />
        {p.label ? <Row label="For" value={str(p.label)} /> : null}
        {p.customer_name ? <Row label="Customer" value={str(p.customer_name)} /> : null}
        <Row label="Amount" value={formatKobo(num(p.amount_kobo))} strong tone="danger" />
        <Row label="Date" value={formatDate(str(p.occurred_on))} />
        <p className="pt-1 text-[11px] text-ink-subtle">Nothing is deleted. The record stays in your history, marked as removed.</p>
      </dl>
    );
  }
  if (kind === "stock") {
    const mode = str(p.mode);
    return (
      <dl>
        <Row label="Product" value={str(p.product_name)} strong />
        {p.creates_product ? <p className="pb-1 text-xs text-warning-700">New product will be added to your stock list</p> : null}
        <Row label={mode === "add" ? "Coming in" : mode === "remove" ? "Going out" : "Counted"} value={qty(p.quantity, p.unit)} />
        {p.current_quantity !== null && p.current_quantity !== undefined ? <Row label="In stock now" value={qty(p.current_quantity, p.unit)} /> : null}
        <Row label="After this" value={qty(p.new_quantity, p.unit)} strong tone="brand" />
      </dl>
    );
  }
  return (
    <dl>
      <Row label="Name" value={str(p.name)} strong />
      {p.phone_number ? <Row label="Phone" value={str(p.phone_number)} /> : null}
    </dl>
  );
}

export function ProposalCard({
  card,
  status,
  busy,
  onConfirm,
  onCancel,
}: {
  card: Extract<Card, { type: "proposal" }>;
  status: PendingStatus;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const expired = status === "pending" && new Date(card.expires_at).getTime() < Date.now();
  const label =
    status === "confirmed" ? "Confirmed — see result below" : status === "cancelled" ? "Cancelled — not saved" : expired || status === "expired" ? "Expired — not saved" : card.kind === "void" ? "Remove record · waiting for your OK" : `${KIND_TITLE[card.kind]} · not saved yet`;
  return (
    <Shell
      label={label}
      tone={status === "pending" && !expired ? "proposal" : "muted"}
      icon={status === "confirmed" ? <CheckCircle2 className="h-3.5 w-3.5" /> : status === "pending" && !expired ? <Hourglass className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
    >
      <div className={cn(status !== "pending" && "opacity-70")}>
        <ProposalDetails kind={card.kind} p={card.preview as Dict} />
      </div>
      {card.notes.length > 0 && (
        <ul className="mt-2 space-y-0.5 rounded-lg bg-surface px-2 py-1.5 text-[11px] text-warning-700">
          {card.notes.map((n) => (
            <li key={n}>⚠ {n}</li>
          ))}
        </ul>
      )}
      {status === "pending" && !expired && (
        <div className="mt-3 flex gap-2">
          <Button size="sm" className="flex-1" onClick={onConfirm} loading={busy} disabled={busy}>
            {card.kind === "void" ? "Remove" : "Confirm"}
          </Button>
          <Button size="sm" variant="secondary" className="flex-1" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        </div>
      )}
      {status === "pending" && !expired && (
        <p className="mt-2 flex items-center gap-1 text-[11px] text-ink-subtle">
          <Clock3 className="h-3 w-3" /> Calculated by your records database · expires{" "}
          {new Date(card.expires_at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" })}
        </p>
      )}
    </Shell>
  );
}

function ResultDetails({ card }: { card: Extract<Card, { type: "result" }> }) {
  const r = card.result as Dict;
  if (card.kind === "sale")
    return (
      <dl>
        <Row label="Reference" value={str(r.reference_number)} strong />
        <Row label="Total" value={formatKobo(num(r.total_amount_kobo))} />
        <Row label="Outstanding" value={formatKobo(num(r.outstanding_kobo))} tone={num(r.outstanding_kobo) > 0 ? "danger" : "brand"} />
      </dl>
    );
  if (card.kind === "repayment")
    return (
      <dl>
        <Row label="Receipt" value={str(r.reference_number)} strong />
        <Row label="Received" value={formatKobo(num(r.amount_kobo))} />
        <Row label={`Left on ${str(r.transaction_reference)}`} value={formatKobo(num(r.sale_outstanding_kobo))} />
        <Row label="Customer owes in total" value={formatKobo(num(r.customer_outstanding_kobo))} tone={num(r.customer_outstanding_kobo) > 0 ? "danger" : "brand"} />
      </dl>
    );
  if (card.kind === "expense")
    return (
      <dl>
        <Row label="Reference" value={str(r.reference_number)} strong />
        <Row label="Amount" value={formatKobo(num(r.amount_kobo))} />
      </dl>
    );
  if (card.kind === "void")
    return (
      <dl>
        <Row label="Removed" value={`${str(r.record_kind)} ${str(r.reference_number)}`} strong />
        {r.label ? <Row label="For" value={str(r.label)} /> : null}
        <Row label="Amount" value={formatKobo(num(r.amount_kobo))} />
        <p className="pt-1 text-[11px] text-ink-subtle">Kept in your history as removed.</p>
      </dl>
    );
  if (card.kind === "stock")
    return (
      <dl>
        <Row label="Product" value={str(r.product_name)} strong />
        <Row label="Now in stock" value={qty(r.quantity_after, r.unit)} tone="brand" />
      </dl>
    );
  return (
    <dl>
      <Row label="Customer" value={str(r.name)} strong />
    </dl>
  );
}

/** Read-only cards: every figure came from a database query. */
export function MuyiwaCard({ card }: { card: Card }) {
  const records = <Database className="h-3.5 w-3.5" />;
  switch (card.type) {
    case "result":
      return (
        <Shell label={card.kind === "void" ? "Removed from your records" : "Saved in your records"} tone="saved" icon={<CheckCircle2 className="h-3.5 w-3.5" />}>
          <ResultDetails card={card} />
        </Shell>
      );
    case "balance":
      return (
        <Shell label="From your records" tone="records" icon={records}>
          <dl>
            <Row label={card.customer_name} value={formatKobo(card.outstanding_kobo)} strong tone={card.outstanding_kobo > 0 ? "danger" : "brand"} />
            <Row label="Unpaid sales" value={String(card.open_sales_count)} />
            <Row label="Bought in total" value={formatKobo(card.total_sales_kobo)} />
            <Row label="Paid back" value={formatKobo(card.repaid_kobo)} />
          </dl>
        </Shell>
      );
    case "summary":
      return (
        <Shell label={`From your records · ${card.period === "today" ? "today" : `${formatDate(card.from)} – ${formatDate(card.to)}`}`} tone="records" icon={records}>
          <dl>
            <Row label={`Sales (${card.sales_count})`} value={formatKobo(card.sales_revenue_kobo)} strong />
            <Row label="Cash received" value={formatKobo(card.cash_received_kobo)} tone="brand" />
            <Row label="Sold on credit" value={formatKobo(card.credit_given_kobo)} />
            <Row label="Expenses" value={formatKobo(card.expenses_kobo)} />
            <Row label="All customers owe" value={formatKobo(card.outstanding_debt_kobo)} tone="danger" />
          </dl>
          <p className="mt-1 text-[11px] text-ink-subtle">Sales revenue is not profit.</p>
        </Shell>
      );
    case "debtors":
      return (
        <Shell label="From your records" tone="records" icon={records}>
          <dl>
            {card.rows.map((r) => (
              <Row key={r.name} label={r.name} value={formatKobo(r.outstanding_kobo)} tone="danger" />
            ))}
            <Row label="Total" value={formatKobo(card.total_kobo)} strong />
          </dl>
        </Shell>
      );
    case "history":
      return (
        <Shell label={`From your records · ${card.title}`} tone="records" icon={records}>
          <ul className="divide-y divide-line">
            {card.rows.map((r) => (
              <li key={r.reference} className="flex justify-between gap-2 py-1.5 text-xs">
                <span className="min-w-0">
                  <span className="font-mono text-ink-muted">{r.reference}</span> · {formatDate(r.date)}
                  <span className="block truncate text-ink">{r.label}</span>
                </span>
                <span className={cn("tabular shrink-0 text-right", r.status === "reversed" && "line-through opacity-60")}>
                  {formatKobo(r.amount_kobo)}
                  {r.outstanding_kobo ? <span className="block text-danger-700">owes {formatKobo(r.outstanding_kobo)}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </Shell>
      );
    case "customers":
      return (
        <Shell label="From your records" tone="records" icon={records}>
          <dl>
            {card.rows.map((r) => (
              <Row key={r.name} label={r.phone_number ? `${r.name} · ${r.phone_number}` : r.name} value={r.outstanding_kobo > 0 ? `owes ${formatKobo(r.outstanding_kobo)}` : "—"} />
            ))}
          </dl>
        </Shell>
      );
    case "analysis":
      return <AnalysisCard card={card} />;
    case "stock":
      return (
        <Shell label="From your stock list" tone="records" icon={<Package className="h-3.5 w-3.5" />}>
          <dl>
            {card.rows.map((r) => (
              <Row
                key={r.name}
                label={r.low ? `${r.name} · low` : r.name}
                value={r.quantity === null ? "not counted" : qty(r.quantity, r.unit)}
                tone={r.low ? "danger" : undefined}
              />
            ))}
          </dl>
          {card.low_count > 0 && (
            <p className="mt-1 flex items-center gap-1 text-[11px] text-danger-700"><AlertTriangle className="h-3 w-3" aria-hidden />{card.low_count} at or below your low-stock level</p>
          )}
          {card.recent.length > 0 && (
            <details className="mt-1.5 text-xs text-ink-muted">
              <summary className="cursor-pointer select-none">Recent changes</summary>
              <ul className="mt-1 space-y-0.5">
                {card.recent.map((m, i) => (
                  <li key={i} className="flex justify-between gap-2">
                    <span className="truncate">{m.product_name} · {m.reason === "sale" ? "sold" : m.reason === "restock" ? "came in" : m.reason}</span>
                    <span className="tabular">{Number(m.delta) > 0 ? "+" : ""}{Math.round(Number(m.delta) * 1000) / 1000}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <p className="mt-1 text-[11px] text-ink-subtle">Counts are what you entered, minus sales of products with the same name.</p>
        </Shell>
      );
    case "reminder":
      return <ReminderCard card={card} />;
    case "live":
      return (
        <Shell label={`Looked up online · ${new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }).format(new Date(card.retrieved_at))}`} tone="muted" icon={<Globe className="h-3.5 w-3.5" />}>
          <p className="text-xs text-ink-muted">Not from your records. Prices and news change, so confirm before you rely on this.</p>
          {card.sources.length > 0 ? (
            <ul className="mt-1.5 space-y-0.5 text-xs">
              {card.sources.map((s) => (
                <li key={s.url}><a href={s.url} target="_blank" rel="noopener noreferrer" className="text-brand-700 underline-offset-2 hover:underline">{s.title}</a></li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-ink-muted">No sources were returned for this answer.</p>
          )}
        </Shell>
      );
    default:
      return null;
  }
}

/** The analysis card carries no figures of its own (the figures are in the message, computed by the database).
 *  It states where they came from and offers the next steps. "Keep tracking this" saves a report DEFINITION only. */
function AnalysisCard({ card }: { card: Extract<Card, { type: "analysis" }> }) {
  const [open, setOpen] = useState(false);
  const [businessId, setBusinessId] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function keep() {
    setErr(null);
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return setErr("Not connected.");
    const { data } = await supabase.from("business_members").select("business_id").limit(1).maybeSingle();
    if (!data?.business_id) return setErr("Couldn't find your business. Try again.");
    setBusinessId(data.business_id);
    setOpen(true);
  }
  return (
    <Shell
      label={`${card.wording === "records" ? "From your records" : "From your records, explained by Muyiwa"} · ${formatDate(card.period.from)} – ${formatDate(card.period.to)}`}
      tone="records"
      icon={<Database className="h-3.5 w-3.5" />}
    >
      {card.compare && <p className="text-xs text-ink-muted">Compared with {formatDate(card.compare.from)} – {formatDate(card.compare.to)}.</p>}
      {card.notes.some((n) => NOTE_TEXT[n]) && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-ink-muted">
          {card.notes.filter((n) => NOTE_TEXT[n]).map((n) => <li key={n}>{NOTE_TEXT[n]}</li>)}
        </ul>
      )}
      {card.general_reasoning && (
        <p className="mt-1.5 flex items-start gap-1.5 text-xs text-ink-muted">
          <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          The figures above come from your records. Any advice around them is Muyiwa&apos;s general reasoning, not a record.
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Link href={openInAnalyticsHref(card)} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-xs font-medium text-ink hover:bg-canvas focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30">
          <BarChart3 className="h-3.5 w-3.5" aria-hidden />Open in Analytics
        </Link>
        {card.definition && !saved && (
          <button type="button" onClick={() => void keep()} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-xs font-medium text-ink hover:bg-canvas focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30">
            <BookmarkPlus className="h-3.5 w-3.5" aria-hidden />Keep tracking this
          </button>
        )}
        {saved && <span className="inline-flex h-8 items-center gap-1.5 text-xs text-brand-700"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden />Saved under Analytics → Saved</span>}
      </div>
      {err && <p className="mt-1 text-xs text-danger-700" role="alert">{err}</p>}
      {card.definition && businessId && (
        <SaveReportDialog open={open} onClose={() => setOpen(false)} businessId={businessId} definition={card.definition} suggestedTitle="Business check" onSaved={() => { setSaved(true); setOpen(false); }} />
      )}
    </Shell>
  );
}

/** A reminder DRAFT. Muyiwa never sends it: the trader copies it or opens WhatsApp and presses send themselves. */
function ReminderCard({ card }: { card: Extract<Card, { type: "reminder" }> }) {
  const [text, setText] = useState(card.message);
  const [copied, setCopied] = useState(false);
  const digits = (card.phone_number ?? "").replace(/\D/g, "");
  // Nigerian numbers: 0803… → 234803…; already international numbers are kept.
  const intl = digits.startsWith("0") && digits.length === 11 ? `234${digits.slice(1)}` : digits;
  const wa = intl.length >= 10 ? `https://wa.me/${intl}?text=${encodeURIComponent(text)}` : null;
  return (
    <Shell label={`Reminder draft · ${card.customer_name} owes ${formatKobo(card.outstanding_kobo)}`} tone="records" icon={<MessageCircle className="h-3.5 w-3.5" />}>
      <label className="sr-only" htmlFor={`rem-${card.customer_name}`}>Reminder text</label>
      <textarea
        id={`rem-${card.customer_name}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        className="w-full resize-none rounded-lg border border-line bg-surface p-2 text-xs text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30"
      />
      <div className="mt-2 flex flex-wrap gap-2">
        {wa ? (
          <a href={wa} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-full bg-brand-600 px-3 text-xs font-medium text-white hover:bg-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30">
            <MessageCircle className="h-3.5 w-3.5" aria-hidden />Open in WhatsApp
          </a>
        ) : (
          <span className="inline-flex h-8 items-center text-xs text-ink-muted">No phone number saved for {card.customer_name}.</span>
        )}
        <button
          type="button"
          onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => {})}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-xs font-medium text-ink hover:bg-canvas focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30"
        >
          <Copy className="h-3.5 w-3.5" aria-hidden />{copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p className="mt-1.5 text-[11px] text-ink-subtle">Nothing is sent until you press send in WhatsApp yourself.</p>
    </Shell>
  );
}

export function ErrorNote() {
  return (
    <p className="mt-1 flex items-center gap-1 text-[11px] text-danger-700">
      <FileWarning className="h-3 w-3" /> Nothing was saved.
    </p>
  );
}
