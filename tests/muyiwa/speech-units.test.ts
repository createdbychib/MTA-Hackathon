// Speech routing: pure units (no database, no network).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  assertNaijaCode,
  LANGUAGE_REGISTRY,
  naijaCodeFor,
  parsePolicies,
  SPEECH_VARIETIES,
} from "../../supabase/functions/_shared/muyiwa/speech/language-registry.ts";
import { effectiveVariety, validateLanguageId } from "../../supabase/functions/_shared/muyiwa/speech/language-detector.ts";
import { assessName, soundAlikeCustomers, soundKey } from "../../supabase/functions/_shared/muyiwa/speech/name-intelligence.ts";
import { reconcileExtractions, wordErrorRate } from "../../supabase/functions/_shared/muyiwa/speech/transcription-quality.ts";
import { decideRoute, type RouteInputs } from "../../supabase/functions/_shared/muyiwa/speech/router.ts";
import { routingConfigFromEnv } from "../../supabase/functions/_shared/muyiwa/speech/config.ts";
import { NaijaLlmStt, NAIJA_ATTRIBUTION, SpecialistBudget, createSpecialistStt } from "../../supabase/functions/_shared/muyiwa/speech/naijallm-stt.ts";
import { VOICE_ROUTED_JSON_SCHEMA } from "../../supabase/functions/_shared/muyiwa/schema.ts";
import { buildUserPrompt } from "../../supabase/functions/_shared/muyiwa/prompt.ts";
import type { CustomerRow } from "../../supabase/functions/_shared/muyiwa/types.ts";
import { fullExtraction } from "./fixtures.ts";

const cust = (name: string, id = name): CustomerRow => ({ customer_id: id, name, phone_number: null, outstanding_kobo: 0, open_sales_count: 0 });
const CUSTOMERS = [cust("Juwon"), cust("Mama Tunde"), cust("Oga Emeka Ade"), cust("Chinedu Okafor"), cust("Mama Ngozi")];
const m = (naira: number | null, text: string) => ({ naira, text });

describe("language registry", () => {
  test("documented NaijaLLM codes only; Pidgin, mixed and unknown have none", () => {
    assert.deepEqual(
      SPEECH_VARIETIES.map((v) => [v, naijaCodeFor(v)]),
      [["standard_english", "en"], ["nigerian_english", "en"], ["nigerian_pidgin", null], ["yoruba", "yo"], ["igbo", "ig"], ["hausa", "ha"], ["mixed", null], ["unknown", null]],
    );
    assert.equal(LANGUAGE_REGISTRY.nigerian_english.route, "B");
    assert.equal(LANGUAGE_REGISTRY.nigerian_pidgin.route, "F");
  });
  test("arbitrary strings never become a language code", () => {
    for (const bad of ["pcm", "fr", "yo; drop table", "", null, 3, "EN"]) assert.throws(() => assertNaijaCode(bad));
    assert.equal(assertNaijaCode("ha"), "ha");
  });
  test("policy overrides: valid ones apply, unsupported varieties stay 'never'", () => {
    const p = parsePolicies("nigerian_english=on_evidence, yoruba=never, nigerian_pidgin=always, mixed=always, hausa=bogus, klingon=always");
    assert.equal(p.nigerian_english, "on_evidence");
    assert.equal(p.yoruba, "never");
    assert.equal(p.nigerian_pidgin, "never");
    assert.equal(p.mixed, "never");
    assert.equal(p.hausa, "always");
    assert.equal(p.standard_english, "on_evidence");
  });
  test("config: off by default; formats must look like MIME types", () => {
    const off = routingConfigFromEnv(() => undefined);
    assert.equal(off.enabled, false);
    assert.equal(off.codeSwitch, "gemini");
    const env: Record<string, string> = { SPEECH_ROUTING: "ON", NAIJA_ASR_FORMATS: "audio/webm, audio/ogg,evil value", NAIJA_ASR_MAX_SECONDS: "45", SPEECH_CODESWITCH: "primary" };
    const on = routingConfigFromEnv((k) => env[k]);
    assert.equal(on.enabled, true);
    assert.deepEqual(on.specialistMimeTypes, ["audio/webm", "audio/ogg"]);
    assert.equal(on.specialistMaxMs, 45_000);
    assert.equal(on.codeSwitch, "primary");
  });
});

