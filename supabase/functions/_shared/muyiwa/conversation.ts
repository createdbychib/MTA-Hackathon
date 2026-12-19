// Short-term conversation context and corrections (Prototype 1.3).
//
// Focus answers "who is 'he'?" and "what is 'that'?" from STORED messages and database
// cards only — never from what a model assumed. Corrections change an UNSAVED proposal
// ("change the quantity to five", "don't save that yet") or repeat the last saved sale
// ("add another one"): each produces a fresh proposal that still needs an explicit yes,
// and preparing it cancels the previous card in the same conversation (migration 6).
import type { ConversationFocus, Draft, Extraction, OperationKind, StoredMessage } from "./types.ts";
import { parseAmountTextToKobo } from "./money.ts";

const PRONOUN = /^(he|she|him|her|they|them|this customer|that customer|the customer|that person|am|in|oun)$/i;
export const isPronoun = (s: string | null | undefined) => !!s && PRONOUN.test(s.trim());

/** Most recent customer and action in the conversation, newest first. */
export function deriveFocus(prior: StoredMessage[]): ConversationFocus {
  let customer: string | null = null;
  let last: ConversationFocus["last"] = null;
  for (let i = prior.length - 1; i >= 0 && (!customer || !last); i--) {
    const d = prior[i].structured_data;
    if (!d || prior[i].role !== "assistant") continue;
    const c = d.card;
    const name =
      c?.type === "balance" ? c.customer_name
      : c?.type === "reminder" ? c.customer_name
      : c?.type === "proposal" ? (c.preview.customer_name as string | undefined) ?? (c.kind === "customer" ? (c.preview.name as string | undefined) : undefined)
      : c?.type === "result" ? (c.result.customer_name as string | undefined) ?? (c.kind === "customer" ? (c.result.name as string | undefined) : undefined)
      : d.draft?.resolved.customer_name ?? d.draft?.extraction.customer_name ?? undefined;
    if (!customer && name) customer = String(name);
    if (!last && (c?.type === "proposal" || c?.type === "result")) {
      last = { kind: c.kind, summary: prior[i].content.slice(0, 160), status: c.type === "proposal" ? "proposed" : "saved" };
    }
  }
  return { customer, last };
}

/** The draft behind the most recent SAVED operation of a kind (its proposal message kept it). */
export function lastSavedDraft(prior: StoredMessage[], kind: OperationKind): Draft | null {
  for (let i = prior.length - 1; i >= 0; i--) {
    const d = prior[i].structured_data;
    if (d?.card?.type !== "result" || d.card.kind !== kind || !d.operation_id) continue;
    if (d.draft) return d.draft; // auto-saved: the result carries its own draft (no proposal message was stored)
    const proposal = prior.slice(0, i).reverse().find((m) => m.structured_data?.operation_id === d.operation_id && m.structured_data?.card?.type === "proposal");
    return proposal?.structured_data?.draft ?? null;
  }
  return null;
}

const WORD_NUM: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100, dozen: 12,
};
/** "5", "2.5", "five", "a" → number; anything else → null. Never used for money. */
export function quantityOf(s: string | null | undefined): number | null {
  if (!s) return null;
  const t = s.trim().toLowerCase();
  if (/^\d{1,7}(\.\d{1,3})?$/.test(t)) return Number(t);
  return WORD_NUM[t] ?? null;
}
export const QTY = String.raw`(\d{1,7}(?:\.\d{1,3})?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|hundred|dozen)`;
export const AMOUNT = String.raw`((?:₦|n|ngn)?\s?\d[\d,]*(?:\.\d{1,2})?\s?(?:k|m|thousand|million)?(?:\s?naira)?)`;

export type Correction =
  | { kind: "hold" }
  | { kind: "another" }
  | { kind: "quantity"; value: number }
  | { kind: "amount"; text: string; kobo: number }
  | { kind: "customer"; name: string };

const clean = (s: string) => s.trim().replace(/[.!?]+$/, "").replace(/^(muyiwa[,:]?\s+)/i, "").replace(/^(actually|wait|sorry|no|abeg|oh)[,]?\s+/i, "").trim();

/** Recognises a correction or follow-up on the last proposal / sale. Whole-message matches only. */
export function parseCorrection(text: string): Correction | null {
  const s = clean(text);
  if (/^(don'?t|do not|no|no dey|make you no) (save|record|enter|keep|put)( (that|it|am|this))?( (yet|now|for now))?$/i.test(s) || /^(hold on|not yet|wait first)$/i.test(s)) {
    return { kind: "hold" };
  }
  if (/^(add|record|do|sell|put)( me)? (another|another one|one more|the same( thing)?|same thing)( one| again)?$/i.test(s) || /^(same thing|same) again$/i.test(s)) {
    return { kind: "another" };
  }
  let m = new RegExp(String.raw`^(?:change|make|set|put)\s+(?:that|the|it|this)?\s*(?:quantity|qty|number|amount of items|count)?\s*(?:to|be|as)\s+${QTY}(?:\s+\w+)?$`, "i").exec(s);
  if (!m) m = new RegExp(String.raw`^(?:make it|it'?s|it is|na|e be)\s+${QTY}(?:\s+(?:bags?|cartons?|crates?|pieces?|packs?|tins?|bottles?|units?|kg|kilos?|tubers?|baskets?|dozens?))?$`, "i").exec(s);
  if (m) {
    const q = quantityOf(m[1]);
    if (q !== null && q > 0) return { kind: "quantity", value: q };
  }
  const a = new RegExp(String.raw`^(?:change|make|set)\s+(?:the|that|it'?s)?\s*(?:price|amount|total|cost|money)\s+(?:to|be|as)\s+${AMOUNT}$`, "i").exec(s);
  if (a) {
    const kobo = parseAmountTextToKobo(a[1].replace(/\s/g, ""));
    if (kobo !== null && kobo > 0) return { kind: "amount", text: a[1].trim(), kobo };
  }
  const c = /^(?:change|make|set)\s+(?:the|that)?\s*customer\s+(?:to|be|as)\s+(.{2,60})$/i.exec(s) ?? /^(?:it was|e be|na) for\s+(.{2,60})$/i.exec(s);
  if (c && !isPronoun(c[1])) return { kind: "customer", name: c[1].trim() };
  return null;
}

/** Applies a correction to the draft behind an unsaved proposal. Returns null if it does not fit that kind. */
export function amendDraft(draft: Draft, kind: OperationKind, c: Correction): Draft | null {
  const ex: Extraction = { ...draft.extraction, items: draft.extraction.items.map((i) => ({ ...i })) };
  const next: Draft = { ...draft, extraction: ex, awaiting: null };
  switch (c.kind) {
    case "quantity":
      if ((kind !== "sale" && kind !== "stock") || ex.items.length !== 1) return null;
      ex.items[0].quantity = c.value;
      // A stated total was for the old quantity; keep it only if the price was per unit.
      if (kind === "sale" && !ex.items[0].unit_price) ex.total_amount = null;
      return next;
    case "amount": {
      const mention = { naira: c.kobo / 100, text: c.text };
      if (kind === "sale") {
        ex.total_amount = mention;
        if (ex.items.length === 1) ex.items[0].unit_price = null;
        if (ex.payment === "full") ex.amount_paid = mention;
        return next;
      }
      if (kind === "repayment" || kind === "expense") {
        ex.amount = mention;
        return next;
      }
      return null;
    }
    case "customer":
      if (kind !== "sale" && kind !== "repayment") return null;
      ex.customer_name = c.name;
      next.resolved = {};
      return next;
    default:
      return null;
  }
}
