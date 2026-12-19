// Deterministic customer matching. The model only gives a name as heard;
// this decides which (if any) real customer it refers to — never by guessing.
import type { CustomerRow } from "./types.ts";

// Equivalent Nigerian honorifics ("Iya Tunde" = "Mama Tunde").
const HONORIFIC_SYNONYMS: Record<string, string> = { iya: "mama", maami: "mama", mummy: "mama", baba: "papa", daddy: "papa", oga: "oga" };

export function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // drop tone marks / accents
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => HONORIFIC_SYNONYMS[t] ?? t)
    .join(" ");
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

export type Resolution =
  | { status: "found"; customer: CustomerRow; exact: boolean }
  | { status: "ambiguous"; candidates: CustomerRow[] }
  | { status: "not_found"; similar: CustomerRow[] };

/**
 * 1. Exact match (ignoring case, accents and Iya/Mama) → found.
 * 2. Otherwise every word of the query appears in exactly one customer's name → found (shown on the card for confirmation).
 * 3. Several such customers → ambiguous (Muyiwa asks which).
 * 4. None → not found, with near-spellings offered (never auto-selected).
 */
export function resolveCustomer(query: string, customers: CustomerRow[]): Resolution {
  const q = normalizeName(query);
  if (!q) return { status: "not_found", similar: [] };
  const exact = customers.filter((c) => normalizeName(c.name) === q);
  if (exact.length === 1) return { status: "found", customer: exact[0], exact: true };
  if (exact.length > 1) return { status: "ambiguous", candidates: exact };

  const qTokens = q.split(" ");
  const containing = customers.filter((c) => {
    const tokens = normalizeName(c.name).split(" ");
    return qTokens.every((t) => tokens.includes(t));
  });
  if (containing.length === 1) return { status: "found", customer: containing[0], exact: false };
  if (containing.length > 1) return { status: "ambiguous", candidates: containing.slice(0, 6) };

  const similar = customers
    .map((c) => ({ c, d: levenshtein(normalizeName(c.name), q) }))
    .filter(({ d }) => d <= Math.max(2, Math.floor(q.length / 5)))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map(({ c }) => c);
  return { status: "not_found", similar };
}

/** Customers whose name contains the query (for "search customers"). */
export function searchCustomers(query: string, customers: CustomerRow[]): CustomerRow[] {
  const q = normalizeName(query);
  if (!q) return customers.slice(0, 10);
  return customers.filter((c) => normalizeName(c.name).includes(q) || (c.phone_number ?? "").replace(/\D/g, "").includes(q.replace(/\D/g, "") || "\u0000")).slice(0, 10);
}