describe("language identification (validated Gemini output)", () => {
  test("valid block passes; unknown enums and junk fall back safely", () => {
    const ok = validateLanguageId({ primary: "yoruba", secondary: "nigerian_english", code_switching: true, uncertain: [{ kind: "name", heard: "June" }, { kind: "bad", heard: "x" }, { kind: "amount", heard: "" }] });
    assert.deepEqual(ok, { primary: "yoruba", secondary: "nigerian_english", code_switching: true, uncertain: [{ kind: "name", heard: "June" }] });
    assert.equal(validateLanguageId({ primary: "french" }).primary, "unknown");
    assert.equal(validateLanguageId(undefined).primary, "unknown");
    assert.equal(validateLanguageId("yoruba").primary, "unknown");
    assert.equal(validateLanguageId({ primary: "igbo", secondary: "igbo" }).secondary, null);
  });
  test("code-switching is treated as mixed unless routing by primary is allowed", () => {
    const id = validateLanguageId({ primary: "yoruba", secondary: "nigerian_english", code_switching: true, uncertain: [] });
    assert.equal(effectiveVariety(id, "gemini"), "mixed");
    assert.equal(effectiveVariety(id, "primary"), "yoruba");
    assert.equal(effectiveVariety({ ...id, code_switching: false }, "gemini"), "yoruba");
  });
  test("routed voice schema requires the speech block", () => {
    assert.ok((VOICE_ROUTED_JSON_SCHEMA.required as readonly string[]).includes("speech"));
    assert.ok((VOICE_ROUTED_JSON_SCHEMA.required as readonly string[]).includes("transcript"));
  });
  test("pass-2 prompt marks a specialist transcript as data and asks not to correct names", () => {
    const p = buildUserPrompt({ message: "Juwon buy rice", history: [], draft: null, today: "2026-12-17", transcriptSource: "specialist" });
    assert.match(p, /speech-to-text transcript/);
    assert.match(p, /<<<\nJuwon buy rice\n>>>/);
  });
});

describe("name intelligence", () => {
  test("sound keys collapse common mishearings of Nigerian names", () => {
    assert.equal(soundKey("Juwon"), soundKey("June"));
    assert.equal(soundKey("Tunde"), soundKey("Tundy"));
    assert.equal(soundKey("Gbenga"), soundKey("Benga"));
    assert.equal(soundKey("Chinedu"), soundKey("Chinedoo"));
    assert.notEqual(soundKey("Tunde"), soundKey("Ngozi"));
  });
  test("'June' is flagged as a likely mishearing of registered 'Juwon'", () => {
    const ev = assessName("June", CUSTOMERS);
    assert.equal(ev.status, "suspect");
    assert.equal(ev.status === "suspect" && ev.candidates[0].name, "Juwon");
  });
  test("titles are ignored: 'Mama Tundy' sounds like 'Mama Tunde'", () => {
    assert.deepEqual(soundAlikeCustomers("Mama Tundy", CUSTOMERS).map((c) => c.customer.name), ["Mama Tunde"]);
  });
  test("registered, new and missing names", () => {
    assert.equal(assessName("Mama Tunde", CUSTOMERS).status, "registered");
    assert.equal(assessName("Halima", CUSTOMERS).status, "new");
    assert.equal(assessName(null, CUSTOMERS).status, "none");
    assert.equal(assessName("Mama", CUSTOMERS).status, "none"); // a bare title identifies nobody
  });
});

describe("transcript comparison and reconciliation", () => {
  test("word error rate", () => {
    assert.equal(wordErrorRate("Juwon bought three bags of rice", "Juwon bought three bags of rice"), 0);
    assert.equal(Math.round(wordErrorRate("Juwon bought three bags of rice", "June bought three bags of rice") * 100), 17);
    assert.equal(wordErrorRate("", ""), 0);
  });
  const sale = (over: Omit<Parameters<typeof fullExtraction>[0], "intent">) => fullExtraction({ intent: "record_sale", payment: "none", ...over });
  test("two different amounts clear the field (the planner then asks)", () => {
    const r = reconcileExtractions(sale({ total_amount: m(30000, "30k") }), sale({ total_amount: m(13000, "13k") }), CUSTOMERS);
    assert.equal(r.extraction.total_amount, null);
    assert.deepEqual(r.conflicts, ["amount:total"]);
  });
  test("same amount, or only one hearing has it: kept", () => {
    assert.equal(reconcileExtractions(sale({ total_amount: m(30000, "30k") }), sale({ total_amount: m(30000, "thirty thousand") }), CUSTOMERS).extraction.total_amount?.naira, 30000);
    assert.equal(reconcileExtractions(sale({}), sale({ amount_paid: m(5000, "5k") }), CUSTOMERS).extraction.amount_paid?.naira, 5000);
  });
  test("different quantities: specialist kept, card note added", () => {
    const item = (q: number) => [{ description: "rice", quantity: q, unit: "bag", unit_price: null }];
    const r = reconcileExtractions(sale({ items: item(3) }), sale({ items: item(2) }), CUSTOMERS);
    assert.equal(r.extraction.items[0].quantity, 3);
    assert.match(r.notes[0], /heard as 3 and 2/);
  });
  test("name heard two ways: the registered one wins, with a note", () => {
    const r = reconcileExtractions(sale({ customer_name: "Juwon" }), sale({ customer_name: "June" }), CUSTOMERS);
    assert.equal(r.extraction.customer_name, "Juwon");
    assert.match(r.notes[0], /I also heard “June”/);
    const r2 = reconcileExtractions(sale({ customer_name: "June" }), sale({ customer_name: "Juwon" }), CUSTOMERS);
    assert.equal(r2.extraction.customer_name, "Juwon");
  });
  test("neither hearing registered: specialist's kept, no invented note", () => {
    const r = reconcileExtractions(sale({ customer_name: "Halima" }), sale({ customer_name: "Alima" }), CUSTOMERS);
    assert.equal(r.extraction.customer_name, "Halima");
    assert.deepEqual(r.notes, []);
  });
});

