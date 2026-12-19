// Comparative speech evaluation: Gemini vs NaijaLLM on the SAME real recordings.
//
//   GEMINI_API_KEY=... NAIJA_ASR_KEY=... npm run eval:speech -- samples/speech/manifest.json
//   npm run eval:speech -- samples/speech/manifest.json --dry      (offline check of the script itself)
//
// Manifest entries (paths relative to the manifest):
//   { "file": "ng-en-juwon.webm", "variety": "nigerian_english", "reference": "Juwon bought three bags of rice for 30k",
//     "customer": "Juwon", "amounts": [30000], "quantities": [3] }
// plus an optional top-level "customers": ["Juwon", "Mama Tunde", ...] (the trader's registered names).
//
// Measured per recording and summarised per variety: WER of each provider against
// the reference, customer-name accuracy, amount and quantity accuracy (from Gemini's
// interpretation of each transcript), language-classification accuracy, the route
// the router WOULD take, latency, Gemini and NaijaLLM call counts.
// Nothing here sets routing thresholds: it produces the evidence to choose them.
// Runs are paced for free-tier limits (Gemini ~15/min, NaijaLLM 10/min per key).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { toBase64 } from "../supabase/functions/_shared/muyiwa/audio.ts";
import { normalizeName } from "../supabase/functions/_shared/muyiwa/customers.ts";
import { DEFAULT_GEMINI_MODEL, GeminiProvider } from "../supabase/functions/_shared/muyiwa/gemini.ts";
import { validateExtraction, validateVoiceInterpretation } from "../supabase/functions/_shared/muyiwa/schema.ts";
import { routingConfigFromEnv } from "../supabase/functions/_shared/muyiwa/speech/config.ts";
import { effectiveVariety, validateLanguageId } from "../supabase/functions/_shared/muyiwa/speech/language-detector.ts";
import { isSpeechVariety, LANGUAGE_REGISTRY, naijaCodeFor, type SpeechVariety } from "../supabase/functions/_shared/muyiwa/speech/language-registry.ts";
import { assessName } from "../supabase/functions/_shared/muyiwa/speech/name-intelligence.ts";
import { NaijaLlmStt } from "../supabase/functions/_shared/muyiwa/speech/naijallm-stt.ts";
import { decideRoute } from "../supabase/functions/_shared/muyiwa/speech/router.ts";
import { wordErrorRate } from "../supabase/functions/_shared/muyiwa/speech/transcription-quality.ts";
import type { CustomerRow, Extraction, IntentProvider, ProviderResult } from "../supabase/functions/_shared/muyiwa/types.ts";
import type { SttProvider } from "../supabase/functions/_shared/muyiwa/speech/types.ts";

type Entry = { file: string; variety: string; reference: string; customer?: string; amounts?: number[]; quantities?: number[]; duration_ms?: number };
type Manifest = { customers?: string[]; recordings: Entry[] } | Entry[];

const args = process.argv.slice(2);
const dry = args.includes("--dry");
const manifestPath = args.find((a) => !a.startsWith("--"));
if (!manifestPath) {
  console.error("Usage: npm run eval:speech -- <manifest.json> [--dry]");
  process.exit(2);
}
if (!dry && !process.env.GEMINI_API_KEY) {
  console.error("Set GEMINI_API_KEY (and NAIJA_ASR_KEY to compare). Nothing was sent.");
  process.exit(2);
}
const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
const recordings = Array.isArray(raw) ? raw : raw.recordings;
const customers: CustomerRow[] = (Array.isArray(raw) ? [] : raw.customers ?? []).map((name, i) => ({ customer_id: String(i), name, phone_number: null, outstanding_kobo: 0, open_sales_count: 0 }));
const MIME: Record<string, string> = { ".webm": "audio/webm", ".ogg": "audio/ogg", ".m4a": "audio/m4a", ".mp4": "audio/m4a" };
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── Providers (real, or offline stand-ins for --dry) ─────────────────────
const gemini: IntentProvider = dry
  ? { name: "dry", model: "dry", extract: async (req): Promise<ProviderResult> => ({ ok: true, raw: dryRaw(req.message, !!req.audio) }) }
  : new GeminiProvider(process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, 30_000);
