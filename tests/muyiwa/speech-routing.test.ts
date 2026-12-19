// Adaptive speech routing end to end on real PostgreSQL, with a scripted Gemini
// and a scripted specialist STT. Checks: which provider runs for each language,
// how many calls each turn makes, fallbacks, reconciliation rules, progress
// codes, idempotent replay, and that routing OFF is the old single-call path.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import type { VoiceRequest } from "../../supabase/functions/_shared/muyiwa/audio.ts";
import { handleVoice } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { routingConfigFromEnv } from "../../supabase/functions/_shared/muyiwa/speech/config.ts";
import type { NaijaCode } from "../../supabase/functions/_shared/muyiwa/speech/language-registry.ts";
import type { RecordedAudio, RoutingConfig, SttProvider, SttResult } from "../../supabase/functions/_shared/muyiwa/speech/types.ts";
import { fullExtraction, type Expected } from "./fixtures.ts";
import { asUser, createTrader, dbAvailable, freshDatabase, PgStore, ScriptedProvider } from "./harness.ts";

const A = "aaaaaaaa-5555-4000-8000-00000000000a";
const skip = !dbAvailable && "PGHOST not set";
let pool: pg.Pool;
let store: PgStore;
const uuid = () => crypto.randomUUID();
const m = (naira: number | null, text: string) => ({ naira, text });

class FakeStt implements SttProvider {
  readonly name = "fake";
  calls: { code: NaijaCode; bytes: number; mime: string }[] = [];
  private queue: SttResult[] = [];
  push(...r: (SttResult | string)[]) {
    for (const x of r) this.queue.push(typeof x === "string" ? { ok: true, text: x, ms: 5 } : x);
    return this;
  }
  async transcribe(audio: RecordedAudio, code: NaijaCode): Promise<SttResult> {
    this.calls.push({ code, bytes: audio.bytes.byteLength, mime: audio.mimeType });
    const n = this.queue.shift();
    if (!n) throw new Error("FakeStt: nothing queued");
    return n;
  }
}

const CONFIG: RoutingConfig = { ...routingConfigFromEnv(() => undefined), enabled: true, specialistMimeTypes: ["audio/webm"] };
const speech = (primary: string, extra: Record<string, unknown> = {}) => ({ primary, secondary: null, code_switching: false, uncertain: [], ...extra });
const heard = (transcript: string, e: Expected, sp: unknown) => ({ transcript, audio_status: "clear", ...fullExtraction(e), speech: sp });
const sale = (name: string | null, total: number, q = 3): Expected => ({
  intent: "record_sale", customer_name: name, payment: "none",
  items: [{ description: "rice", quantity: q, unit: "bag", unit_price: null }], total_amount: m(total, `${total / 1000}k`),
});

function webm(): Uint8Array {
  const b = new Uint8Array(4096);
  b.set([0x1a, 0x45, 0xdf, 0xa3]);
  return b;
}
const voiceReq = (turn: string = uuid()): VoiceRequest => ({ action: "voice", conversation_id: null, client_turn_id: turn, duration_ms: 3200, mime_type: "audio/webm", audio: webm() });

async function turn(p: ScriptedProvider, stt: FakeStt | null, opts: { config?: RoutingConfig; turnId?: string } = {}) {
  const logs: Record<string, unknown>[] = [];
  const req = voiceReq(opts.turnId);
  const res = await handleVoice(store, p, req, { log: (x) => logs.push(x), routing: { config: opts.config ?? CONFIG, stt } });
  const reply = res.messages[res.messages.length - 1];
  return { res, reply, user: res.messages[0], metric: logs[logs.length - 1] ?? {}, turnId: req.client_turn_id };
}

