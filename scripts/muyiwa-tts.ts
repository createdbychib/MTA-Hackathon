// Listening test for Muyiwa's voice (real Gemini TTS; needs your key).
//   GEMINI_API_KEY=... npm run tts:muyiwa
//   optional: GEMINI_TTS_MODEL, GEMINI_TTS_VOICE, TTS_DELAY_MS (default 4000)
// Writes samples/tts/<id>.wav (git-ignored) and prints time-to-audio per clip.
// Yoruba and Pidgin are synthesized here ONLY so native speakers can judge them;
// the app refuses to speak a language unless TTS_LANGUAGES enables it.
import { mkdirSync, writeFileSync } from "node:fs";
import { DEFAULT_TTS_MODEL, DEFAULT_TTS_VOICE, GeminiSpeechProvider } from "../supabase/functions/_shared/muyiwa/gemini-tts.ts";
import { toSpeech } from "../supabase/functions/_shared/muyiwa/speech.ts";
import type { Lang } from "../supabase/functions/_shared/muyiwa/types.ts";

const CLIPS: { id: string; lang: Lang; text: string; pace?: "slow" }[] = [
  { id: "en-greeting", lang: "en", text: "Hello! I'm Muyiwa, your shop manager. Tell me about a sale, an expense or a payment you received — or ask me who owes you." },
  { id: "en-summary", lang: "en", text: "Today you sold ₦250,000 from 6 sales and received ₦175,000 in cash. ₦75,000 went out on credit. You spent ₦75,000 on expenses." },
  { id: "en-proposal", lang: "en", text: "This sale to Mama Tunde totals ₦150,000; ₦100,000 paid now and ₦50,000 on credit. Should I save it? Say “yes, save it”, or say cancel." },
  { id: "en-saved", lang: "en", text: "Done — sale S-000123 for ₦150,000 is saved. Mama Tunde now owes ₦50,000 on it." },
  { id: "en-kobo", lang: "en", text: "Mama Tunde owes ₦12,345.50 across 2 sales." },
  { id: "en-slow", lang: "en", text: "This sale to Mama Tunde totals ₦150,000; ₦100,000 paid now and ₦50,000 on credit. Should I save it?", pace: "slow" },
  { id: "en-long", lang: "en", text: "Your latest sales are on the screen. The most recent is ₦48,500 for Oga Emeka. Customers owe you ₦1,250,000 in total. Mama Tunde owes the most, ₦320,000 across 4 sales. I can open your customers page if you want to follow up." },
  { id: "pcm-greeting", lang: "pcm", text: "How far! Na me be Muyiwa, your shop manager. Tell me wetin you sell, wetin you spend, or who pay you — or ask me who dey owe you." },
  { id: "pcm-proposal", lang: "pcm", text: "This sale to Mama Tunde na ₦150,000; dem pay ₦100,000 now, ₦50,000 remain for credit. Make I save am? Talk “yes, save am”, or talk cancel." },
  { id: "yo-greeting", lang: "yo", text: "E nle o! Emi ni Muyiwa, alakoso soobu yin. E so fun mi nipa oja ti e ta, owo ti e na, tabi owo ti won san." },
  { id: "yo-proposal", lang: "yo", text: "Oja yii fun Mama Tunde je ₦150,000; won san ₦100,000 bayii, ₦50,000 si je gbese. Se ki n fi pamo?" },
  { id: "mixed", lang: "pcm", text: "Mama Tunde don pay ₦20,000. E ku ise o — the balance na ₦30,000." },
];

if (!process.env.GEMINI_API_KEY) {
  console.error("Set GEMINI_API_KEY to run the listening test.");
  process.exit(2);
}
const model = process.env.GEMINI_TTS_MODEL || DEFAULT_TTS_MODEL;
const voice = process.env.GEMINI_TTS_VOICE || DEFAULT_TTS_VOICE;
const delay = Number(process.env.TTS_DELAY_MS ?? 4000);
const tts = new GeminiSpeechProvider(process.env.GEMINI_API_KEY, { model, voice, timeoutMs: 30_000 });
mkdirSync("samples/tts", { recursive: true });
console.log(`model=${model} voice=${voice}\n`);

let ok = 0;
let totalChars = 0;
for (const c of CLIPS) {
  const spoken = toSpeech(c.text, c.lang);
  const t0 = Date.now();
  const res = await tts.synthesize({ text: spoken, lang: c.lang, pace: c.pace ?? "normal" });
  const ms = Date.now() - t0;
  if (res.ok) {
    ok++;
    totalChars += spoken.length;
    const ext = res.mimeType.includes("wav") ? "wav" : res.mimeType.split("/")[1] ?? "bin";
    writeFileSync(`samples/tts/${c.id}.${ext}`, res.audio);
    console.log(`OK   ${c.id.padEnd(14)} ${String(ms).padStart(5)} ms  ${String(res.audio.byteLength).padStart(7)} B  ${res.mimeType}`);
  } else {
    console.log(`FAIL ${c.id.padEnd(14)} ${String(ms).padStart(5)} ms  ${res.error}${res.detail ? ` — ${res.detail}` : ""}`);
  }
  console.log(`     said: ${spoken}`);
  await new Promise((r) => setTimeout(r, delay));
}
console.log(`\n${ok}/${CLIPS.length} clips, ${totalChars} characters synthesized. Listen to samples/tts/ — and have native speakers judge pcm-* and yo-*.`);
