// Turns a validated extraction (+ conversation draft) into exactly one of:
// an answer from the database, a clarification question, or a pending
// operation prepared (and priced) by the database. No money is computed by AI.
import { runAnalysis } from "./agent/run.ts";
import { resolveCustomer, searchCustomers, type Resolution } from "./customers.ts";
import { soundAlikeCustomers } from "./speech/name-intelligence.ts";
import { NO_PROGRESS, type ProgressSink } from "./progress.ts";
import { HISTORY_WHAT, PLACE_NAMES, t } from "./i18n.ts";
import { customerPath, DESTINATION_PATHS, type FixedDestination } from "./navigation.ts";
import { formatKobo, lineTotalKobo, reconcileMoney, type Reconciled } from "./money.ts";
import type {
  AssistantData,
  AwaitingField,
  Card,
  ChoiceOption,
  CustomerRow,
  Draft,
  ExtractedItem,
  FinalStage,
  HistoryRow,
  IntentProvider,
  Lang,
  MoneyMention,
  MuyiwaStore,
  Navigation,
  OperationKind,
} from "./types.ts";

export type PlanContext = {
  store: MuyiwaStore;
  conversationId: string;
  today: string;
  progress?: ProgressSink;
  /** Extra confirmation-card notes from speech routing (e.g. a name heard two ways). */
  notes?: string[];
  /** What a multi-step analysis needs (Prototype 1.2). Absent in tests that do not exercise it. */
  /** Live information (server flag LIVE_INFO_ENABLED). Absent or disabled: such questions get an honest "I can't check that". */
  live?: { enabled: boolean };
  agent?: { provider: IntentProvider | null; taskKey: string; request: string; metric?: Record<string, string | number | boolean | null>; signal?: AbortSignal };
};
export type Outcome = { text: string; data: AssistantData; final?: FinalStage };
/** Progress for this turn (a no-op when the turn is not tracked). */
const pr = (ctx: PlanContext): ProgressSink => ctx.progress ?? NO_PROGRESS;

const NEW = "__new__";
const CANCEL = "__cancel__";

// ── Outcome builders ─────────────────────────────────────────────────────
function answer(lang: Lang, text: string, card?: Card): Outcome {
  return { text, data: { type: "answer", language: lang, card, draft: null } };
}
function info(lang: Lang, text: string): Outcome {
  return { text, data: { type: "info", language: lang, draft: null } };
}
function failure(lang: Lang, text: string, keepDraft: Draft | null = null): Outcome {
  return { text, data: { type: "error", language: lang, draft: keepDraft } };
}
function clarify(draft: Draft, field: AwaitingField, text: string, options?: ChoiceOption[]): Outcome {
  return {
    text,
    data: {
      type: "clarification",
      language: draft.language,
      draft: { ...draft, awaiting: { field, options } },
      quick_replies: options?.map((o) => o.label),
    },
  };
}

// ── Data helpers (all reads are user-scoped RPCs) ────────────────────────
async function loadCustomers(ctx: PlanContext): Promise<CustomerRow[]> {
  const { data, error } = await ctx.store.rpc<CustomerRow[]>("get_customer_balances", { p_business_id: ctx.store.businessId });
  if (error) throw new PlanDataError(error.message);
  return data ?? [];
}

export class PlanDataError extends Error {}

function similarText(res: Resolution): string {
  return res.status === "not_found" && res.similar.length ? res.similar.map((c) => c.name).join(" / ") : "";
}

type CustomerStep =
  | { kind: "none" }
  | { kind: "existing"; customer: CustomerRow }
  | { kind: "new"; name: string }
  | { kind: "stop"; outcome: Outcome };

async function customerStep(ctx: PlanContext, draft: Draft, allowCreate: boolean): Promise<CustomerStep> {
  const lang = draft.language;
  if (draft.resolved.new_customer_name) return { kind: "new", name: draft.resolved.new_customer_name };
  const name = draft.extraction.customer_name;
  if (!draft.resolved.customer_id && !name) return { kind: "none" };

  pr(ctx).emit("resolving_entities", "customer");
  const customers = await loadCustomers(ctx);
  if (draft.resolved.customer_id) {
    const c = customers.find((x) => x.customer_id === draft.resolved.customer_id);
    if (c) {
      pr(ctx).emit("resolving_entities", "matched");
      return { kind: "existing", customer: c };
    }
  }
  if (!name) return { kind: "none" };

  let res = resolveCustomer(name, customers);
  if (res.status === "not_found") {
    // Also suggest registered customers whose name SOUNDS like what was heard ("June" → "Juwon").
    // Suggestions only: the trader still chooses.
    const ids = new Set(res.similar.map((c) => c.customer_id));
    const alike = soundAlikeCustomers(name, customers).map((c) => c.customer).filter((c) => !ids.has(c.customer_id));
    res = { status: "not_found", similar: [...alike, ...res.similar].slice(0, 3) };
  }
  pr(ctx).emit("resolving_entities", res.status === "found" ? "matched" : res.status);
  if (res.status === "found") return { kind: "existing", customer: res.customer };
  if (res.status === "ambiguous") {
    const options = res.candidates.map((c) => ({
      label: c.phone_number ? `${c.name} (${c.phone_number})` : c.name,
      value: c.customer_id,
    }));
    return { kind: "stop", outcome: clarify(draft, "customer", t(lang, "ask_which_customer", { name }), options) };
  }
  if (!allowCreate) {
    return { kind: "stop", outcome: answer(lang, t(lang, "customer_not_found", { name, similar: similarText(res) })) };
  }
  const options: ChoiceOption[] = [
    { label: t(lang, "yes_add", { name }), value: NEW },
    ...res.similar.map((c) => ({ label: c.name, value: c.customer_id })),
    { label: t(lang, "no_word"), value: CANCEL },
  ];
  return {
    kind: "stop",
    outcome: clarify(draft, "new_customer", t(lang, "confirm_new_customer", { name, similar: similarText(res) }), options),
  };
}

