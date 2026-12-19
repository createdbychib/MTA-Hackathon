// Prototype 1.5: a clear instruction to record something IS the trader's authorisation to save it.
//
// The Save button stays, but it is no longer the only way to commit. After the planner has produced a
// database-priced proposal (customer resolved, amounts calculated by PostgreSQL), this decides whether
// the trader's own words already authorised it. The write itself is the SAME call the button makes
// (assistant_confirm_operation): server-side, idempotent per operation, and reported as saved only
// after the database returns the saved record.
//
// A card is kept (no auto-save) when something needs a human look:
//   • the trader turned auto-save off in Settings;
//   • the words are a question, a hedge or a draft request ("should I record…", "draft a sale");
//   • the proposal carries a note (backup transcription, similar customer name, …);
//   • it would create a NEW customer as a side effect;
//   • the audio was unclear, or the amount is unusually large.
// Sending a message (reminders) is never part of this: those stay with the trader.
import { normalizeUtterance } from "./confirmation.ts";
import type { OperationKind } from "./types.ts";

/** Above this (₦1,000,000, in kobo) a card is always shown first. */
export const LARGE_AMOUNT_KOBO = 100_000_000;

const HEDGE = /\b(should i|shall i|do you think|what if|if i|suppose|supposing|draft|preview|check|how much would|not yet|don t save|do not save|dont save|hold|maybe|abi)\b/;
/** "Can you remove the expense?" is a polite instruction, not a question about ability: it names an action. */
const POLITE_REQUEST = /^(?:(?:oh|ok|okay|hey|so|please|abeg|muyiwa)\s+)*(?:can|could|would|will)\s+you\s+(?:please\s+|abeg\s+)?(?:record|save|add|log|enter|put|write|remove|delete|void|undo|reverse|take out|mark)\b/;
/** A bare ability/permission question ("can you ...", "would you ...") that does NOT name a saving action. */
const ABILITY_QUESTION = /\b(can you|could you|would you)\b/;

export type AutoSaveInput = {
  words: string;
  kind: OperationKind;
  preview: Record<string, unknown>;
  notes: readonly string[];
  /** Trader preference (Settings). undefined = migration not applied = default on. */
  prefEnabled: boolean | undefined;
  /** The recording was flagged unclear by the model. */
  audioUnclear?: boolean;
};

export type AutoSaveDecision = { save: boolean; reason: string };

function amountKobo(p: Record<string, unknown>): number {
  const n = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : 0);
  return Math.max(n(p.total_amount_kobo), n(p.amount_kobo), n(p.amount_paid_kobo));
}

export function autoSaveDecision(i: AutoSaveInput): AutoSaveDecision {
  if (i.prefEnabled === false) return { save: false, reason: "preference_off" };
  const s = normalizeUtterance(i.words);
  if (!s) return { save: false, reason: "empty" };
  const polite = POLITE_REQUEST.test(s);
  if (HEDGE.test(s) || (!polite && (/\?\s*$/.test(i.words.trim()) || ABILITY_QUESTION.test(s)))) return { save: false, reason: "not_an_instruction" };
  if (i.audioUnclear) return { save: false, reason: "unclear_audio" };
  if (i.notes.length > 0) return { save: false, reason: "needs_review" };
  if (i.kind === "sale" && typeof i.preview.new_customer_name === "string" && i.preview.new_customer_name) return { save: false, reason: "new_customer" };
  if (amountKobo(i.preview) > LARGE_AMOUNT_KOBO) return { save: false, reason: "large_amount" };
  return { save: true, reason: "explicit_instruction" };
}
