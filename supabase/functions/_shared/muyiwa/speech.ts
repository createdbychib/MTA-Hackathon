// Muyiwa's spoken replies (text-to-speech).
//
// TTS is a separate synthesis step: it reads an ALREADY STORED assistant reply
// aloud. It never interprets anything and never calls the understanding model.
//  - The browser sends only a message id; the text comes from the database
//    (RLS: the caller's own conversation). The endpoint cannot be used to speak
//    arbitrary text.
//  - The spoken text is derived deterministically: the reply's `speech` field
//    (or its text), with references, symbols and amounts made speakable.
//  - Languages are opt-in per provider (TTS_LANGUAGES). A reply in a language
//    the provider is not enabled for is NOT spoken; the text stays.
import { RequestError } from "./errors.ts";
import type { Lang, MuyiwaStore } from "./types.ts";

export type SpeechPace = "normal" | "slow";
export type SpeechFailure = "timeout" | "rate_limited" | "unavailable" | "not_configured" | "empty";
export type SpeechResult =
  | { ok: true; audio: Uint8Array; mimeType: string; chars: number; /** Which voice actually spoke (set by the fallback chain). */ provider?: string }
  | { ok: false; error: SpeechFailure; /** Diagnostics only: HTTP status and the provider's short error text. */ detail?: string };

/** Replaceable speech provider (Gemini today; a Nigerian-language provider can slot in here). */
export interface SpeechProvider {
  readonly name: string;
  readonly model: string;
  /** Languages this provider is able to speak well. The deployment narrows this further via TTS_LANGUAGES. */
  readonly languages: readonly Lang[];
  synthesize(req: { text: string; lang: Lang; pace: SpeechPace }): Promise<SpeechResult>;
}

export const MAX_SPEECH_CHARS = 600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Numbers → words (English, also used for Pidgin) ──────────────────────
const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: [number, string][] = [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]];

function under1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const parts: string[] = [];
  if (h) parts.push(`${ONES[h]} hundred`);
  if (r) {
    const words = r < 20 ? ONES[r] : `${TENS[Math.floor(r / 10)]}${r % 10 ? `-${ONES[r % 10]}` : ""}`;
    parts.push(h ? `and ${words}` : words);
  }
  return parts.join(" ");
}

/** 125000 → "one hundred and twenty-five thousand" (Nigerian/British English, with "and"). */
export function numberToWords(input: number): string {
  if (!Number.isFinite(input)) return String(input);
  let n = Math.trunc(Math.abs(input));
  if (n === 0) return "zero";
  const parts: string[] = [];
  for (const [value, name] of SCALES) {
    if (n >= value) {
      parts.push(`${under1000(Math.floor(n / value))} ${name}`);
      n %= value;
    }
  }
  if (n) parts.push(parts.length && n < 100 ? `and ${under1000(n)}` : under1000(n));
  return `${input < 0 ? "minus " : ""}${parts.join(" ")}`;
}

function nairaWords(amount: string, lang: Lang): string {
  const [whole, frac] = amount.replace(/,/g, "").split(".");
  const n = Number(whole);
  const kobo = frac ? Number(frac.padEnd(2, "0").slice(0, 2)) : 0;
  if (lang === "yo") {
    // Yoruba numerals are not generated here; a Yoruba-capable provider reads the digits.
    return `${Number(whole).toLocaleString("en-NG")} naira${kobo ? ` ${kobo} kobo` : ""}`;
  }
  return `${numberToWords(n)} naira${kobo ? ` and ${numberToWords(kobo)} kobo` : ""}`;
}

/**
 * Deterministic text → what is actually said. No AI involved.
 *  "Done — sale S-000123 for ₦125,000 is saved."  → "Done. sale for one hundred and twenty-five thousand naira is saved."
 */