/** Applies a quick-reply choice deterministically (no AI call). Returns null if the text matches no option. */
export function applyChoice(draft: Draft, text: string): Draft | "cancel" | null {
  const options = draft.awaiting?.options;
  if (!options?.length) return null;
  const s = text.trim().toLowerCase();
  const byIndex = /^\d{1,2}$/.test(s) ? options[Number(s) - 1] : undefined;
  const opt =
    byIndex ??
    options.find((o) => o.label.toLowerCase() === s) ??
    options.find((o) => o.value !== NEW && o.value !== CANCEL && s.length >= 3 && o.label.toLowerCase().startsWith(s));
  if (!opt) return null;
  if (opt.value === CANCEL) return "cancel";
  const next: Draft = { ...draft, awaiting: null, resolved: { ...draft.resolved } };
  switch (draft.awaiting?.field) {
    case "customer":
    case "new_customer":
      if (opt.value === NEW) next.resolved.new_customer_name = draft.extraction.customer_name ?? undefined;
      else next.resolved.customer_id = opt.value;
      return next;
    case "sale":
      next.resolved.transaction_id = opt.value;
      return next;
    default:
      return null;
  }
}

/** If the trader just typed an amount ("20k") in answer to an amount question, fill it in deterministically. */
export function applyAmountAnswer(draft: Draft, text: string, parsedKobo: number | null): Draft | null {
  const field = draft.awaiting?.field;
  if (parsedKobo === null || !field || !["total", "amount_paid", "amount"].includes(field)) return null;
  const mention: MoneyMention = { naira: null, text: text.trim() };
  const ex = { ...draft.extraction };
  if (field === "total") {
    ex.total_amount = mention;
    // A spoken total replaces item prices (avoids an items-vs-total conflict loop).
    ex.items = ex.items.map((i) => ({ ...i, unit_price: null }));
  }
  if (field === "amount_paid") ex.amount_paid = mention;
  if (field === "amount") ex.amount = mention;
  return { ...draft, extraction: ex, awaiting: null };
}

function moneyIssue(draft: Draft, r: Reconciled, field: AwaitingField): Outcome | null {
  if (r.status !== "mismatch") return null;
  return clarify(draft, field, t(draft.language, "amount_mismatch", { text: r.text, a: formatKobo(r.textKobo), b: formatKobo(r.modelKobo) }));
}

function wordsNote(r: Reconciled, label: string): string | null {
  return r.status === "ok" && r.fromWords && r.text ? `${label}: ${formatKobo(r.kobo)} — understood from “${r.text}”` : null;
}

function itemLabel(i: ExtractedItem): string {
  return i.unit ? `${i.description} (${i.unit})` : i.description;
}

function cleanQuantity(q: number | null): number {
  if (q === null || !(q > 0)) return 1;
  return Math.round(q * 1000) / 1000;
}

type Line = { description: string; quantity: number; unit_price_kobo: number };

/** One line carrying an exact total, keeping quantities readable when the division is exact. */
function singleLine(items: ExtractedItem[], totalKobo: number): Line {
  if (items.length === 1) {
    const i = items[0];
    const q = i.quantity;
    const desc = itemLabel(i).slice(0, 200);
    if (q && Number.isInteger(q) && q > 0 && totalKobo % q === 0) return { description: desc, quantity: q, unit_price_kobo: totalKobo / q };
    if (q && q !== 1) return { description: `${desc} × ${q}`.slice(0, 200), quantity: 1, unit_price_kobo: totalKobo };
    return { description: desc, quantity: 1, unit_price_kobo: totalKobo };
  }
  const desc = items.length
    ? items.map((i) => [i.quantity ?? "", i.unit ?? "", i.description].filter(Boolean).join(" ")).join(", ")
    : "Goods";
  return { description: desc.slice(0, 200), quantity: 1, unit_price_kobo: totalKobo };
}

async function prepare(
  ctx: PlanContext,
  draft: Draft,
  kind: OperationKind,
  params: Record<string, unknown>,
  notes: string[],
): Promise<Outcome> {
  const lang = draft.language;
  notes = [...(ctx.notes ?? []), ...notes];
  pr(ctx).emit("preparing_action", kind);
  const { data, error } = await ctx.store.rpc<{ operation_id: string; preview: Record<string, unknown>; expires_at: string }>(
    "assistant_prepare_operation",
    { p_business_id: ctx.store.businessId, p_conversation_id: ctx.conversationId, p_kind: kind, p_params: params, p_language: lang },
  );
  if (error || !data) {
    return failure(lang, t(lang, "prepare_failed", { reason: error?.message ?? "unknown error" }));
  }
  const summary = spokenSummary(lang, kind, data.preview);
  return {
    text: `${summary} ${t(lang, "proposal")}`.trim(),
    data: {
      type: "proposal",
      language: lang,
      speech: `${summary} ${t(lang, "proposal_question")}`.trim(),
      operation_id: data.operation_id,
      card: { type: "proposal", operation_id: data.operation_id, kind, preview: data.preview, expires_at: data.expires_at, notes },
      // Kept with the card (not an open question): lets "change the quantity to five" rebuild this proposal.
      draft: { ...draft, awaiting: null },
    },
  };
}

