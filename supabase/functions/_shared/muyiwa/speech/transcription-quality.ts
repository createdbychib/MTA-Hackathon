// Transcript comparison and reconciliation between two hearings of the SAME
// recording: Gemini's first pass and a specialist re-transcription that Gemini
// then re-interpreted. Rules (never silently change money, quantities or who):
//  - two different amounts for the same field  → the field is cleared, so the
//    planner asks the trader;
//  - two different quantities                  → kept as the specialist heard,
//    with a note on the confirmation card;
//  - two different customer names              → see reconcileName;
//  - a field only one hearing has              → kept (the card shows it for confirmation).
import { normalizeName, resolveCustomer } from "../customers.ts";
import type { CustomerRow, Extraction, ExtractedItem, MoneyMention } from "../types.ts";

/** Lower-case words with accents removed; digits kept. For comparison only. */
export function words(s: string): string[] {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Word error rate of `hyp` against `ref` (0 = identical). Also used by the evaluation script. */
export function wordErrorRate(ref: string, hyp: string): number {
  const r = words(ref);
  const h = words(hyp);
  if (!r.length) return h.length ? 1 : 0;
  const dp = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= h.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (r[i - 1] === h[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[h.length] / r.length;
}

export type Reconciled = { extraction: Extraction; notes: string[]; conflicts: string[] };

function moneyField(a: MoneyMention | null, b: MoneyMention | null, field: string, conflicts: string[]): MoneyMention | null {
  if (a?.naira != null && b?.naira != null && a.naira !== b.naira) {
    conflicts.push(`amount:${field}`);
    return null; // heard two different amounts: ask, never pick one
  }
  if (a && (a.naira != null || a.text)) return a;
  return b;
}

function sameItem(a: ExtractedItem, b: ExtractedItem): boolean {
  return normalizeName(a.description) === normalizeName(b.description);
}

/**
 * The customer name to use when the two hearings disagree. A name that is
 * exactly one registered customer wins over one that is not, and the card says
 * both hearings. Otherwise the specialist's hearing is kept and the planner's
 * normal checks (ask which / add new / suggestions) take over.
 */
export function reconcileName(
  specialist: string | null,
  gemini: string | null,
  customers: CustomerRow[],
  notes: string[],
  conflicts: string[],
): string | null {
  if (!specialist) return gemini;
  if (!gemini || normalizeName(specialist) === normalizeName(gemini)) return specialist;
  conflicts.push("name");
  const s = resolveCustomer(specialist, customers);
  const g = resolveCustomer(gemini, customers);
  const sReg = s.status === "found" && s.exact;
  const gReg = g.status === "found" && g.exact;
  if (sReg !== gReg) {
    const chosen = sReg ? specialist : gemini;
    const other = sReg ? gemini : specialist;
    const name = (sReg ? s : g) as { customer: CustomerRow };
    notes.push(`Customer: ${name.customer.name} — I also heard “${other}”. Please check.`);
    return chosen;
  }
  return specialist;
}

export function reconcileExtractions(specialist: Extraction, gemini: Extraction, customers: CustomerRow[]): Reconciled {
  const notes: string[] = [];
  const conflicts: string[] = [];
  if (specialist.intent !== gemini.intent) conflicts.push("intent"); // the reinterpretation of the better transcript decides

  let items = specialist.items.length ? specialist.items : gemini.items;
  if (specialist.items.length && gemini.items.length) {
    items = specialist.items.map((it) => {
      const other = gemini.items.find((g) => sameItem(it, g));
      if (!other) return it;
      let out = it;
      if (it.quantity != null && other.quantity != null && it.quantity !== other.quantity) {
        conflicts.push("quantity");
        notes.push(`Quantity of ${it.description}: heard as ${it.quantity} and ${other.quantity}. Please check.`);
      }
      if (it.unit_price?.naira != null && other.unit_price?.naira != null && it.unit_price.naira !== other.unit_price.naira) {
        conflicts.push("amount:unit_price");
        out = { ...out, unit_price: null };
      }
      return out;
    });
  }

  return {
    extraction: {
      ...specialist,
      customer_name: reconcileName(specialist.customer_name, gemini.customer_name, customers, notes, conflicts),
      customer_phone: specialist.customer_phone ?? gemini.customer_phone,
      items,
      total_amount: moneyField(specialist.total_amount, gemini.total_amount, "total", conflicts),
      amount_paid: moneyField(specialist.amount_paid, gemini.amount_paid, "paid", conflicts),
      amount: moneyField(specialist.amount, gemini.amount, "amount", conflicts),
      payment: specialist.payment !== "unknown" ? specialist.payment : gemini.payment,
      expense_category: specialist.expense_category ?? gemini.expense_category,
      expense_description: specialist.expense_description ?? gemini.expense_description,
      sale_reference: specialist.sale_reference ?? gemini.sale_reference,
      destination: specialist.destination ?? gemini.destination,
    },
    notes,
    conflicts,
  };
}