const naija: SttProvider | null = dry
  ? { name: "dry", transcribe: async () => ({ ok: true, text: "Juwon bought three bags of rice for 30k", ms: 1 }) }
  : process.env.NAIJA_ASR_KEY
    ? new NaijaLlmStt({ key: process.env.NAIJA_ASR_KEY, timeoutMs: 300_000, perMinute: 10 }) // eval: the documented 300 s timeout
    : null;
function dryRaw(message: string | null, audio: boolean) {
  const ex = { language: "en", intent: "record_sale", customer_name: message ? "Juwon" : "June", customer_phone: null, items: [{ description: "rice", quantity: 3, unit: "bag", unit_price: null }], total_amount: { naira: 30000, text: "30k" }, amount_paid: null, payment: "none", amount: null, expense_category: null, expense_description: null, sale_reference: null, destination: null };
  return audio ? { transcript: "June bought three bags of rice for 30k", audio_status: "clear", ...ex, speech: { primary: "nigerian_english", secondary: null, code_switching: false, uncertain: [] } } : ex;
}

// ── Scoring helpers ──────────────────────────────────────────────────────
const hasName = (text: string, name?: string) => (name ? ` ${normalizeName(text)} `.includes(` ${normalizeName(name)} `) : null);
function amountsOk(e: Extraction | null, want?: number[]) {
  if (!want?.length) return null;
  if (!e) return false;
  const got = [e.total_amount?.naira, e.amount_paid?.naira, e.amount?.naira, ...e.items.map((i) => i.unit_price?.naira)].filter((n): n is number => typeof n === "number");
  return want.every((w) => got.includes(w));
}
function quantitiesOk(e: Extraction | null, want?: number[]) {
  if (!want?.length) return null;
  if (!e) return false;
  return want.every((w) => e.items.some((i) => i.quantity === w));
}
const config = { ...routingConfigFromEnv((k) => process.env[k]), enabled: true };

type Row = {
  file: string; variety: string; predicted: string; lang_ok: boolean; route: string; route_ok: boolean; provider: string;
  gemini_wer: number | null; naija_wer: number | null;
  gemini_name: boolean | null; naija_name: boolean | null;
  gemini_amounts: boolean | null; naija_amounts: boolean | null; gemini_qty: boolean | null; naija_qty: boolean | null;
  gemini_ms: number; naija_ms: number | null; gemini_calls: number; naija_calls: number; note?: string;
};
const rows: Row[] = [];

