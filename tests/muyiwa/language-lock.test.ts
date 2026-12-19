// Conversation language locking and proper-name handling, end to end on real
// PostgreSQL with a scripted model. The scripted model deliberately returns the
// WRONG utterance language when a name is foreign (as Gemini can), to prove the
// reply language does not depend on it.
// Igbo and Hausa replies have no templates yet, so the spec's "Igbo/Hausa seller"
// cases are covered with the reply languages that exist (en, pcm, yo); an explicit
// Igbo/Hausa request is answered honestly and changes nothing.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { ApiError } from "@google/genai";
import { handleMessage, handleVoice } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { contentWords, explicitLanguageRequest, resolveLanguage } from "../../supabase/functions/_shared/muyiwa/language-state.ts";
import { handleSpeak, type SpeechProvider, type SpeechResult } from "../../supabase/functions/_shared/muyiwa/speech.ts";
import { GeminiSpeechProvider } from "../../supabase/functions/_shared/muyiwa/gemini-tts.ts";
import { FallbackSpeechProvider, NaijaLlmSpeechProvider, speechProvidersFrom } from "../../supabase/functions/_shared/muyiwa/speech/naijallm-tts.ts";
import { routingConfigFromEnv } from "../../supabase/functions/_shared/muyiwa/speech/config.ts";
import { soundAlikeCustomers } from "../../supabase/functions/_shared/muyiwa/speech/name-intelligence.ts";
import type { Lang } from "../../supabase/functions/_shared/muyiwa/types.ts";
import { fullExtraction, type Expected } from "./fixtures.ts";
import { asUser, createTrader, dbAvailable, establishLanguage, freshDatabase, PgStore, ScriptedProvider } from "./harness.ts";

const skip = !dbAvailable && "PGHOST not set";
const m = (naira: number | null, text: string) => ({ naira, text });
const uuid = () => crypto.randomUUID();
let pool: pg.Pool;
let n = 0;

/** A fresh trader (own business, customers Juwon / Chinedu Okafor / Aisha Bello / Mama Tunde). */
async function trader(lang: Lang | null): Promise<PgStore> {
  const user = `cccccccc-7777-4000-8000-${String(++n).padStart(12, "0")}`;
  const biz = await createTrader(pool, user, `Shop ${n}`);
  await asUser(pool, user, (c) =>
    c.query("insert into public.customers (business_id, name) values ($1, 'Juwon'), ($1, 'Chinedu Okafor'), ($1, 'Aisha Bello'), ($1, 'Mama Tunde')", [biz]),
  );
  const store = new PgStore(pool, biz, user);
  if (lang) await establishLanguage(store, lang);
  return store;
}
const sale = (name: string, language: Expected["language"], total = 30000): Expected => ({
  intent: "record_sale", language, customer_name: name, payment: "none",
  items: [{ description: "rice", quantity: 3, unit: "bag", unit_price: null }], total_amount: m(total, `${total / 1000}k`),
});
async function say(store: PgStore, text: string, e: Expected | null, conv: string | null = null, autoSwitch = false) {
  const p = new ScriptedProvider();
  if (e) p.push(fullExtraction(e));
  const res = await handleMessage(store, p, { action: "message", conversation_id: conv, text }, { language: { autoSwitch } });
  const reply = res.messages[res.messages.length - 1];
  return { res, reply, data: reply.structured_data!, calls: p.calls.length, conv: res.conversation_id };
}
const cardCustomer = (d: { card?: unknown }) => (d.card as { preview?: { customer_name?: string } } | undefined)?.preview?.customer_name;

before(async () => {
  if (!dbAvailable) return;
  pool = await freshDatabase("mta_language_lock");
});
after(async () => pool?.end());
beforeEach(async () => {
  if (!dbAvailable) return;
  await pool.query("update public.assistant_messages set created_at = created_at - interval '10 minutes'");
});

