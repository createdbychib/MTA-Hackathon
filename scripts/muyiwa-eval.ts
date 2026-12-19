// Live language evaluation against the real Gemini API.
//   GEMINI_API_KEY=... [GEMINI_MODEL=...] npm run eval:muyiwa
//   GEMINI_API_KEY=... npm run eval:muyiwa -- --audio samples/manifest.json   (real recordings)
// Sends every fixture in tests/muyiwa/fixtures.ts to the model and compares the
// structured output with the expected extraction. Prints per-case results and
// accuracy per language. Messages are test sentences, not customer data.
import { normalizeName } from "../supabase/functions/_shared/muyiwa/customers.ts";
import { DEFAULT_GEMINI_MODEL, GeminiProvider } from "../supabase/functions/_shared/muyiwa/gemini.ts";
import { reconcileMoney } from "../supabase/functions/_shared/muyiwa/money.ts";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { toBase64 } from "../supabase/functions/_shared/muyiwa/audio.ts";
import { validateExtraction, validateVoiceInterpretation } from "../supabase/functions/_shared/muyiwa/schema.ts";
import type { Extraction, MoneyMention, PendingSummary, ProviderRequest } from "../supabase/functions/_shared/muyiwa/types.ts";
import { COMMAND_CASES, fullExtraction, LANGUAGE_CASES, type Expected } from "../tests/muyiwa/fixtures.ts";

// Free-tier keys allow only a few requests per minute, so the run is paced and
// transient failures (rate limit / overload / timeout) are retried after a wait.
// EVAL_DELAY_MS (default 6000) = pause between cases; EVAL_RETRIES (default 3).
const DELAY_MS = Number(process.env.EVAL_DELAY_MS ?? 6000);
const RETRIES = Number(process.env.EVAL_RETRIES ?? 3);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TRANSIENT = new Set(["rate_limited", "unavailable", "timeout"]);

const provider = new GeminiProvider(process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, 20_000);
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());

const kobo = (mm: MoneyMention | null) => {
  const r = reconcileMoney(mm);
  return r.status === "ok" ? r.kobo : r.status;
};

function compare(expected: Extraction, got: Extraction): string[] {
  const diffs: string[] = [];
  const eq = (label: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) diffs.push(`${label}: expected ${JSON.stringify(a)}, got ${JSON.stringify(b)}`);
  };
  eq("intent", expected.intent, got.intent);
  eq("customer", expected.customer_name && normalizeName(expected.customer_name), got.customer_name && normalizeName(got.customer_name));
  if (expected.total_amount) eq("total", kobo(expected.total_amount), kobo(got.total_amount));
  if (expected.amount_paid) eq("paid", kobo(expected.amount_paid), kobo(got.amount_paid));
  if (expected.amount) eq("amount", kobo(expected.amount), kobo(got.amount));
  if (expected.intent === "record_sale" && !expected.amount_paid) eq("payment", expected.payment, got.payment);
  if (expected.expense_category) eq("category", expected.expense_category, got.expense_category);
  if (expected.intent === "navigate") eq("destination", expected.destination, got.destination);
  const q = expected.items[0]?.quantity;
  if (q) eq("quantity", q, got.items[0]?.quantity ?? null);
  return diffs;
}

if (!process.env.GEMINI_API_KEY) {
  console.error("Set GEMINI_API_KEY to run the live evaluation. (Nothing was sent.)");
  process.exit(2);
}

type Case = { id: string; lang: string; label: string; expected: Expected; request: ProviderRequest; voice: boolean };
const MIME: Record<string, string> = { webm: "audio/webm", ogg: "audio/ogg", m4a: "audio/m4a", mp4: "audio/m4a", aac: "audio/aac", mp3: "audio/mp3", wav: "audio/wav" };

const audioIdx = process.argv.indexOf("--audio");
let cases: Case[];
if (audioIdx > 0) {
  // Manifest: [{ "file": "mama-tunde-rice.webm", "lang": "yo", "expected": { "intent": "record_sale", ... }, "pending"?: {...} }]
  const manifestPath = process.argv[audioIdx + 1];
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { file: string; lang: string; expected: Expected; pending?: PendingSummary; duration_ms?: number }[];
  cases = manifest.map((e) => {
    const bytes = new Uint8Array(readFileSync(join(dirname(manifestPath), e.file)));
    const ext = e.file.split(".").pop()!.toLowerCase();
    return {
      id: e.file, lang: e.lang, label: `[audio ${Math.round(bytes.byteLength / 1024)} KB]`, expected: e.expected, voice: true,
      request: { message: null, audio: { mimeType: MIME[ext] ?? "audio/webm", base64: toBase64(bytes), durationMs: e.duration_ms ?? 0 }, history: [], draft: null, pending: e.pending ?? null, today },
    };
  });
} else {
  cases = [...LANGUAGE_CASES, ...COMMAND_CASES].map((c) => ({
    id: c.id, lang: c.lang, label: `"${c.message}"`, expected: c.expected, voice: false,
    request: { message: c.message, history: [], draft: null, pending: "pending" in c ? (c.pending ?? null) : null, today },
  }));
}

console.log(`Model: ${provider.model} · ${cases.length} ${audioIdx > 0 ? "recordings (one audio inference each)" : "typed cases"}\n`);
const tally: Record<string, { pass: number; total: number }> = {};
let failures = 0;
for (const c of cases) {
  const expected = fullExtraction(c.expected);
  const started = Date.now();
  let res = await provider.extract(c.request);
  for (let attempt = 1; !res.ok && TRANSIENT.has(res.error) && attempt <= RETRIES; attempt++) {
    console.log(`      ... ${res.error}; waiting ${attempt * 20}s then retrying (${attempt}/${RETRIES})`);
    await sleep(attempt * 20_000);
    res = await provider.extract(c.request);
  }
  const ms = Date.now() - started;
  let diffs: string[];
  let transcript = "";
  if (!res.ok) diffs = [`provider error: ${res.error}${res.detail ? ` (${res.detail})` : ""}`];
  else {
    try {
      if (c.voice) {
        const v = validateVoiceInterpretation(res.raw);
        transcript = `${v.transcript} [${v.audio_status}]`;
        diffs = compare(expected, v.extraction);
      } else diffs = compare(expected, validateExtraction(res.raw));
    } catch (e) {
      diffs = [`schema rejected output: ${(e as Error).message}`];
    }
  }
  const t = (tally[c.lang] ??= { pass: 0, total: 0 });
  t.total++;
  if (diffs.length === 0) t.pass++;
  else failures++;
  const tokens = res.ok && res.usage ? ` · ${res.usage.inputTokens ?? "?"} in${res.usage.audioTokens ? ` (${res.usage.audioTokens} audio)` : ""}` : "";
  console.log(`${diffs.length ? "FAIL" : "PASS"}  [${c.lang}] ${c.id} (${ms} ms${tokens})  ${c.label}`);
  if (transcript) console.log(`        heard: ${transcript}`);
  for (const d of diffs) console.log(`        - ${d}`);
  await sleep(DELAY_MS);
}
console.log("\nAccuracy by language:");
for (const [lang, t] of Object.entries(tally)) console.log(`  ${lang.padEnd(6)} ${t.pass}/${t.total}`);
process.exit(failures ? 1 : 0);
