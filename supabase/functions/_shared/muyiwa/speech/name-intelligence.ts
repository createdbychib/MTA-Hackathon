// Business-aware name checking: does the name in a transcript look like a
// mishearing of one of THIS trader's registered customers? ("June" ↔ "Juwon").
// Deterministic and local — no model call. It only produces evidence and
// suggestions; it never changes the customer on its own.
import { normalizeName, resolveCustomer } from "../customers.ts";
import type { CustomerRow } from "../types.ts";

/** Titles that carry no identity on their own ("Mama", "Oga" …), after normalizeName's synonyms. */
const TITLES = new Set(["mama", "papa", "oga", "madam", "aunty", "auntie", "uncle", "alhaji", "alhaja", "chief", "mr", "mrs", "miss", "bros", "sister", "brother", "iyawo", "sisi"]);

/**
 * A coarse sound key for one word, tuned for how English-trained ASR mishears
 * Nigerian names: vowels and the glides w/y/h after the first letter carry
 * little weight ("Juwon" → "jn", "June" → "jn"), and common spelling variants
 * collapse (gb→b, kp→p, ph→f, ck/q→k, soft c→s, dj→j, doubled letters).
 */
export function soundKey(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return "";
  w = w
    .replace(/ph/g, "f")
    .replace(/dj/g, "j")
    .replace(/gb/g, "b")
    .replace(/kp/g, "p")
    .replace(/ck|q/g, "k")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/x/g, "ks")
    .replace(/sh/g, "s");
  const first = w[0];
  const rest = w.slice(1).replace(/[aeiouwyh]/g, "");
  return (first + rest).replace(/(.)\1+/g, "$1");
}

function identityTokens(name: string): string[] {
  return normalizeName(name).split(" ").filter((t) => t && !TITLES.has(t));
}

function editDistance(a: string, b: string): number {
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

/** Two words plausibly the same spoken name. */
function soundsAlike(a: string, b: string): boolean {
  if (a === b) return true;
  const ka = soundKey(a);
  const kb = soundKey(b);
  if (ka.length >= 2 && ka === kb) return true;
  // Close spellings of reasonably long words ("Chinedu" / "Chinedum").
  return Math.min(a.length, b.length) >= 4 && editDistance(a, b) <= 1;
}

export type NameCandidate = { customer: CustomerRow; score: number };

/**
 * Registered customers whose identifying words all sound like the heard words.
 * Score 1 = every heard word matched; titles are ignored on both sides.
 */
export function soundAlikeCustomers(heard: string, customers: CustomerRow[], limit = 3): NameCandidate[] {
  const q = identityTokens(heard);
  if (!q.length) return [];
  const out: NameCandidate[] = [];
  for (const c of customers) {
    const ct = identityTokens(c.name);
    if (!ct.length) continue;
    const matched = q.filter((t) => ct.some((u) => soundsAlike(t, u))).length;
    if (matched === q.length) out.push({ customer: c, score: matched / Math.max(q.length, ct.length) });
    // A name split by the recogniser ("Ju won" → Juwon, "Chi nedu" → Chinedu).
    else if (q.length > 1 && ct.some((u) => soundsAlike(q.join(""), u))) out.push({ customer: c, score: 0.9 });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

export type NameEvidence =
  | { status: "none" } // no customer name in the request
  | { status: "registered"; customer: CustomerRow } // resolves to one registered customer as heard
  | { status: "ambiguous" } // several registered customers fit — the planner will ask
  | { status: "suspect"; candidates: CustomerRow[] } // not registered, but sounds like one who is
  | { status: "new" }; // not registered and sounds like nobody: genuinely new

/** Independent evidence about a heard name, from the trader's own customer list. */
export function assessName(heard: string | null, customers: CustomerRow[]): NameEvidence {
  if (!heard || !identityTokens(heard).length) return { status: "none" };
  const res = resolveCustomer(heard, customers);
  if (res.status === "found") return { status: "registered", customer: res.customer };
  if (res.status === "ambiguous") return { status: "ambiguous" };
  const alike = soundAlikeCustomers(heard, customers).map((c) => c.customer);
  const seen = new Set(alike.map((c) => c.customer_id));
  const candidates = [...alike, ...res.similar.filter((c) => !seen.has(c.customer_id))].slice(0, 3);
  return candidates.length ? { status: "suspect", candidates } : { status: "new" };
}