describe("language state (pure)", () => {
  test("explicit requests in English, Pidgin and Yoruba", () => {
    for (const [t, want] of [
      ["Please speak Yoruba from now on", "yo"], ["abeg talk pidgin to me", "pcm"], ["reply in English", "en"], ["Yoruba only please", "yo"],
      ["ẹ sọ Yorùbá", "yo"], ["switch to Pidgin", "pcm"], ["speak Igbo", "ig"], ["talk Hausa to me", "ha"],
    ] as const) assert.equal(explicitLanguageRequest(t), want, t);
    for (const t of ["Juwon bought rice", "Mo ta iresi fun Juwon", "how much does Aisha owe", "Yoruba customer bought rice"]) assert.equal(explicitLanguageRequest(t), null, t);
  });
  test("names, numbers and amounts are never language evidence", () => {
    assert.deepEqual(contentWords("Juwon bought rice for 30k", ["Juwon", "rice"]), ["bought", "for"]);
    assert.deepEqual(contentWords("Juwon.", ["Juwon"]), []);
  });
  test("a short message never switches; an established language is kept", () => {
    assert.deepEqual(resolveLanguage({ established: "en", utterance: "yo", text: "Juwon", names: ["Juwon"], autoSwitch: true }).response, "en");
    assert.equal(resolveLanguage({ established: "pcm", utterance: "yo", text: "Mo ta apo iresi meta fun Juwon lana", names: ["Juwon"], autoSwitch: false }).response, "pcm");
    const auto = resolveLanguage({ established: "pcm", utterance: "yo", text: "Mo ta apo iresi meta fun Juwon lana", names: ["Juwon"], autoSwitch: true });
    assert.deepEqual([auto.response, auto.switched], ["yo", "auto"]);
  });
  test("no established language: only a clear first message sets it", () => {
    assert.equal(resolveLanguage({ established: null, utterance: "yo", text: "Juwon bought rice", names: ["Juwon", "rice"], autoSwitch: false }).response, "en");
    assert.equal(resolveLanguage({ established: null, utterance: "yo", text: "Mo ta iresi fun Juwon", names: ["Juwon"], autoSwitch: false }).response, "yo");
    assert.equal(resolveLanguage({ established: null, utterance: "mixed", text: "Juwon ra rice, she pay 10k", names: ["Juwon"], autoSwitch: false }).response, "en");
  });
  test("split names are matched: 'Ju won' → Juwon", () => {
    const cust = (name: string) => ({ customer_id: name, name, phone_number: null, outstanding_kobo: 0, open_sales_count: 0 });
    assert.deepEqual(soundAlikeCustomers("Ju won", [cust("Juwon"), cust("Mama Tunde")]).map((c) => c.customer.name), ["Juwon"]);
  });
});