for (const [i, r] of recordings.entries()) {
  if (!isSpeechVariety(r.variety)) {
    console.warn(`skip ${r.file}: unknown variety "${r.variety}"`);
    continue;
  }
  const bytes = new Uint8Array(readFileSync(join(dirname(manifestPath), r.file)));
  const mimeType = MIME[extname(r.file).toLowerCase()] ?? "audio/webm";
  const durationMs = r.duration_ms ?? 0;
  const context = { history: [], draft: null, pending: null, today };
  if (i > 0 && !dry) await sleep(7_000);

  // Gemini pass 1: transcript + interpretation + language ID (as in production).
  const t0 = Date.now();
  const res = await gemini.extract({ ...context, message: null, audio: { mimeType, base64: toBase64(bytes), durationMs }, identifyLanguage: true });
  const geminiMs = Date.now() - t0;
  let gTranscript = "";
  let gExtraction: Extraction | null = null;
  let predicted: SpeechVariety = "unknown";
  let note: string | undefined;
  if (res.ok) {
    try {
      const v = validateVoiceInterpretation(res.raw);
      gTranscript = v.transcript;
      gExtraction = v.extraction;
      predicted = effectiveVariety(validateLanguageId((res.raw as Record<string, unknown>).speech), config.codeSwitch);
    } catch {
      note = "gemini_malformed";
    }
  } else note = `gemini_${res.error}`;
  const gold = r.variety;
  const decision = decideRoute(
    { variety: predicted, name: assessName(gExtraction?.customer_name ?? null, customers), nameFlagged: false, durationMs, mimeType, specialistAvailable: true },
    config,
  );
  const goldRoute = LANGUAGE_REGISTRY[gold].route;

  // NaijaLLM with the GOLD language code (measures the recogniser, not the classifier).
  let nTranscript: string | null = null;
  let nExtraction: Extraction | null = null;
  let naijaMs: number | null = null;
  let naijaCalls = 0;
  let geminiCalls = 1;
  const code = naijaCodeFor(gold);
  if (naija && code) {
    const s = await naija.transcribe({ bytes, mimeType, durationMs }, code);
    naijaCalls = 1;
    if (s.ok) {
      nTranscript = s.text;
      naijaMs = s.ms;
      if (!dry) await sleep(6_000);
      const p2 = await gemini.extract({ ...context, message: s.text, transcriptSource: "specialist" });
      geminiCalls = 2;
      if (p2.ok) {
        try {
          nExtraction = validateExtraction(p2.raw);
        } catch {
          note = (note ? note + "," : "") + "pass2_malformed";
        }
      }
    } else note = (note ? note + "," : "") + `naija_${s.error}`;
  }

  rows.push({
    file: r.file, variety: gold, predicted, lang_ok: predicted === gold, route: decision.route, route_ok: decision.route === goldRoute, provider: decision.provider,
    gemini_wer: res.ok ? wordErrorRate(r.reference, gTranscript) : null, naija_wer: nTranscript === null ? null : wordErrorRate(r.reference, nTranscript),
    gemini_name: hasName(gTranscript, r.customer), naija_name: nTranscript === null ? null : hasName(nTranscript, r.customer),
    gemini_amounts: amountsOk(gExtraction, r.amounts), naija_amounts: nTranscript === null ? null : amountsOk(nExtraction, r.amounts),
    gemini_qty: quantitiesOk(gExtraction, r.quantities), naija_qty: nTranscript === null ? null : quantitiesOk(nExtraction, r.quantities),
    gemini_ms: geminiMs, naija_ms: naijaMs, gemini_calls: geminiCalls, naija_calls: naijaCalls, note,
  });
  const last = rows[rows.length - 1];
  const pct = (n: number | null) => (n === null ? "  –  " : `${(n * 100).toFixed(0).padStart(3)}%`);
  console.log(`${r.file.padEnd(28)} ${gold.padEnd(17)} → ${predicted.padEnd(17)} route ${last.route} · WER gemini ${pct(last.gemini_wer)} naija ${pct(last.naija_wer)}${note ? ` · ${note}` : ""}`);
}

// ── Summary per variety ─────────────────────────────────────────────────
const rate = (xs: (boolean | null)[]) => {
  const v = xs.filter((x): x is boolean => x !== null);
  return v.length ? `${Math.round((100 * v.filter(Boolean).length) / v.length)}% (${v.length})` : "–";
};
const mean = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? `${Math.round((100 * v.reduce((a, b) => a + b, 0)) / v.length)}%` : "–";
};
console.log("\nvariety            n  lang-ID  routing  WER gem  WER naija  name gem  name naija  amount gem  amount naija");
for (const v of [...new Set(rows.map((r) => r.variety))]) {
  const g = rows.filter((r) => r.variety === v);
  console.log(
    `${v.padEnd(17)} ${String(g.length).padStart(2)}  ${rate(g.map((r) => r.lang_ok)).padEnd(8)} ${rate(g.map((r) => r.route_ok)).padEnd(8)} ${mean(g.map((r) => r.gemini_wer)).padEnd(8)} ${mean(g.map((r) => r.naija_wer)).padEnd(10)} ${rate(g.map((r) => r.gemini_name)).padEnd(9)} ${rate(g.map((r) => r.naija_name)).padEnd(11)} ${rate(g.map((r) => r.gemini_amounts)).padEnd(11)} ${rate(g.map((r) => r.naija_amounts))}`,
  );
}
const calls = rows.reduce((a, r) => ({ g: a.g + r.gemini_calls, n: a.n + r.naija_calls }), { g: 0, n: 0 });
console.log(`\nCalls: Gemini ${calls.g}, NaijaLLM ${calls.n} (comparison mode runs NaijaLLM on every supported recording; production routing does not).`);
const out = manifestPath.replace(/\.json$/, "") + ".results.json";
writeFileSync(out, JSON.stringify({ model: gemini.model, at: new Date().toISOString(), rows }, null, 2));
console.log(`Per-recording results: ${out}`);
