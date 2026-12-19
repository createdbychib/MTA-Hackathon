/* eslint-disable @typescript-eslint/no-explicit-any -- probes read untyped Google wire JSON and the SDK Interactions params are typed too narrowly for a diagnostic */
// Gemini TTS diagnostic (Stage A). Read-only: it never changes the app or its secrets.
//
//   GEMINI_API_KEY=... npm run tts:diagnose
//   optional: GEMINI_TTS_MODEL (default = the app's), GEMINI_TTS_VOICE, TTS_DIAG_TEXT, TTS_DIAG_DELAY_MS (default 3000)
//
// It sends one short sentence through each request shape and reports, for every one:
// HTTP status, Google's own error text, retry/quota hints, returned audio type, and whether the audio
// decodes to a real, non-silent WAV. Raw REST probes separate "Google rejects this request" from
// "our SDK use is wrong". Output is sanitized: the key never appears. Counts as ~6 requests of the
// free-tier quota. Nothing here claims success unless audio was actually decoded.
import { mkdirSync, writeFileSync } from "node:fs";
import { GoogleGenAI } from "@google/genai";
import { DEFAULT_TTS_MODEL, DEFAULT_TTS_VOICE, GeminiSpeechProvider, MUYIWA_STYLE } from "../supabase/functions/_shared/muyiwa/gemini-tts.ts";
import { pcmToWav } from "../supabase/functions/_shared/muyiwa/speech.ts";
import { errorHints, inspectWav, interpret, sanitize, summarizeJson, type ProbeResult } from "./lib/tts-diagnose-lib.ts";

const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.error("Set GEMINI_API_KEY to run the diagnostic. Without it nothing can be learned about Google's behaviour.");
  process.exit(2);
}
const model = process.env.GEMINI_TTS_MODEL || DEFAULT_TTS_MODEL;
const voice = process.env.GEMINI_TTS_VOICE || DEFAULT_TTS_VOICE;
const text = process.env.TTS_DIAG_TEXT || "Today you sold two hundred and fifty thousand naira from six sales.";
const delay = Number(process.env.TTS_DIAG_DELAY_MS ?? 3000);
const BASE = "https://generativelanguage.googleapis.com/v1beta";
mkdirSync("samples/tts-diagnose", { recursive: true });
const clean = (s: string) => sanitize(s, key);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const b64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));

type Wire = { status: number; body: unknown; raw: string; headers: Headers };
async function post(path: string, body: unknown): Promise<Wire> {
  const res = await fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key! }, body: JSON.stringify(body), signal: AbortSignal.timeout(45_000) });
  const raw = await res.text();
  let parsed: unknown = null;
  try { parsed = JSON.parse(raw); } catch { /* keep raw */ }
  return { status: res.status, body: parsed, raw, headers: res.headers };
}

function finish(r: ProbeResult, audio?: { bytes: Uint8Array; mime: string }) {
  if (audio) {
    r.audioMime = audio.mime;
    r.audioBytes = audio.bytes.byteLength;
    let wav = audio.bytes;
    const m = audio.mime.toLowerCase();
    if (m.startsWith("audio/l16") || m.startsWith("audio/pcm")) wav = pcmToWav(audio.bytes, Number(/rate=(\d+)/.exec(m)?.[1] ?? 24000));
    r.wav = inspectWav(wav);
    if (r.wav.ok) writeFileSync(`samples/tts-diagnose/${r.id}.wav`, wav);
  }
  return r;
}

function fromWire(id: string, label: string, ms: number, w: Wire, pick: (body: any) => { data?: string; mime?: string } | undefined): ProbeResult {
  const r: ProbeResult = { id, label, status: w.status, ms, verdict: "http_error" };
  const ra = w.headers.get("retry-after");
  if (ra) r.retryAfter = `Retry-After: ${ra}`;
  if (w.status >= 400) {
    const h = errorHints(w.body);
    r.detail = clean(`${h.status ?? ""} ${h.message ?? w.raw.slice(0, 300)}`.trim());
    if (h.retryDelay) r.retryAfter = `RetryInfo: ${h.retryDelay}`;
    if (h.quota.length) r.quota = h.quota.map(clean);
    return r;
  }
  const got = pick(w.body);
  if (!got?.data) {
    r.verdict = "no_audio";
    r.detail = clean(JSON.stringify(summarizeJson(w.body)).slice(0, 500));
    return r;
  }
  r.verdict = "audio";
  return finish(r, { bytes: b64(got.data), mime: got.mime ?? "audio/wav" });
}

const results: ProbeResult[] = [];
async function probe(id: string, label: string, run: () => Promise<ProbeResult>) {
  const t0 = Date.now();
  let r: ProbeResult;
  try { r = await run(); } catch (e) {
    r = { id, label, status: null, ms: Date.now() - t0, verdict: "exception", detail: clean(`${(e as Error)?.name}: ${(e as Error)?.message}`.slice(0, 300)) };
  }
  results.push(r);
  const wav = r.wav ? (r.wav.ok ? ` wav ${r.wav.sampleRate}Hz ${r.wav.seconds.toFixed(2)}s peak ${r.wav.peak}${r.wav.silent ? " SILENT" : ""}` : ` wav? ${r.wav.reason}`) : "";
  console.log(`${id === "models" ? "INFO" : r.verdict === "audio" ? "OK  " : "FAIL"} ${id.padEnd(16)} ${String(r.status ?? "-").padStart(3)} ${String(r.ms).padStart(6)} ms  ${label}`);
  if (r.audioMime) console.log(`       audio: ${r.audioMime}, ${r.audioBytes} B${wav}`);
  if (r.detail) console.log(`       detail: ${r.detail}`);
  if (r.retryAfter) console.log(`       ${r.retryAfter}`);
  if (r.quota?.length) console.log(`       quota: ${r.quota.join("; ")}`);
  await sleep(delay);
}