/** One sentence a trader can hear and confirm by voice. Every number comes from the database preview. */
export function spokenSummary(lang: Lang, kind: OperationKind, p: Record<string, unknown>): string {
  const k = (v: unknown) => formatKobo(Number(v ?? 0));
  switch (kind) {
    case "sale":
      return t(lang, "proposal_sale", {
        who: String(p.customer_name ?? ""),
        total: k(p.total_amount_kobo),
        paid: k(p.amount_paid_kobo),
        owed: Number(p.outstanding_kobo ?? 0) > 0 ? k(p.outstanding_kobo) : "",
      });
    case "repayment":
      return t(lang, "proposal_repayment", {
        who: String(p.customer_name ?? ""),
        amount: k(p.amount_kobo),
        sale: String(p.transaction_reference ?? ""),
        left: k(p.outstanding_after_kobo),
      });
    case "expense":
      return t(lang, "proposal_expense", { amount: k(p.amount_kobo) });
    case "stock":
      return t(lang, "proposal_stock", {
        mode: String(p.mode ?? "add"),
        qty: qtyText(p.quantity, p.unit),
        name: String(p.product_name ?? ""),
        after: p.new_quantity === null || p.new_quantity === undefined ? "" : qtyText(p.new_quantity, p.unit),
      });
    case "void": {
      const kindOf = String(p.record_kind ?? "expense");
      const detail = [formatKobo(Number(p.amount_kobo ?? 0)), p.label ? String(p.label) : "", p.customer_name ? String(p.customer_name) : ""].filter(Boolean).join(" · ");
      return t(lang, "proposal_void", { what: t(lang, "void_what", { kind: kindOf }), ref: String(p.reference_number ?? ""), detail });
    }
    default:
      return t(lang, "proposal_customer", { name: String(p.name ?? "") });
  }
}

/** "10 bags", "2.5 kg", "3" — quantities as stored (numeric), never rounded money. */
export function qtyText(q: unknown, unit: unknown): string {
  const n = Number(q);
  const num = Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : "?";
  const u = typeof unit === "string" && unit.trim() ? unit.trim() : "";
  if (!u) return num;
  return `${num} ${n === 1 || /s$/i.test(u) ? u : `${u}s`}`;
}

// ── Inventory (Prototype 1.4) ────────────────────────────────────────────
type StockOverview = {
  products: { product_id: string; name: string; unit: string | null; quantity: number | null; low_stock_threshold: number | null; low: boolean }[];
  recent: { product_name: string; delta: number; reason: string; created_at: string }[];
};
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const singular = (x: string) => x.replace(/(ies)$/, "y").replace(/(s)$/, "");

function findProduct<T extends { name: string }>(rows: T[], wanted: string): T | undefined {
  const w = norm(wanted);
  return (
    rows.find((r) => norm(r.name) === w) ??
    rows.find((r) => singular(norm(r.name)) === singular(w)) ??
    rows.find((r) => norm(r.name).includes(w) || w.includes(norm(r.name)))
  );
}

async function planStockCheck(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const lang = draft.language;
  pr(ctx).emit("retrieving_data", "stock");
  const { data, error } = await ctx.store.rpc<StockOverview>("get_stock_overview", { p_business_id: ctx.store.businessId });
  if (error || !data) throw new PlanDataError(error?.message ?? "no data");
  const rows = data.products.map((p) => ({ name: p.name, quantity: p.quantity === null ? null : Number(p.quantity), unit: p.unit, low: p.low, low_stock_threshold: p.low_stock_threshold === null ? null : Number(p.low_stock_threshold) }));
  if (rows.length === 0) return info(lang, t(lang, "stock_none"));
  const wanted = draft.extraction.items[0]?.description;
  if (wanted) {
    const hit = findProduct(rows, wanted);
    if (!hit) return info(lang, t(lang, "stock_not_found", { name: wanted }));
    if (hit.quantity === null) return info(lang, t(lang, "stock_untracked", { name: hit.name }));
    const card: Card = { type: "stock", rows: [hit], low_count: hit.low ? 1 : 0, recent: data.recent.filter((r) => r.product_name === hit.name).slice(0, 5) };
    return answer(lang, t(lang, "stock_one", { qty: qtyText(hit.quantity, hit.unit), name: hit.name, low: hit.low ? 1 : 0 }), card);
  }
  const low = rows.filter((r) => r.low);
  const card: Card = { type: "stock", rows: rows.slice(0, 12), low_count: low.length, recent: data.recent.slice(0, 6) };
  return answer(lang, t(lang, "stock_all", { count: rows.length, low: low.length, names: low.slice(0, 4).map((r) => r.name).join(", ") }), card);
}