describe("conversation language locking (end to end)", { skip }, () => {
  test("T1: English seller, Yoruba-named customer, model mislabels it 'yo' → English reply, 'Juwon' spelled as registered", async () => {
    const s = await trader("en");
    const { data } = await say(s, "Juwon bought three bags of rice for 30k on credit", sale("Juwon", "yo"));
    assert.equal(data.type, "proposal");
    assert.equal(data.language, "en");
    assert.equal(cardCustomer(data), "Juwon");
    assert.equal(data.language_state?.switched, null);
  });
  test("T2: Pidgin seller, Igbo-named customer → Pidgin reply, 'Chinedu Okafor' preserved", async () => {
    const s = await trader("pcm");
    const { data } = await say(s, "Chinedu Okafor buy rice 30k, e never pay", sale("Chinedu Okafor", "en"));
    assert.equal(data.language, "pcm");
    assert.equal(cardCustomer(data), "Chinedu Okafor");
  });
  test("T3: Yoruba seller mentions an Igbo customer → Yoruba reply", async () => {
    const s = await trader("yo");
    const { data } = await say(s, "Chinedu Okafor ra iresi apo meta ni 30k", sale("Chinedu Okafor", "en"));
    assert.equal(data.language, "yo");
  });
  test("T4: Pidgin seller mentions a Hausa-named customer → Pidgin reply", async () => {
    const s = await trader("pcm");
    const { data } = await say(s, "Aisha Bello buy rice 30k, she never pay", sale("Aisha Bello", "en"));
    assert.equal(data.language, "pcm");
  });
  test("T5: Pidgin seller says a full Yoruba sentence → understood, reply stays Pidgin (auto-switch off)", async () => {
    const s = await trader("pcm");
    const r = await say(s, "Mo ta apo iresi meta fun Juwon lana ni 30k", sale("Juwon", "yo"));
    assert.equal(r.data.type, "proposal");
    assert.equal(r.data.language, "pcm");
    assert.equal(r.data.language_state?.utterance, "yo");
    const on = await say(await trader("pcm"), "Mo ta apo iresi meta fun Juwon lana ni 30k", sale("Juwon", "yo"), null, true);
    assert.deepEqual([on.data.language, on.data.language_state?.switched], ["yo", "auto"]);
  });
  test("T6: 'Please speak Yoruba from now on' → acknowledged in Yoruba without a model call; later English stays Yoruba", async () => {
    const s = await trader("en");
    const a = await say(s, "Please speak Yoruba from now on", null);
    assert.equal(a.calls, 0);
    assert.deepEqual([a.data.language, a.data.language_state?.switched], ["yo", "explicit"]);
    const b = await say(s, "Juwon bought three bags of rice for 30k on credit", sale("Juwon", "en"), a.conv);
    assert.equal(b.data.language, "yo");
    // …and a new chat keeps the preference.
    const c = await say(s, "Mama Tunde bought rice for 30k on credit", sale("Mama Tunde", "en"));
    assert.notEqual(c.conv, a.conv);
    assert.equal(c.data.language, "yo");
  });
  test("T7: a seller with no history says only 'Juwon.' (mislabelled 'yo') → no switch, English", async () => {
    const s = await trader(null);
    const { data } = await say(s, "Juwon.", { intent: "continue", language: "yo", customer_name: "Juwon" });
    assert.equal(data.language, "en");
    assert.equal(data.language_state?.switched, null);
  });
  test("T8: Pidgin from an English seller is understood; reply stays English", async () => {
    const s = await trader("en");
    const { data } = await say(s, "Mama Tunde buy rice 30k, she never pay", sale("Mama Tunde", "pcm"));
    assert.deepEqual([data.type, data.language], ["proposal", "en"]);
  });
  test("T9: misheard name with no matching customer → asks, never invents a correction", async () => {
    const s = await trader("en");
    const { data } = await say(s, "Halima bought rice for 30k on credit", sale("Halima", "en"));
    assert.equal(data.type, "clarification");
    assert.equal(data.draft?.awaiting?.field, "new_customer");
    assert.equal(data.draft?.extraction.customer_name, "Halima");
  });
  test("T10: many customers of different backgrounds in one conversation → no language change", async () => {
    const s = await trader("pcm");
    let conv: string | null = null;
    for (const [name, lab] of [["Juwon", "yo"], ["Chinedu Okafor", "en"], ["Aisha Bello", "yo"], ["Mama Tunde", "yo"]] as const) {
      const r = await say(s, `${name} buy rice 30k, e never pay`, sale(name, lab), conv);
      conv = r.conv;
      assert.equal(r.data.language, "pcm", name);
    }
  });
  test("asking for Igbo or Hausa: honest reply in the current language, nothing changes", async () => {
    const s = await trader("pcm");
    const r = await say(s, "abeg talk Igbo to me", null);
    assert.equal(r.calls, 0);
    assert.equal(r.data.language, "pcm");
    assert.equal(r.data.language_state?.unsupported_request, "ig");
    assert.match(r.reply.content, /Igbo/);
  });
  test("voice: Yoruba routing for recognition, reply in the conversation language; TTS uses that language", async () => {
    const s = await trader("en");
    const p = new ScriptedProvider().push({
      transcript: "Juwon ra apo iresi meta ni 30k", audio_status: "clear", ...fullExtraction(sale("Juwon", "yo")),
      speech: { primary: "yoruba", secondary: null, code_switching: false, uncertain: [] },
    });
    const audio = new Uint8Array(4096);
    audio.set([0x1a, 0x45, 0xdf, 0xa3]);
    const res = await handleVoice(s, p, { action: "voice", conversation_id: null, client_turn_id: uuid(), duration_ms: 3000, mime_type: "audio/webm", audio }, {
      routing: { config: { ...routingConfigFromEnv(() => undefined), enabled: true }, stt: null },
    });
    const reply = res.messages[1];
    assert.equal(reply.structured_data?.language, "en");
    const spoken: { lang: Lang }[] = [];
    const tts: SpeechProvider = { name: "fake", model: "fake", languages: ["en", "pcm", "yo"], synthesize: async (r) => (spoken.push(r), { ok: true, audio: new Uint8Array(200), mimeType: "audio/wav", chars: 1 }) };
    await handleSpeak(s, tts, { action: "speak", message_id: reply.id, pace: "normal" }, { languages: ["en", "yo"] });
    assert.equal(spoken[0].lang, "en");
  });
});