console.log(`Gemini TTS diagnostic  model=${model}  voice=${voice}\nsdk=@google/genai (installed)  text="${text}"\n`);

// P0: what does this key see? supportedGenerationMethods tells us whether the model is meant for generateContent at all.
await probe("models", "list models visible to this key (TTS only)", async () => {
  const t0 = Date.now();
  const res = await fetch(`${BASE}/models?pageSize=1000`, { headers: { "x-goog-api-key": key! }, signal: AbortSignal.timeout(30_000) });
  const raw = await res.text();
  const r: ProbeResult = { id: "models", label: "", status: res.status, ms: Date.now() - t0, verdict: res.ok ? "no_audio" : "http_error" };
  if (!res.ok) { r.detail = clean(raw.slice(0, 300)); return r; }
  const list = (JSON.parse(raw).models ?? []) as Array<{ name: string; supportedGenerationMethods?: string[] }>;
  const tts = list.filter((m) => /tts/i.test(m.name));
  const mine = list.find((m) => m.name === `models/${model}`);
  r.detail = `${list.length} models; TTS: ${tts.map((m) => `${m.name.replace("models/", "")} [${(m.supportedGenerationMethods ?? []).join(",")}]`).join("; ") || "none"}; configured model ${mine ? `FOUND [${(mine.supportedGenerationMethods ?? []).join(",")}]` : "NOT in the list"}`;
  r.verdict = "no_audio"; // informational; not an audio probe
  return r;
});

const gcBody = (withStyle: boolean) => ({
  contents: [{ role: "user", parts: [withStyle ? { text, speechMetadata: { style: MUYIWA_STYLE } } : { text }] }],
  generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
});
const pickGc = (b: any) => { const p = b?.candidates?.[0]?.content?.parts?.find((x: any) => x.inlineData?.data); return p ? { data: p.inlineData.data, mime: p.inlineData.mimeType } : undefined; };

await probe("rest_gc_style", "REST generateContent, with part.speechMetadata (the app's shape)", async () => {
  const t0 = Date.now(); const w = await post(`/models/${model}:generateContent`, gcBody(true)); return fromWire("rest_gc_style", "", Date.now() - t0, w, pickGc);
});
await probe("rest_gc_plain", "REST generateContent, plain text only", async () => {
  const t0 = Date.now(); const w = await post(`/models/${model}:generateContent`, gcBody(false)); return fromWire("rest_gc_plain", "", Date.now() - t0, w, pickGc);
});
await probe("sdk_adapter", "the app's own GeminiSpeechProvider (SDK generateContent path)", async () => {
  const t0 = Date.now();
  const res = await new GeminiSpeechProvider(key, { model, voice, timeoutMs: 40_000 }).synthesize({ text, lang: "en", pace: "normal" });
  const r: ProbeResult = { id: "sdk_adapter", label: "", status: null, ms: Date.now() - t0, verdict: res.ok ? "audio" : "http_error" };
  if (res.ok) return finish(r, { bytes: res.audio, mime: res.mimeType });
  r.detail = clean(`${res.error}${res.detail ? ` — ${res.detail}` : ""}`);
  return r;
});

// Interactions API, request shape as shown in Google's TTS documentation (unary, audio response).
const ixBody = { model, input: [{ type: "user_input", content: [{ type: "text", text }] }], response_format: { type: "audio" }, generation_config: { speech_config: [{ voice }] } };
const pickIx = (b: any) => {
  const steps: any[] = b?.steps ?? b?.outputs ?? [];
  for (const s of steps) for (const c of s?.content ?? []) if (c?.type === "audio" && c.data) return { data: c.data as string, mime: c.mime_type as string | undefined };
  return undefined;
};
await probe("rest_interactions", "REST Interactions API (documented TTS shape, no style)", async () => {
  const t0 = Date.now(); const w = await post("/interactions", ixBody); return fromWire("rest_interactions", "", Date.now() - t0, w, pickIx);
});
await probe("sdk_interactions", "SDK ai.interactions.create (same shape)", async () => {
  const t0 = Date.now();
  const ai = new GoogleGenAI({ apiKey: key });
  const out: any = await (ai.interactions as any).create({ model, input: ixBody.input, response_format: ixBody.response_format, generation_config: ixBody.generation_config });
  const got = pickIx(out);
  const r: ProbeResult = { id: "sdk_interactions", label: "", status: 200, ms: Date.now() - t0, verdict: got ? "audio" : "no_audio" };
  if (!got) { r.detail = clean(JSON.stringify(summarizeJson(out)).slice(0, 500)); return r; }
  return finish(r, { bytes: b64(got.data), mime: got.mime ?? "audio/wav" });
});

console.log("\n── Reading ──");
const reading = interpret(results);
for (const l of reading.length ? reading : ["Nothing conclusive; paste the output above."]) console.log("• " + l);
console.log("\nSuccess is only counted where a WAV decoded with non-silent samples (files in samples/tts-diagnose/). Listen to them.");
console.log("Not covered here: your deployed function's logs, secrets, and Supabase egress. For those see docs/TTS_DIAGNOSIS.md.");
writeFileSync("samples/tts-diagnose/result.json", JSON.stringify({ at: new Date().toISOString(), model, voice, results, reading }, null, 2));