async function planStockUpdate(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const lang = draft.language;
  const item = draft.extraction.items[0];
  const mode = draft.extraction.stock_mode ?? "add";
  if (!item?.description || item.quantity === null || (item.quantity <= 0 && mode !== "set")) return info(lang, t(lang, "stock_need_details"));
  // Use the stored name when the product exists, so "rice" updates "Rice (50kg)" rather than creating a twin.
  const { data } = await ctx.store.rpc<StockOverview>("get_stock_overview", { p_business_id: ctx.store.businessId });
  const existing = data ? findProduct(data.products, item.description) : undefined;
  const price = item.unit_price ? reconcileMoney(item.unit_price) : null;
  return prepare(ctx, draft, "stock", {
    product_name: existing?.name ?? item.description,
    mode,
    quantity: item.quantity,
    unit: existing?.unit ?? item.unit ?? null,
    ...(price && price.status === "ok" ? { selling_price_kobo: price.kobo } : {}),
  }, []);
}

// ── Debt reminder: a draft the trader sends; Muyiwa never sends messages ───
async function planReminder(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const lang = draft.language;
  if (!draft.extraction.customer_name && !draft.resolved.customer_id) return clarify(draft, "customer_name", t(lang, "ask_customer_name"));
  const cust = await customerStep(ctx, draft, false);
  if (cust.kind === "stop") return cust.outcome;
  if (cust.kind !== "existing") return clarify(draft, "customer_name", t(lang, "ask_customer_name"));
  pr(ctx).emit("retrieving_data", "balance");
  const { data, error } = await ctx.store.rpc<Record<string, number | string>>("get_customer_balance", {
    p_business_id: ctx.store.businessId,
    p_customer_id: cust.customer.customer_id,
  });
  if (error || !data) throw new PlanDataError(error?.message ?? "no data");
  const owed = Number(data.outstanding_kobo);
  const name = String(data.name);
  if (!(owed > 0)) return info(lang, t(lang, "reminder_none", { name }));
  const shop = (await ctx.store.businessName?.().catch(() => null)) ?? "your shop";
  const message = t(lang, "reminder_message", { name, shop, amount: formatKobo(owed) });
  const card: Card = { type: "reminder", customer_name: name, phone_number: cust.customer.phone_number, outstanding_kobo: owed, message };
  return { ...answer(lang, t(lang, "reminder_ready", { name, amount: formatKobo(owed) }), card), data: { type: "answer", language: lang, card, draft: null, speech: t(lang, "reminder_ready", { name, amount: formatKobo(owed) }) } };
}

// ── Navigation (fixed paths only; customers resolved against the trader's own records) ──
async function planNavigate(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const lang = draft.language;
  const dest = draft.extraction.destination;
  if (!dest) return info(lang, t(lang, "navigate_where"));
  if (dest === "customer") {
    if (!draft.extraction.customer_name && !draft.resolved.customer_id) {
      return go(lang, "customers", DESTINATION_PATHS.customers, PLACE_NAMES.customers[lang]);
    }
    const step = await customerStep(ctx, draft, false);
    if (step.kind === "stop") return step.outcome;
    if (step.kind !== "existing") return go(lang, "customers", DESTINATION_PATHS.customers, PLACE_NAMES.customers[lang]);
    return go(lang, "customer", customerPath(step.customer.customer_id), step.customer.name);
  }
  const fixed = dest as FixedDestination;
  return go(lang, fixed, DESTINATION_PATHS[fixed], PLACE_NAMES[fixed][lang]);
}

function go(lang: Lang, destination: Navigation["destination"], path: string, place: string): Outcome {
  return { text: t(lang, "navigating", { place }), data: { type: "info", language: lang, draft: null, navigate: { destination, path } } };
}

// ── Financial writes (prepared, never executed here) ─────────────────────
async function planSale(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const ex = draft.extraction;
  const lang = draft.language;
  const notes: string[] = [];

  const total = reconcileMoney(ex.total_amount);
  const paid = reconcileMoney(ex.amount_paid);
  const issue = moneyIssue(draft, total, "total") ?? moneyIssue(draft, paid, "amount_paid");
  if (issue) return issue;

  const priced = ex.items.map((i) => ({ item: i, price: reconcileMoney(i.unit_price) }));
  for (const p of priced) {
    const m = moneyIssue(draft, p.price, "total");
    if (m) return m;
  }

  let lines: Line[];
  if (priced.length > 0 && priced.every((p) => p.price.status === "ok")) {
    lines = priced.map((p) => ({
      description: itemLabel(p.item).slice(0, 200),
      quantity: cleanQuantity(p.item.quantity),
      unit_price_kobo: (p.price as { kobo: number }).kobo,
    }));
    priced.forEach((p) => {
      const n = wordsNote(p.price, p.item.description);
      if (n) notes.push(n);
    });
    const itemsTotal = lines.reduce((s, l) => s + lineTotalKobo(l.quantity, l.unit_price_kobo), 0);
    if (total.status === "ok" && total.kobo !== itemsTotal) {
      return clarify(draft, "total", t(lang, "items_total_mismatch", { items: formatKobo(itemsTotal), total: formatKobo(total.kobo) }));
    }
  } else if (total.status === "ok") {
    lines = [singleLine(ex.items, total.kobo)];
    const n = wordsNote(total, "Total");
    if (n) notes.push(n);
  } else {
    return clarify(draft, "total", t(lang, "ask_total"));
  }
  const totalKobo = lines.reduce((s, l) => s + lineTotalKobo(l.quantity, l.unit_price_kobo), 0);

  const cust = await customerStep(ctx, draft, true);
  if (cust.kind === "stop") return cust.outcome;
  const who = cust.kind === "existing" ? cust.customer.name : cust.kind === "new" ? cust.name : "the customer";

  let paidKobo: number;
  if (paid.status === "ok") {
    paidKobo = paid.kobo;
    const n = wordsNote(paid, "Paid");
    if (n) notes.push(n);
  } else if (ex.payment === "full") paidKobo = totalKobo;
  else if (ex.payment === "none") paidKobo = 0;
  else return clarify(draft, "amount_paid", t(lang, "ask_paid", { who }));

  if (paidKobo < totalKobo && cust.kind === "none") {
    return clarify(draft, "customer_name", t(lang, "ask_customer_for_credit"));
  }

  return prepare(
    ctx,
    draft,
    "sale",
    {
      items: lines,
      amount_paid_kobo: paidKobo,
      customer_id: cust.kind === "existing" ? cust.customer.customer_id : null,
      new_customer_name: cust.kind === "new" ? cust.name : null,
      new_customer_phone: cust.kind === "new" ? ex.customer_phone : null,
    },
    notes,
  );
}