before(async () => {
  if (!dbAvailable) return;
  pool = await freshDatabase("mta_speech_routing");
  const biz = await createTrader(pool, A, "Ade Provisions");
  await asUser(pool, A, (c) => c.query("insert into public.customers (business_id, name) values ($1, 'Juwon'), ($1, 'Mama Tunde')", [biz]));
  store = new PgStore(pool, biz, A);
});
after(async () => pool?.end());
beforeEach(async () => {
  if (!dbAvailable) return;
  await pool.query("update public.assistant_messages set created_at = created_at - interval '10 minutes'");
  await pool.query("update public.assistant_turns set updated_at = updated_at - interval '10 minutes'");
});

describe("speech routing", { skip }, () => {
  test("routing OFF: one Gemini call, no language-ID request, no specialist (unchanged path)", async () => {
    const p = new ScriptedProvider().push({ transcript: "Mama Tunde bought rice for 30k on credit", audio_status: "clear", ...fullExtraction(sale("Mama Tunde", 30000)) });
    const stt = new FakeStt();
    const { reply, metric } = await turn(p, stt, { config: { ...CONFIG, enabled: false } });
    assert.equal(p.calls.length, 1);
    assert.equal(p.calls[0].identifyLanguage, undefined);
    assert.equal(stt.calls.length, 0);
    assert.equal(reply.structured_data?.type, "proposal");
    assert.equal(metric.route, undefined);
  });

  test("Route A: standard English with a registered name → Gemini only, first interpretation reused", async () => {
    const p = new ScriptedProvider().push(heard("Mama Tunde bought three bags of rice for 30k on credit", sale("Mama Tunde", 30000), speech("standard_english")));
    const stt = new FakeStt();
    const { reply, metric } = await turn(p, stt);
    assert.equal(p.calls.length, 1);
    assert.equal(p.calls[0].identifyLanguage, true);
    assert.equal(stt.calls.length, 0);
    assert.equal(reply.structured_data?.type, "proposal");
    assert.equal(reply.structured_data?.transcribed_by, undefined);
    assert.deepEqual([metric.route, metric.stt_provider, metric.inferences, metric.name_evidence], ["A", "gemini", 1, "registered"]);
  });

  test("Route A + suspect name: 'June' re-transcribed by the specialist → Juwon, 2 Gemini calls", async () => {
    const p = new ScriptedProvider()
      .push(heard("June bought three bags of rice for 30k on credit", sale("June", 30000), speech("standard_english", { uncertain: [{ kind: "name", heard: "June" }] })))
      .push(fullExtraction(sale("Juwon", 30000)));
    const stt = new FakeStt().push("Juwon bought three bags of rice for 30k on credit");
    const { reply, user, metric } = await turn(p, stt);
    assert.deepEqual(stt.calls, [{ code: "en", bytes: 4096, mime: "audio/webm" }]); // the SAME recording, not re-recorded
    assert.equal(p.calls.length, 2);
    assert.equal(p.calls[1].audio, undefined); // pass 2 is text-only
    assert.equal(p.calls[1].message, "Juwon bought three bags of rice for 30k on credit");
    assert.equal(p.calls[1].transcriptSource, "specialist");
    assert.equal(user.content, "Juwon bought three bags of rice for 30k on credit");
    assert.equal(reply.structured_data?.type, "proposal");
    const card = reply.structured_data?.card;
    assert.equal(card?.type === "proposal" && card.preview.customer_name, "Juwon");
    assert.ok(card?.type === "proposal" && card.notes.some((n) => /I also heard “June”/.test(n)));
    assert.deepEqual([metric.route, metric.stt_provider, metric.inferences, metric.specialist_calls, metric.route_reason], ["A", "naijallm", 2, 1, "name_suspect"]);
    assert.equal(typeof metric.transcript_disagreement, "number");
    assert.equal(reply.structured_data?.transcribed_by, "naijallm"); // the app shows NaijaLLM's attribution
  });

  for (const [variety, code, route] of [["nigerian_english", "en", "B"], ["yoruba", "yo", "C"], ["igbo", "ig", "D"], ["hausa", "ha", "E"]] as const) {
    test(`Route ${route}: ${variety} → specialist with '${code}'`, async () => {
      const p = new ScriptedProvider().push(heard("x", sale("Mama Tunde", 30000), speech(variety))).push(fullExtraction(sale("Mama Tunde", 30000)));
      const stt = new FakeStt().push("specialist transcript");
      const { metric, reply } = await turn(p, stt);
      assert.deepEqual(stt.calls.map((c) => c.code), [code]);
      assert.equal(p.calls.length, 2);
      assert.deepEqual([metric.route, metric.inferences], [route, 2]);
      assert.equal(reply.structured_data?.type, "proposal");
    });
  }

  for (const [label, sp] of [
    ["Route F: Pidgin", speech("nigerian_pidgin")],
    ["Route G: mixed", speech("mixed")],
    ["code-switched Yoruba (default policy)", speech("yoruba", { secondary: "nigerian_english", code_switching: true })],
    ["unknown language", speech("unknown")],
    ["malformed language block", { primary: "french", whatever: 1 }],
    ["missing language block", undefined],
  ] as const) {
    test(`${label} → Gemini only, never a forced language code`, async () => {
      const p = new ScriptedProvider().push(heard("Mama Tunde buy rice 30k", sale("June", 30000), sp));
      const stt = new FakeStt();
      const { metric } = await turn(p, stt);
      assert.equal(stt.calls.length, 0);
      assert.equal(p.calls.length, 1);
      assert.equal(metric.stt_provider, "gemini");
    });
  }

  test("specialist failure → pass 1 kept, turn still succeeds, no retry", async () => {
    const p = new ScriptedProvider().push(heard("Mama Tunde bought rice 30k credit", sale("Mama Tunde", 30000), speech("yoruba")));
    const stt = new FakeStt().push({ ok: false, error: "rate_limited" });
    const { reply, metric } = await turn(p, stt);
    assert.equal(stt.calls.length, 1);
    assert.equal(p.calls.length, 1);
    assert.equal(reply.structured_data?.type, "proposal");
    assert.deepEqual([metric.fallback, metric.inferences, metric.specialist_calls], ["specialist_rate_limited", 1, 1]);
  });

  test("empty specialist transcript → pass 1 kept", async () => {
    const p = new ScriptedProvider().push(heard("Mama Tunde bought rice 30k credit", sale("Mama Tunde", 30000), speech("hausa")));
    const { metric, reply } = await turn(p, new FakeStt().push("   "));
    assert.equal(metric.fallback, "specialist_empty");
    assert.equal(reply.structured_data?.type, "proposal");
  });

  test("pass 2 malformed or failed → pass 1 kept (2 Gemini calls counted)", async () => {
    for (const second of [{ intent: "nonsense" }, { ok: false as const, error: "timeout" as const }]) {
      const p = new ScriptedProvider().push(heard("Mama Tunde bought rice 30k credit", sale("Mama Tunde", 30000), speech("yoruba"))).push(second);
      const { metric, reply, user } = await turn(p, new FakeStt().push("Mama Tunde ra iresi"));
      assert.equal(p.calls.length, 2);
      assert.equal(metric.inferences, 2);
      assert.match(String(metric.fallback), /^reinterpret_/);
      assert.equal(user.content, "Mama Tunde bought rice 30k credit"); // consistent: pass-1 transcript with pass-1 interpretation
      assert.equal(reply.structured_data?.type, "proposal");
    }
  });

  test("two different amounts → nothing is prepared; Muyiwa asks for the total", async () => {
    const p = new ScriptedProvider().push(heard("x", sale("Mama Tunde", 30000), speech("nigerian_english"))).push(fullExtraction(sale("Mama Tunde", 13000)));
    const pending = async () => Number((await pool.query("select count(*) from public.assistant_pending_operations")).rows[0].count);
    const before = await pending();
    const { reply, metric } = await turn(p, new FakeStt().push("Mama Tunde bought rice for 13k"));
    assert.equal(reply.structured_data?.type, "clarification");
    assert.equal(reply.structured_data?.draft?.awaiting?.field, "total");
    assert.equal(metric.conflicts, "amount:total");
    assert.equal(reply.structured_data?.operation_id, undefined);
    assert.equal(await pending(), before); // nothing prepared
  });

  test("two different quantities → proposal carries a 'please check' note", async () => {
    const p = new ScriptedProvider().push(heard("x", sale("Mama Tunde", 30000, 2), speech("nigerian_english"))).push(fullExtraction(sale("Mama Tunde", 30000, 3)));
    const { reply } = await turn(p, new FakeStt().push("Mama Tunde bought three bags of rice"));
    const card = reply.structured_data?.card;
    assert.equal(reply.structured_data?.type, "proposal");
    assert.ok(card?.type === "proposal" && card.notes.some((n) => /heard as 3 and 2/.test(n)));
  });

  test("no specialist configured → Gemini, reason recorded", async () => {
    const p = new ScriptedProvider().push(heard("x", sale("Mama Tunde", 30000), speech("yoruba")));
    const { metric } = await turn(p, null);
    assert.deepEqual([metric.stt_provider, metric.route_reason, metric.inferences], ["gemini", "specialist_not_configured", 1]);
  });

  test("progress: truthful routing codes in order, no transcript text", async () => {
    const p = new ScriptedProvider()
      .push(heard("June bought rice 30k credit", sale("June", 30000), speech("standard_english")))
      .push(fullExtraction(sale("Juwon", 30000)));
    const before = store.progressLog.length;
    const { turnId } = await turn(p, new FakeStt().push("Juwon bought rice 30k credit"));
    const ev = store.progressLog.slice(before).filter((e) => e.turn === turnId).map((e) => `${e.stage}:${e.detail ?? ""}`);
    assert.deepEqual(ev.slice(0, 6), [
      "interpreting:language", "resolving_entities:names", "interpreting:select_provider", "interpreting:specialist", "interpreting:transcript", "understood:record_sale",
    ]);
    for (const e of ev) assert.match(e, /^[a-z_]+:[a-z_]*$/);
  });

  test("duplicate submission of the same recording replays: no second Gemini or specialist call", async () => {
    const turnId = uuid();
    const p = new ScriptedProvider().push(heard("x", sale("Mama Tunde", 30000), speech("yoruba"))).push(fullExtraction(sale("Mama Tunde", 30000)));
    const stt = new FakeStt().push("Mama Tunde ra iresi");
    await turn(p, stt, { turnId });
    const again = await turn(p, stt, { turnId });
    assert.equal(again.res.replayed, true);
    assert.equal(p.calls.length, 2);
    assert.equal(stt.calls.length, 1);
  });

  test("customer list unavailable during routing → pass 1 kept, turn not failed", async () => {
    const p = new ScriptedProvider().push(heard("June bought rice 30k", sale("June", 30000), speech("standard_english")));
    const original = store.rpc.bind(store);
    let first = true;
    store.rpc = (async (fn: string, args: Record<string, unknown>) => {
      if (fn === "get_customer_balances" && first) {
        first = false;
        return { data: null, error: { message: "down" } };
      }
      return original(fn as never, args);
    }) as typeof store.rpc;
    try {
      const { metric, reply } = await turn(p, new FakeStt());
      assert.equal(metric.fallback, "routing_error");
      assert.ok(reply);
    } finally {
      store.rpc = original;
    }
  });
});

describe("sound-alike suggestions in the normal planner (typed path too)", { skip }, () => {
  test("a voice turn naming 'Mama Tundy' offers 'Mama Tunde' among the choices", async () => {
    const p = new ScriptedProvider().push({ transcript: "Mama Tundy bought rice for 30k on credit", audio_status: "clear", ...fullExtraction(sale("Mama Tundy", 30000)) });
    const { reply } = await turn(p, null, { config: { ...CONFIG, enabled: false } });
    assert.equal(reply.structured_data?.type, "clarification");
    const opts = (reply.structured_data?.draft?.awaiting?.options ?? []).map((o) => o.label);
    assert.ok(opts.includes("Mama Tunde"), opts.join(","));
  });
});