export function toSpeech(text: string, lang: Lang): string {
  let s = text;
  // Transaction references are for the screen, not the ear.
  s = s.replace(/\(\s*[SRE]-\d{6}\s*\)/g, "");
  s = s.replace(/\b(for|fun) (sale |oja )?[SRE]-\d{6}\b/gi, "");
  s = s.replace(/\b(sale |oja )?[SRE]-\d{6}\b/g, (_m, word) => (word ? word.trim() : ""));
  // Markdown, quotes and symbols.
  s = s.replace(/[*_`#>]+/g, "").replace(/[“”"]/g, "").replace(/\s*[—–]\s*/g, ". ").replace(/\s*·\s*/g, ", ").replace(/→/g, " to ");
  s = s.replace(/\(s\)/g, "s");
  // Money.
  s = s.replace(/-₦([\d,]+(?:\.\d{1,2})?)/g, (_m, a) => `minus ${nairaWords(a, lang)}`);
  s = s.replace(/₦\s?([\d,]+(?:\.\d{1,2})?)/g, (_m, a) => nairaWords(a, lang));
  if (lang !== "yo") {
    s = s.replace(/\b(\d+(?:\.\d+)?)\s?k\b/gi, (_m, a) => `${numberToWords(Number(a))} thousand`);
    s = s.replace(/\b\d{1,3}(?:,\d{3})+\b|\b\d+\b/g, (m) => numberToWords(Number(m.replace(/,/g, ""))));
  }
  // Tidy: no trailing colons (they introduce on-screen cards), collapse spacing.
  s = s.replace(/:\s*$/g, ".").replace(/\s+([.,;!?])/g, "$1").replace(/([.!?])\1+/g, "$1").replace(/\s{2,}/g, " ").trim();
  if (s.length > MAX_SPEECH_CHARS) {
    const cut = s.slice(0, MAX_SPEECH_CHARS);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    s = end > 80 ? cut.slice(0, end + 1) : cut;
  }
  return s;
}

/** "en,pcm" → ["en","pcm"]. Unknown codes are ignored. Default: English only. */
export function parseSpeechLanguages(value: string | undefined | null): Lang[] {
  const raw = (value ?? "en").split(",").map((x) => x.trim().toLowerCase());
  return raw.filter((x): x is Lang => x === "en" || x === "pcm" || x === "yo");
}

export type SpeakRequest = { action: "speak"; message_id: string; pace: SpeechPace };

export function parseSpeakRequest(body: Record<string, unknown>): SpeakRequest {
  if (typeof body.message_id !== "string" || !UUID.test(body.message_id)) throw new RequestError(400, "Invalid message_id.");
  const pace = body.pace === "slow" ? "slow" : "normal";
  return { action: "speak", message_id: body.message_id.toLowerCase(), pace };
}

export type SpeakOutcome =
  | { kind: "audio"; audio: Uint8Array; mimeType: string }
  | { kind: "unavailable"; status: number; code: "language_unsupported" | "nothing_to_say" | SpeechFailure; message: string };

const UNSUPPORTED_MESSAGE: Record<Lang, string> = {
  en: "Voice replies aren't available in this language yet.",
  pcm: "Voice reply never ready for Pidgin yet — read am for screen.",
  yo: "Ohun Muyiwa ko tii wa fun ede Yoruba — e ka a loju iboju.",
};

export async function handleSpeak(
  store: Pick<MuyiwaStore, "speakableMessage">,
  provider: SpeechProvider | null,
  req: SpeakRequest,
  opts: { languages: readonly Lang[]; log?: (m: Record<string, string | number | boolean | null>) => void },
): Promise<SpeakOutcome> {
  const started = Date.now();
  const msg = await store.speakableMessage(req.message_id);
  if (!msg || msg.role !== "assistant") throw new RequestError(404, "Message not found.");
  const lang: Lang = msg.structured_data?.language ?? "en";
  const metric = { evt: "muyiwa_tts", lang, pace: req.pace, provider: provider?.name ?? "none", model: provider?.model ?? null } as Record<string, string | number | boolean | null>;

  if (msg.structured_data?.speech === null) {
    opts.log?.({ ...metric, outcome: "silent" });
    return { kind: "unavailable", status: 422, code: "nothing_to_say", message: "This reply is not spoken." };
  }
  if (!provider) {
    opts.log?.({ ...metric, outcome: "not_configured" });
    return { kind: "unavailable", status: 503, code: "not_configured", message: "Voice replies are not set up." };
  }
  if (!opts.languages.includes(lang) || !provider.languages.includes(lang)) {
    opts.log?.({ ...metric, outcome: "language_unsupported" });
    return { kind: "unavailable", status: 422, code: "language_unsupported", message: UNSUPPORTED_MESSAGE[lang] };
  }
  const text = toSpeech(msg.structured_data?.speech ?? msg.content, lang);
  if (!text) return { kind: "unavailable", status: 422, code: "nothing_to_say", message: "Nothing to say." };

  const res = await provider.synthesize({ text, lang, pace: req.pace });
  metric.chars = text.length;
  metric.ms = Date.now() - started;
  if (!res.ok) {
    opts.log?.({ ...metric, outcome: res.error, detail: res.detail ?? null });
    const status = res.error === "rate_limited" ? 429 : 503;
    const message =
      res.error === "rate_limited" ? "Muyiwa's voice is busy. The reply is on screen."
      : res.error === "timeout" ? "Muyiwa's voice took too long. The reply is on screen."
      : "Muyiwa's voice isn't available right now. The reply is on screen.";
    return { kind: "unavailable", status, code: res.error, message };
  }
  metric.audio_bytes = res.audio.byteLength;
  metric.tts_provider = res.provider ?? provider?.name ?? null;
  opts.log?.({ ...metric, outcome: "ok" });
  return { kind: "audio", audio: res.audio, mimeType: res.mimeType };
}

/** Wraps headerless 16-bit little-endian mono PCM in a WAV container. */
export function pcmToWav(pcm: Uint8Array, sampleRate = 24000): Uint8Array {
  const out = new Uint8Array(44 + pcm.byteLength);
  const v = new DataView(out.buffer);
  const w = (o: number, str: string) => [...str].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + pcm.byteLength, true); w(8, "WAVE");
  w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, pcm.byteLength, true);
  out.set(pcm, 44);
  return out;
}