function matchReference(ref: string | null, rows: HistoryRow[]): HistoryRow | undefined {
  if (!ref) return undefined;
  const digits = ref.replace(/\D/g, "");
  return rows.find((r) => r.reference_number.toLowerCase() === ref.toLowerCase() || (digits && Number(r.reference_number.replace(/\D/g, "")) === Number(digits)));
}

async function planRepayment(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const ex = draft.extraction;
  const lang = draft.language;
  const amount = reconcileMoney(ex.amount ?? ex.amount_paid);
  const issue = moneyIssue(draft, amount, "amount");
  if (issue) return issue;
  if (!ex.customer_name && !draft.resolved.customer_id) return clarify(draft, "customer_name", t(lang, "ask_customer_name"));

  const cust = await customerStep(ctx, draft, false);
  if (cust.kind === "stop") return cust.outcome;
  if (cust.kind !== "existing") return clarify(draft, "customer_name", t(lang, "ask_customer_name"));
  const c = cust.customer;
  if (amount.status !== "ok") {
    return clarify({ ...draft, resolved: { ...draft.resolved, customer_id: c.customer_id } }, "amount", t(lang, "ask_amount"));
  }

  pr(ctx).emit("retrieving_data", "open_sales");
  const { data, error } = await ctx.store.rpc<HistoryRow[]>("get_transaction_history", {
    p_business_id: ctx.store.businessId,
    p_kind: "sale",
    p_customer_id: c.customer_id,
    p_only_outstanding: true,
    p_limit: 20,
  });
  if (error) throw new PlanDataError(error.message);
  const open = data ?? [];
  if (open.length === 0) return answer(lang, t(lang, "no_debt", { name: c.name }));

  const chosen =
    open.find((r) => r.id === draft.resolved.transaction_id) ?? matchReference(ex.sale_reference, open) ?? (open.length === 1 ? open[0] : undefined);
  if (!chosen) {
    const options = open.map((r) => ({
      label: `${r.reference_number} · ${r.occurred_on} · ${formatKobo(r.outstanding_kobo ?? 0)}`,
      value: r.id,
    }));
    return clarify(
      { ...draft, resolved: { ...draft.resolved, customer_id: c.customer_id } },
      "sale",
      t(lang, "ask_which_sale", { name: c.name, count: open.length }),
      options,
    );
  }
  const notes = [wordsNote(amount, "Amount")].filter((n): n is string => !!n);
  return prepare(ctx, draft, "repayment", { transaction_id: chosen.id, amount_kobo: amount.kobo, customer_id: c.customer_id }, notes);
}

async function planExpense(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const ex = draft.extraction;
  const amount = reconcileMoney(ex.amount ?? ex.total_amount);
  const issue = moneyIssue(draft, amount, "amount");
  if (issue) return issue;
  if (amount.status !== "ok") return clarify(draft, "amount", t(draft.language, "ask_amount"));
  const description = ex.expense_description ?? ex.items[0]?.description ?? null;
  const notes = [wordsNote(amount, "Amount")].filter((n): n is string => !!n);
  return prepare(ctx, draft, "expense", { category: ex.expense_category ?? "other", amount_kobo: amount.kobo, description }, notes);
}

async function planCreateCustomer(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const name = draft.extraction.customer_name;
  if (!name) return clarify(draft, "customer_name", t(draft.language, "ask_customer_name"));
  const res = resolveCustomer(name, await loadCustomers(ctx));
  if (res.status === "found" && res.exact) return answer(draft.language, t(draft.language, "customer_exists", { name: res.customer.name }));
  return prepare(ctx, draft, "customer", { name, phone_number: draft.extraction.customer_phone }, []);
}