describe("routing decision", () => {
  const cfg = { ...routingConfigFromEnv(() => undefined), enabled: true, specialistMimeTypes: ["audio/webm"] };
  const base: RouteInputs = { variety: "standard_english", name: { status: "none" }, nameFlagged: false, durationMs: 4000, mimeType: "audio/webm", specialistAvailable: true };
  const route = (o: Partial<RouteInputs>) => decideRoute({ ...base, ...o }, cfg);
  test("A: standard English stays on Gemini without evidence", () => {
    assert.deepEqual([route({}).provider, route({}).route, route({}).reasons[0]], ["gemini", "A", "no_evidence"]);
  });
  test("A: a suspect name sends standard English to the specialist with 'en'", () => {
    const d = route({ name: { status: "suspect", candidates: [] } });
    assert.deepEqual([d.provider, d.code, d.reasons[0]], ["naijallm", "en", "name_suspect"]);
    assert.equal(route({ name: { status: "new" }, nameFlagged: true }).provider, "naijallm");
    assert.equal(route({ name: { status: "new" } }).provider, "gemini");
  });
  test("B–E: Nigerian English, Yoruba, Igbo, Hausa go to the specialist with their codes", () => {
    for (const [v, code, r] of [["nigerian_english", "en", "B"], ["yoruba", "yo", "C"], ["igbo", "ig", "D"], ["hausa", "ha", "E"]] as const) {
      const d = route({ variety: v });
      assert.deepEqual([d.provider, d.code, d.route], ["naijallm", code, r]);
    }
  });
  test("F, G, U: Pidgin, mixed and unknown never go to the specialist, even with a suspect name", () => {
    for (const v of ["nigerian_pidgin", "mixed", "unknown"] as const) {
      const d = route({ variety: v, name: { status: "suspect", candidates: [] } });
      assert.equal(d.provider, "gemini");
      assert.equal(d.code, null);
      assert.equal(d.reasons[0], "name_suspect_no_specialist");
    }
  });
  test("specialist unavailable, too long or wrong format → Gemini", () => {
    assert.equal(route({ variety: "yoruba", specialistAvailable: false }).reasons[0], "specialist_not_configured");
    assert.equal(route({ variety: "yoruba", durationMs: 301_000 }).reasons[0], "too_long_for_specialist");
    assert.equal(route({ variety: "yoruba", mimeType: "audio/m4a" }).reasons[0], "format_not_accepted");
  });
});

