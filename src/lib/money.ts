/**
 * Money helpers for the UI. Kobo is always an integer; no floating-point maths.
 * These are for INPUT PARSING and PREVIEW DISPLAY only. The database
 * (record_sale etc.) recomputes every total and is the source of truth.
 * No imports so this file runs directly under `node --test`.
 */

const MAX_KOBO = 1_000_000_000_000; // ₦10 billion, same ceiling as the database

/** "₦85,000", "85000", "85,000.5", "1,500.25" → kobo. Returns null if invalid. */
export function parseNairaToKobo(input: string): number | null {
  const cleaned = input.replace(/[₦,\s]/g, "").replace(/^NGN/i, "");
  const match = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const naira = BigInt(match[1]);
  const kobo = BigInt((match[2] ?? "").padEnd(2, "0"));
  const total = naira * BigInt(100) + kobo;
  if (total > BigInt(MAX_KOBO)) return null;
  return Number(total);
}

/** "2", "2.5", "0.333" → thousandths (2000, 2500, 333). Null if invalid or ≤ 0. */
export function parseQuantityMilli(input: string): number | null {
  const match = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(input.trim());
  if (!match) return null;
  const milli = Number(match[1]) * 1000 + Number((match[2] ?? "").padEnd(3, "0"));
  if (milli <= 0 || milli > 1_000_000_000) return null;
  return milli;
}

/** Quantity (thousandths) × unit price (kobo), rounded half away from zero. Mirrors the database rule. */
export function previewLineTotalKobo(quantityMilli: number, unitPriceKobo: number): number {
  const product = BigInt(quantityMilli) * BigInt(unitPriceKobo);
  const thousand = BigInt(1000);
  const whole = product / thousand;
  const remainder = product % thousand;
  return Number(remainder * BigInt(2) >= thousand ? whole + BigInt(1) : whole);
}

/** Thousandths → the number sent to the API (exact for ≤ 3 decimals). */
export function milliToQuantity(milli: number): number {
  return Number(`${Math.trunc(milli / 1000)}.${String(milli % 1000).padStart(3, "0")}`);
}

const nairaFormatter = new Intl.NumberFormat("en-NG", {
  style: "currency",
  currency: "NGN",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Integer kobo → "₦85,000.00" (display only). */
export function formatKobo(kobo: number): string {
  if (!Number.isSafeInteger(kobo)) throw new Error("Amount must be an integer number of kobo.");
  const negative = kobo < 0;
  const abs = Math.abs(kobo);
  // Format naira and kobo separately to avoid float division artefacts.
  const naira = Math.trunc(abs / 100);
  const rest = String(abs % 100).padStart(2, "0");
  const formatted = nairaFormatter.format(naira).replace(/\.00$/, `.${rest}`);
  return negative ? `-${formatted}` : formatted;
}

/** Integer kobo → editable naira text ("85000" or "85000.5"). */
export function koboToInput(kobo: number): string {
  const naira = Math.trunc(kobo / 100);
  const rest = kobo % 100;
  return rest === 0 ? String(naira) : `${naira}.${String(rest).padStart(2, "0")}`;
}