// ── Read-only answers (straight from the database) ───────────────────────
async function planBalance(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const lang = draft.language;
  if (!draft.extraction.customer_name && !draft.resolved.customer_id) return clarify(draft, "customer_name", t(lang, "ask_customer_name"));
  const cust = await customerStep(ctx, draft, false);
  if (cust.kind === "stop") return cust.outcome;
  if (cust.kind !== "existing") return clarify(draft, "customer_name", t(lang, "ask_customer_name"));
  pr(ctx).emit("retrieving_data", "balance");
  const { data, error } = await ctx.store.rpc<Record<string, number | string>>("get_customer_balance", {
    p_business_id: ctx.store.businessId,
    p_customer_id: cust.customer.customer_id,
  });
  if (error || !data) throw new PlanDataError(error?.message ?? "no data");
  const outstanding = Number(data.outstanding_kobo);
  const card: Card = {
    type: "balance",
    customer_name: String(data.name),
    outstanding_kobo: outstanding,
    open_sales_count: Number(data.open_sales_count),
    total_sales_kobo: Number(data.total_sales_kobo),
    repaid_kobo: Number(data.repaid_kobo),
  };
  const text =
    outstanding > 0
      ? t(lang, "balance", { name: card.customer_name, amount: formatKobo(outstanding), count: card.open_sales_count })
      : t(lang, "balance_zero", { name: card.customer_name });
  return answer(lang, text, card);
}

async function planHistory(ctx: PlanContext, draft: Draft, kind: "sale" | "expense" | "repayment" | "customer"): Promise<Outcome> {
  const lang = draft.language;
  let customerId: string | null = null;
  if (kind === "customer") {
    if (!draft.extraction.customer_name && !draft.resolved.customer_id) return clarify(draft, "customer_name", t(lang, "ask_customer_name"));
    const cust = await customerStep(ctx, draft, false);
    if (cust.kind === "stop") return cust.outcome;
    if (cust.kind !== "existing") return clarify(draft, "customer_name", t(lang, "ask_customer_name"));
    customerId = cust.customer.customer_id;
  }
  pr(ctx).emit("retrieving_data", kind === "customer" ? "customer_history" : `${kind}s`);
  const { data, error } = await ctx.store.rpc<HistoryRow[]>("get_transaction_history", {
    p_business_id: ctx.store.businessId,
    p_kind: kind === "customer" ? "all" : kind,
    p_customer_id: customerId,
    p_limit: 6,
  });
  if (error) throw new PlanDataError(error.message);
  const rows = data ?? [];
  const what = HISTORY_WHAT[kind][lang];
  if (rows.length === 0) return answer(lang, t(lang, "history_empty", { what }));
  const card: Card = {
    type: "history",
    title: what,
    rows: rows.map((r) => ({
      reference: r.reference_number,
      date: r.occurred_on,
      label:
        r.kind === "expense"
          ? `${r.category ?? "expense"}${r.description ? ` · ${r.description}` : ""}`
          : r.kind === "repayment"
            ? `${r.customer_name ?? ""} → ${r.related_reference ?? ""}`
            : r.customer_name ?? "Walk-in",
      amount_kobo: r.amount_kobo,
      outstanding_kobo: r.kind === "sale" && r.status === "confirmed" ? r.outstanding_kobo : null,
      status: r.status === "reversed" ? "reversed" : r.payment_status ?? r.kind,
    })),
  };
  const first = rows[0];
  const out = answer(lang, t(lang, "history", { what }), card);
  out.data.speech = t(lang, "speak_history", {
    what,
    count: rows.length,
    amount: formatKobo(Number(first.amount_kobo)),
    who: first.kind === "expense" ? "" : first.customer_name ?? "",
  });
  return out;
}

type PeriodTotals = {
  from: string; to: string; sales_count: number; sales_revenue_kobo: number; cash_received_kobo: number; credit_given_kobo: number; expenses_kobo: number;
};
async function planSummary(ctx: PlanContext, draft: Draft, period: "today" | "week"): Promise<Outcome> {
  pr(ctx).emit("retrieving_data", "summary");
  const { data, error } = await ctx.store.rpc<{ today: PeriodTotals; week: PeriodTotals; outstanding_debt_kobo: number }>(
    "get_business_financial_summary",
    { p_business_id: ctx.store.businessId },
  );
  if (error || !data) throw new PlanDataError(error?.message ?? "no data");
  const p = data[period];
  const card: Card = {
    type: "summary",
    period,
    from: p.from,
    to: p.to,
    sales_revenue_kobo: Number(p.sales_revenue_kobo),
    cash_received_kobo: Number(p.cash_received_kobo),
    credit_given_kobo: Number(p.credit_given_kobo),
    expenses_kobo: Number(p.expenses_kobo),
    sales_count: Number(p.sales_count),
    outstanding_debt_kobo: Number(data.outstanding_debt_kobo),
  };
  const out = answer(draft.language, t(draft.language, period === "today" ? "summary_today" : "summary_week"), card);
  out.data.speech = t(draft.language, period === "today" ? "speak_summary_today" : "speak_summary_week", {
    sales: formatKobo(card.sales_revenue_kobo),
    count: card.sales_count,
    cash: formatKobo(card.cash_received_kobo),
    credit: card.credit_given_kobo > 0 ? formatKobo(card.credit_given_kobo) : "",
    spent: formatKobo(card.expenses_kobo),
  });
  return out;
}