describe("NaijaLLM adapter (documented contract, fake fetch)", () => {
  const audio = (mimeType = "audio/webm", durationMs = 3000) => ({ bytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]), mimeType, durationMs });
  type Seen = { url: string; init: RequestInit };
  const fake = (status: number, body: unknown, seen: Seen[] = [], delayMs = 0) =>
    (url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        seen.push({ url, init });
        const t = setTimeout(() => resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-request-id": "req_1" } })), delayMs);
        init.signal?.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("aborted", "AbortError")); });
      });

  test("request: documented URL, Bearer key, multipart with only file + language", async () => {
    const seen: Seen[] = [];
    const stt = new NaijaLlmStt({ key: "nlb_test", fetchFn: fake(200, { text: "Juwon ra iresi", language: "yo", duration: 3, model: "ncair-asr", attribution: "x" }, seen) });
    const r = await stt.transcribe(audio(), "yo");
    assert.deepEqual(r.ok && r.text, "Juwon ra iresi");
    assert.equal(seen[0].url, "https://asr.naijallm.com/v1/audio/transcriptions");
    assert.equal((seen[0].init.headers as Record<string, string>).Authorization, "Bearer nlb_test");
    const form = seen[0].init.body as FormData;
    const keys: string[] = [];
    form.forEach((_v, k) => keys.push(k));
    assert.deepEqual(keys.sort(), ["file", "language"]);
    assert.equal(form.get("language"), "yo");
    assert.equal((form.get("file") as File).name, "recording.webm");
  });
  test("Safari m4a and ogg get documented extensions; AAC is not sent", async () => {
    const seen: Seen[] = [];
    const stt = new NaijaLlmStt({ key: "k", fetchFn: fake(200, { text: "ok" }, seen) });
    await stt.transcribe(audio("audio/m4a"), "en");
    await stt.transcribe(audio("audio/ogg"), "en");
    assert.deepEqual(seen.map((s) => ((s.init.body as FormData).get("file") as File).name), ["recording.m4a", "recording.ogg"]);
    assert.deepEqual(await stt.transcribe(audio("audio/aac"), "en"), { ok: false, error: "unsupported_audio" });
    assert.equal(seen.length, 2);
  });
  test("an undocumented language code is refused before any request", async () => {
    const seen: Seen[] = [];
    const stt = new NaijaLlmStt({ key: "k", fetchFn: fake(200, { text: "x" }, seen) });
    await assert.rejects(() => stt.transcribe(audio(), "pcm" as never));
    assert.equal(seen.length, 0);
  });
  test("documented errors map to router outcomes; the key is never logged", async () => {
    const cases: [number, string, string][] = [
      [429, "rate_limit_exceeded", "rate_limited"], [429, "daily_limit_exceeded", "rate_limited"], [415, "unsupported_audio", "unsupported_audio"],
      [413, "audio_too_long", "unsupported_audio"], [401, "invalid_api_key", "not_configured"], [503, "service_unavailable", "unavailable"], [500, "internal_error", "unavailable"],
    ];
    for (const [status, code, want] of cases) {
      const logs: Record<string, unknown>[] = [];
      const stt = new NaijaLlmStt({ key: "nlb_secret", fetchFn: fake(status, { error: { type: "x", message: "m", code, param: null, request_id: "r" } }), log: (m) => logs.push(m) });
      const r = await stt.transcribe(audio(), "ha");
      assert.equal(!r.ok && r.error, want, code);
      assert.equal(logs[0].code, code);
      assert.ok(!JSON.stringify(logs).includes("nlb_secret"));
    }
    const ns = await new NaijaLlmStt({ key: "k", fetchFn: fake(422, { error: { code: "no_speech" } }) }).transcribe(audio(), "en");
    assert.deepEqual(ns.ok && ns.text, ""); // router treats it as "specialist_empty"
  });
  test("malformed body → malformed; timeout → timeout (no 300 s wait, no retry)", async () => {
    assert.deepEqual(await new NaijaLlmStt({ key: "k", fetchFn: fake(200, { transcript: "wrong field" }) }).transcribe(audio(), "en"), { ok: false, error: "malformed" });
    const seen: Seen[] = [];
    const t0 = Date.now();
    const r = await new NaijaLlmStt({ key: "k", timeoutMs: 50, fetchFn: fake(200, { text: "late" }, seen, 1000) }).transcribe(audio(), "en");
    assert.deepEqual(r, { ok: false, error: "timeout" });
    assert.ok(Date.now() - t0 < 500);
    assert.equal(seen.length, 1);
  });
  test("local per-minute budget stays under the documented 10/min", async () => {
    const stt = new NaijaLlmStt({ key: "k", perMinute: 2, fetchFn: fake(200, { text: "ok" }) });
    const r = [await stt.transcribe(audio(), "en"), await stt.transcribe(audio(), "en"), await stt.transcribe(audio(), "en")];
    assert.deepEqual(r.map((x) => x.ok), [true, true, false]);
    const b = new SpecialistBudget(2);
    assert.deepEqual([b.take(0), b.take(1), b.take(2), b.take(60_001)], [true, true, false, true]);
  });
  test("factory: null without a key; caps timeout and per-minute settings", () => {
    assert.equal(createSpecialistStt(() => undefined), null);
    assert.ok(createSpecialistStt((k) => (k === "NAIJA_ASR_KEY" ? "nlb_x" : undefined)) instanceof NaijaLlmStt);
    assert.match(NAIJA_ATTRIBUTION, /^Powered by NCAIR \/ N-ATLaS ASR models: Awarri Technologies/);
  });
  test("config defaults follow the docs: WebM/OGG/M4A, 5 minutes", () => {
    const c = routingConfigFromEnv(() => undefined);
    assert.deepEqual(c.specialistMimeTypes, ["audio/webm", "audio/ogg", "audio/m4a"]);
    assert.equal(c.specialistMaxMs, 300_000);
  });
});
