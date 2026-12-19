// Deterministic Nigerian money handling. Integer kobo only (BigInt for maths).
import type { MoneyMention } from "./types.ts";

export const MAX_KOBO = 1_000_000_000_000; // ₦10 billion, same ceiling as the database

const MULTIPLIERS: Record<string, bigint> = {
  "": BigInt(1),
  k: BigInt(1_000),
  thousand: BigInt(1_000),
  thousands: BigInt(1_000),
  m: BigInt(1_000_000),
  mil: BigInt(1_000_000),
  million: BigInt(1_000_000),
  millions: BigInt(1_000_000),
  b: BigInt(1_000_000_000),
  bn: BigInt(1_000_000_000),
  billion: BigInt(1_000_000_000),
};

/**
 * Parses amounts written with digits: "85k", "₦85,000", "N20,000", "1.5m",
 * "85 thousand naira", "2 million", "85000.50". Returns kobo, or null when the
 * text is not a digit-based amount (e.g. Yoruba or English number words).
 */
export function parseAmountTextToKobo(input: string | null | undefined): number | null {
  if (!input) return null;
  let s = input.toLowerCase().normalize("NFKC").trim();
  s = s.replace(/^(₦|ngn|n)\s*(?=\d)/, "").replace(/\s*(naira|ngn|₦)\s*$/, "").trim();
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*(k|thousands?|m|mil|millions?|bn?|billion)?$/.exec(s);
  if (!m) return null;
  const whole = BigInt(m[1].replace(/,/g, ""));
  const fracDigits = m[2] ?? "";
  const mult = MULTIPLIERS[m[3] ?? ""];
  // value_kobo = (whole + frac) * mult * 100, exactly.
  const scale = BigInt(10) ** BigInt(fracDigits.length);
  const numerator = (whole * scale + BigInt(fracDigits || "0")) * mult * BigInt(100);
  if (numerator % scale !== BigInt(0)) return null; // finer than 1 kobo
  const kobo = numerator / scale;
  if (kobo > BigInt(MAX_KOBO)) return null;
  return Number(kobo);
}

/** Model-supplied naira number → kobo, if it is a sane value with ≤ 2 decimals. */
export function nairaToKobo(naira: number | null | undefined): number | null {
  if (typeof naira !== "number" || !Number.isFinite(naira) || naira < 0) return null;
  const kobo = Math.round(naira * 100);
  if (Math.abs(naira * 100 - kobo) > 1e-6 || kobo > MAX_KOBO) return null;
  return kobo;
}

export type Reconciled =
  | { status: "ok"; kobo: number; fromWords: boolean; text: string | null }
  | { status: "mismatch"; textKobo: number; modelKobo: number; text: string }
  | { status: "missing" };

/**
 * Never trust the model's number alone. If the trader's words contain a
 * digit-based amount we parse it ourselves; if that disagrees with the model,
 * we ask. Amounts said in words are accepted from the model but flagged so the
 * confirmation card shows how they were understood.
 */
export function reconcileMoney(m: MoneyMention | null | undefined): Reconciled {
  if (!m) return { status: "missing" };
  const fromText = parseAmountTextToKobo(m.text);
  const fromModel = nairaToKobo(m.naira);
  if (fromText !== null) {
    if (fromModel !== null && fromModel !== fromText) {
      return { status: "mismatch", textKobo: fromText, modelKobo: fromModel, text: m.text ?? "" };
    }
    return { status: "ok", kobo: fromText, fromWords: false, text: m.text };
  }
  if (fromModel !== null) return { status: "ok", kobo: fromModel, fromWords: true, text: m.text };
  return { status: "missing" };
}

/** quantity × unit price, nearest kobo, halves away from zero (mirrors the database). */
export function lineTotalKobo(quantity: number, unitPriceKobo: number): number {
  const milli = BigInt(Math.round(quantity * 1000));
  const product = milli * BigInt(unitPriceKobo);
  const whole = product / BigInt(1000);
  return Number((product % BigInt(1000)) * BigInt(2) >= BigInt(1000) ? whole + BigInt(1) : whole);
}

const naira = new Intl.NumberFormat("en-NG", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
/** "₦85,000" or "₦85,000.50" (display only). */
export function formatKobo(kobo: number): string {
  const sign = kobo < 0 ? "-" : "";
  const abs = Math.abs(kobo);
  const whole = naira.format(Math.trunc(abs / 100));
  const rest = abs % 100;
  return `${sign}₦${whole}${rest ? `.${String(rest).padStart(2, "0")}` : ""}`;
}