async function planDebtors(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  pr(ctx).emit("retrieving_data", "debts");
  const owing = (await loadCustomers(ctx)).filter((c) => c.outstanding_kobo > 0);
  if (owing.length === 0) return answer(draft.language, t(draft.language, "debtors_none"));
  const total = owing.reduce((s, c) => s + Number(c.outstanding_kobo), 0);
  const card: Card = {
    type: "debtors",
    total_kobo: total,
    rows: owing.slice(0, 8).map((c) => ({ name: c.name, outstanding_kobo: Number(c.outstanding_kobo) })),
  };
  return answer(draft.language, t(draft.language, "debtors", { total: formatKobo(total) }), card);
}

async function planSearch(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  pr(ctx).emit("retrieving_data", "customers");
  const rows = searchCustomers(draft.extraction.customer_name ?? "", await loadCustomers(ctx));
  if (rows.length === 0) return answer(draft.language, t(draft.language, "customers_none"));
  const card: Card = {
    type: "customers",
    rows: rows.map((c) => ({ name: c.name, phone_number: c.phone_number, outstanding_kobo: Number(c.outstanding_kobo) })),
  };
  const out = answer(draft.language, t(draft.language, "customers_found", { count: rows.length }), card);
  out.data.speech = `${out.text.replace(/:\s*$/, ".")} ${rows.slice(0, 3).map((c) => c.name).join(", ")}.`;
  return out;
}

/**
 * A general question: the model's short answer, marked as general knowledge so
 * the app can say it isn't from the trader's records. No database access.
 */
async function planGeneral(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const lang = draft.language;
  if (draft.extraction.live) return planLive(ctx, draft);
  const text = draft.extraction.answer?.trim();
  if (!text) return info(lang, t(lang, "general_unknown"));
  return { text, data: { type: "answer", language: lang, draft: null, general: true } };
}

/**
 * A question that needs current information. Answered only when live information is enabled on the server AND the
 * provider can search; otherwise Muyiwa says so instead of guessing. The reply is labelled with where it came from.
 */
async function planLive(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const lang = draft.language;
  const provider = ctx.agent?.provider;
  if (!ctx.live?.enabled || !provider?.search) return info(lang, t(lang, "live_off"));
  pr(ctx).emit("retrieving_data", "live_search", lang);
  const started = Date.now();
  const r = await provider.search({ language: lang, question: ctx.agent?.request ?? "" });
  if (ctx.agent?.metric) {
    Object.assign(ctx.agent.metric, { live_ms: Date.now() - started, live_ok: r.ok, live_sources: r.ok ? r.sources.length : 0, live_tokens_in: r.ok ? r.usage?.inputTokens ?? null : null, live_tokens_out: r.ok ? r.usage?.outputTokens ?? null : null });
  }
  if (!r.ok) return failure(lang, t(lang, "live_failed"));
  const card: Card = { type: "live", sources: r.sources, retrieved_at: new Date().toISOString() };
  return { text: r.text.slice(0, 700), data: { type: "answer", language: lang, card, draft: null, general: true } };
}

/**
 * A multi-step analysis. The model chose a kind and a period preset; everything else (steps, queries,
 * figures, checks) is code and the database. Never writes financial records.
 */
async function planAnalyze(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const lang = draft.language;
  const spec = draft.extraction.analysis;
  if (!spec || !ctx.agent) return info(lang, t(lang, "unsupported"));
  const out = await runAnalysis(
    { store: ctx.store, provider: ctx.agent.provider, progress: pr(ctx), today: ctx.today, conversationId: ctx.conversationId, lang, request: ctx.agent.request, taskKey: ctx.agent.taskKey, signal: ctx.agent.signal },
    spec,
  );
  return out;
}

// ── Removing a saved record (Prototype 1.6) ─────────────────────────────
/** Words that could name a record: its customer, what it was for, its reference or its amount. Case, punctuation and plurals are ignored. */
function voidFilters(ex: Draft["extraction"]): { customer: string | null; words: string[]; kobo: number | null; ref: string | null } {
  const raw = [ex.expense_description, ex.items[0]?.description].filter((x): x is string => !!x).join(" ");
  const stop = new Set(["the", "a", "an", "my", "that", "this", "one", "expense", "expenses", "sale", "sales", "payment", "repayment", "record", "i", "just", "last", "for", "of", "on"]);
  const words = norm(raw).split(" ").map(singular).filter((w) => w.length >= 3 && !stop.has(w));
  const amount = ex.amount ? reconcileMoney(ex.amount) : null;
  return { customer: ex.customer_name ? norm(ex.customer_name) : null, words, kobo: amount && amount.status === "ok" ? amount.kobo : null, ref: ex.sale_reference };
}

function describeRow(lang: Lang, r: HistoryRow): string {
  const what = t(lang, "void_what", { kind: r.kind });
  return `${what} ${r.reference_number} · ${formatKobo(r.amount_kobo ?? 0)}${r.description || r.category ? ` · ${r.description ?? r.category}` : ""}${r.customer_name ? ` · ${r.customer_name}` : ""}`;
}

/**
 * "Remove the expense I just made", "undo that", "delete Mama Tunde's sale". Finds the record in the trader's OWN saved
 * records (never from what the model remembers), prepares a removal the database re-validates, and shows exactly what
 * will go. A removal is a reversal: the row stays in history, marked removed. If the words do not single out one record
 * the trader is asked which; if they name nothing at all, only the newest record of that kind is offered and the card
 * must be confirmed by hand when it is not recent.
 */
