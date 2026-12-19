// Guard against invented figures. A model-written explanation may only quote numbers that exist in the
// facts the database produced. If it quotes anything else, the app discards the prose and uses the
// deterministic summary. Best-effort and conservative: it checks every number in the text.

const FREE = new Set([0, 1, 2]); // "1 week", "two", "0"... too common to police

/** Collect every number the explanation may legitimately use, from any JSON facts object. */
export function collectFacts(facts: unknown): number[] {
  const out: number[] = [];
  const walk = (v: unknown, key = ""): void => {
    if (typeof v === "number" && Number.isFinite(v)) {
      out.push(v, Math.abs(v));
      if (key.endsWith("_kobo")) out.push(v / 100, Math.abs(v) / 100);
      return;
    }
    if (typeof v === "string") {
      for (const m of v.matchAll(/\d+(?:\.\d+)?/g)) out.push(Number(m[0]));
      return;
    }
    if (Array.isArray(v)) {
      out.push(v.length);
      for (const x of v) walk(x, key);
      return;
    }
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(facts);
  return out;
}

type Token = { raw: string; value: number; suffixed: boolean };

export function numbersIn(text: string): Token[] {
  const tokens: Token[] = [];
  const re = /(\d[\d,]*(?:\.\d+)?)\s?(%|k\b|m\b|bn\b|million\b|thousand\b|billion\b)?/gi;
  for (const m of text.matchAll(re)) {
    const num = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(num)) continue;
    const s = (m[2] ?? "").toLowerCase();
    const mult = s === "k" || s === "thousand" ? 1e3 : s === "m" || s === "million" ? 1e6 : s === "bn" || s === "billion" ? 1e9 : 1;
    tokens.push({ raw: m[0].trim(), value: num * mult, suffixed: mult !== 1 });
  }
  return tokens;
}

export function groundNarrative(text: string, facts: unknown): { ok: boolean; ungrounded: string[] } {
  const allowed = collectFacts(facts);
  const bad: string[] = [];
  for (const tok of numbersIn(text)) {
    if (!tok.suffixed && FREE.has(tok.value)) continue;
    const tol = tok.suffixed ? 0.05 : 0.005; // "₦1.2m" may round; "₦1,234,567" may not
    const ok = allowed.some((a) => Math.abs(a - tok.value) <= Math.max(tok.suffixed ? 0 : 0.5, Math.abs(a) * tol));
    if (!ok) bad.push(tok.raw);
  }
  return { ok: bad.length === 0, ungrounded: bad };
}