describe("TTS providers", () => {
  const ok = (name: string, langs: Lang[]): SpeechProvider & { calls: number } => {
    const p = { name, model: name, languages: langs, calls: 0, synthesize: async (): Promise<SpeechResult> => (p.calls++, { ok: true, audio: new Uint8Array(200), mimeType: "audio/wav", chars: 1 }) };
    return p;
  };
  const bad = (name: string, langs: Lang[]): SpeechProvider & { calls: number } => {
    const p = { name, model: name, languages: langs, calls: 0, synthesize: async (): Promise<SpeechResult> => (p.calls++, { ok: false, error: "unavailable", detail: "status 403: denied" }) };
    return p;
  };
  test("default is Gemini only; NaijaLLM is added only when asked and a key exists", () => {
    const g = ok("gemini", ["en", "pcm"]);
    assert.equal(speechProvidersFrom(undefined, { gemini: () => g, naijallm: () => ok("naijallm", ["en", "yo"]) }), g);
    assert.equal(speechProvidersFrom("gemini,naijallm", { gemini: () => g, naijallm: () => null }), g);
    assert.ok(speechProvidersFrom("gemini,naijallm", { gemini: () => g, naijallm: () => ok("naijallm", ["en", "yo"]) }) instanceof FallbackSpeechProvider);
  });
  test("fallback: Gemini fails → NaijaLLM speaks; Yoruba goes straight to NaijaLLM; Pidgin never to NaijaLLM", async () => {
    const g = bad("gemini", ["en", "pcm"]);
    const nl = ok("naijallm", ["en", "yo"]);
    const chain = new FallbackSpeechProvider([g, nl]);
    assert.deepEqual(chain.languages, ["en", "pcm", "yo"]);
    assert.equal((await chain.synthesize({ text: "hi", lang: "en", pace: "normal" })).ok, true);
    assert.deepEqual([g.calls, nl.calls], [1, 1]);
    await chain.synthesize({ text: "e kaaro", lang: "yo", pace: "normal" });
    assert.deepEqual([g.calls, nl.calls], [1, 2]);
    const pcm = await chain.synthesize({ text: "how far", lang: "pcm", pace: "normal" });
    assert.equal(pcm.ok, false);
    assert.equal(nl.calls, 2);
    assert.match(!pcm.ok ? pcm.detail ?? "" : "", /gemini: unavailable \(status 403: denied\)/);
  });
  test("NaijaLLM TTS request: documented URL and fields only; Pidgin refused before any request", async () => {
    const seen: { url: string; body: string; auth: string }[] = [];
    const tts = new NaijaLlmSpeechProvider({
      key: "nlb_k",
      fetchFn: async (url, init) => {
        seen.push({ url, body: String(init.body), auth: (init.headers as Record<string, string>).Authorization });
        return new Response(new Uint8Array(500), { status: 200 });
      },
    });
    const r = await tts.synthesize({ text: "O dara", lang: "yo", pace: "slow" });
    assert.deepEqual(r.ok && r.mimeType, "audio/mpeg");
    assert.equal(seen[0].url, "https://asr.naijallm.com/v1/audio/speech");
    assert.deepEqual(JSON.parse(seen[0].body), { input: "O dara", language: "yo" });
    assert.equal(seen[0].auth, "Bearer nlb_k");
    assert.equal((await tts.synthesize({ text: "how far", lang: "pcm", pace: "normal" })).ok, false);
    assert.equal(seen.length, 1);
  });
  test("Gemini TTS: a rejected style field is retried once without it; other errors are not retried", async () => {
    const tts = new GeminiSpeechProvider("key");
    const requests: unknown[] = [];
    let mode: "metadata" | "forbidden" = "metadata";
    (tts as unknown as { ai: unknown }).ai = {
      models: {
        generateContent: async (req: { contents: { parts: Record<string, unknown>[] }[] }) => {
          requests.push(req);
          if (mode === "forbidden") throw new ApiError({ message: "permission denied", status: 403 });
          if (req.contents[0].parts[0].speechMetadata) throw new ApiError({ message: 'Invalid JSON payload received. Unknown name "speech_metadata"', status: 400 });
          return { candidates: [{ content: { parts: [{ inlineData: { data: btoa("RIFF....WAVE"), mimeType: "audio/wav" } }] } }] };
        },
      },
    };
    const r = await tts.synthesize({ text: "Saved", lang: "en", pace: "normal" });
    assert.equal(r.ok, true);
    assert.equal(requests.length, 2);
    mode = "forbidden";
    const f = await tts.synthesize({ text: "Saved", lang: "en", pace: "normal" });
    assert.equal(requests.length, 3);
    assert.match(!f.ok ? f.detail ?? "" : "", /^status 403: permission denied/);
  });
});