async function planVoid(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const ex = draft.extraction;
  const lang = draft.language;
  const kindHint = ex.record_kind ?? null;
  pr(ctx).emit("retrieving_data", "recent_records");
  const { data, error } = await ctx.store.rpc<HistoryRow[]>("get_transaction_history", {
    p_business_id: ctx.store.businessId,
    p_kind: kindHint ?? "all",
    p_customer_id: null,
    p_only_outstanding: false,
    p_limit: 60,
  });
  if (error) throw new PlanDataError(error.message);
  const rows = (data ?? []).filter((r) => r.status === "confirmed");
  if (rows.length === 0) return answer(lang, t(lang, "void_not_found"));
  const newest = (a: HistoryRow, b: HistoryRow) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0);

  const f = voidFilters(ex);
  const chosenId = draft.resolved.transaction_id;
  let target: HistoryRow | undefined = chosenId ? rows.find((r) => r.id === chosenId) : undefined;
  let notes: string[] = [];
  if (!target) {
    const byRef = f.ref ? matchReference(f.ref, rows) : undefined;
    if (byRef) target = byRef;
  }
  if (!target) {
    const hasFilter = !!f.customer || f.words.length > 0 || f.kobo !== null;
    let matches = rows.filter((r) => {
      if (f.customer && !(r.customer_name && norm(r.customer_name).includes(f.customer))) return false;
      if (f.kobo !== null && r.amount_kobo !== f.kobo) return false;
      if (f.words.length) {
        const label = norm(`${r.description ?? ""} ${r.category ?? ""}`).split(" ").map(singular);
        if (!f.words.some((w) => label.some((l) => l.includes(w) || w.includes(l)))) return false;
      }
      return true;
    });
    matches = matches.sort(newest);
    if (hasFilter && matches.length === 0) return answer(lang, t(lang, "void_not_found"));
    if (matches.length === 0) matches = [...rows].sort(newest);
    if (matches.length > 1 && hasFilter) {
      // Several records fit the words: never guess which one to remove.
      const options: ChoiceOption[] = matches.slice(0, 4).map((r) => ({ label: describeRow(lang, r), value: r.id }));
      return clarify(draft, "sale", t(lang, "void_which", { count: matches.length }), options);
    }
    target = matches[0];
    if (!hasFilter) {
      // "Remove that" with nothing to go on: offer the newest record, but a person must look at it first when it
      // is not clearly the one just made.
      const ageH = (Date.now() - new Date(target.created_at).getTime()) / 3_600_000;
      if (!kindHint || ageH > 12) notes = [t(lang, "void_old_note", { what: t(lang, "void_what", { kind: target.kind }), date: target.occurred_on })];
    }
  }
  if (!target) return answer(lang, t(lang, "void_not_found"));
  return prepare(ctx, draft, "void", { record_kind: target.kind, record_id: target.id }, notes);
}

/** Single entry point. Every branch either reads via user-scoped RPCs or prepares a pending operation. */
export async function plan(ctx: PlanContext, draft: Draft): Promise<Outcome> {
  const lang = draft.language;
  switch (draft.intent) {
    case "record_sale":
      return planSale(ctx, draft);
    case "record_repayment":
      return planRepayment(ctx, draft);
    case "record_expense":
      return planExpense(ctx, draft);
    case "create_customer":
      return planCreateCustomer(ctx, draft);
    case "customer_balance":
      return planBalance(ctx, draft);
    case "customer_history":
      return planHistory(ctx, draft, "customer");
    case "sales_history":
      return planHistory(ctx, draft, "sale");
    case "expense_history":
      return planHistory(ctx, draft, "expense");
    case "repayment_history":
      return planHistory(ctx, draft, "repayment");
    case "daily_summary":
      return planSummary(ctx, draft, "today");
    case "weekly_summary":
      return planSummary(ctx, draft, "week");
    case "outstanding_debt":
      return planDebtors(ctx, draft);
    case "search_customers":
      return planSearch(ctx, draft);
    case "stock_check":
      return planStockCheck(ctx, draft);
    case "stock_update":
      return planStockUpdate(ctx, draft);
    case "debt_reminder":
      return planReminder(ctx, draft);
    case "navigate":
      return planNavigate(ctx, draft);
    case "screen": {
      // The browser performs it on the page the trader is looking at; nothing is read or written here.
      const action = draft.extraction.screen_action ?? (draft.extraction.screen_target ? "tap" : "scroll_down");
      const target = draft.extraction.screen_target ?? null;
      const text = action === "tap" ? t(lang, "screen_tap", { target: target ?? "that" }) : t(lang, `screen_${action}` as "screen_back");
      return { text, data: { type: "info", language: lang, draft: null, screen: { action, target } } };
    }
    case "void_record":
      return planVoid(ctx, draft);
    case "confirm":
      // A "yes" is handled by the engine against the pending card; reaching here means none is pending.
      return info(lang, t(lang, "nothing_to_confirm"));
    case "greeting":
      return info(lang, t(lang, "greeting"));
    case "help":
      return info(lang, t(lang, "help"));
    case "general":
      return planGeneral(ctx, draft);
    case "analyze":
      return planAnalyze(ctx, draft);
    default:
      return info(lang, t(lang, "unsupported"));
  }
}
