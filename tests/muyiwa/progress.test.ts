// Phase 5: truthful task progress, spoken-reply text, voice commands and the
// speak endpoint — end to end on real PostgreSQL with a scripted model and a
// fake speech provider. No network.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { handleDecision, handleMessage, handleVoice, RequestError } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { handleSpeak, numberToWords, parseSpeechLanguages, pcmToWav, toSpeech, type SpeechProvider } from "../../supabase/functions/_shared/muyiwa/speech.ts";
import { voiceCommand } from "../../supabase/functions/_shared/muyiwa/voice-commands.ts";
import { TurnProgress } from "../../supabase/functions/_shared/muyiwa/progress.ts";
import { fullExtraction, type Expected } from "./fixtures.ts";
import { asUser, createTrader, dbAvailable, establishLanguage, freshDatabase, PgStore, ScriptedProvider } from "./harness.ts";

const A = "aaaaaaaa-5555-4000-8000-00000000000a";
const B = "bbbbbbbb-5555-4000-8000-00000000000b";
const skip = !dbAvailable && "PGHOST not set";
let pool: pg.Pool;
let storeA: PgStore;
let storeB: PgStore;
let bizA: string;

const m = (naira: number | null, text: string) => ({ naira, text });
const uuid = () => crypto.randomUUID();
const count = async (sql: string, args: unknown[] = []) => Number((await pool.query(sql, args)).rows[0].count);
const heard = (transcript: string, e: Expected) => ({ transcript, audio_status: "clear", ...fullExtraction(e) });
const webm = () => {
  const b = new Uint8Array(4096);
  b.set([0x1a, 0x45, 0xdf, 0xa3]);
  return b;
};
const voice = (store: PgStore, p: ScriptedProvider, conv: string | null, turn = uuid()) =>
  handleVoice(store, p, { action: "voice", conversation_id: conv, client_turn_id: turn, duration_ms: 3000, mime_type: "audio/webm", audio: webm() });
const text = (store: PgStore, p: ScriptedProvider, conv: string | null, t: string, turn = uuid()) =>
  handleMessage(store, p, { action: "message", conversation_id: conv, text: t, client_turn_id: turn });
const SALE = heard("Mama Tunde bought three bags of rice for 150k. She paid 100k.", {
  intent: "record_sale", customer_name: "Mama Tunde",
  items: [{ description: "rice", quantity: 3, unit: "bag", unit_price: null }],
  total_amount: m(150000, "150k"), amount_paid: m(100000, "100k"), payment: "partial",
});
const stages = (events: { stage: string; detail?: string }[]) => events.map((e) => (e.detail ? `${e.stage}:${e.detail}` : e.stage));

before(async () => {
  if (!dbAvailable) return;
  pool = await freshDatabase("mta_muyiwa_progress");
  bizA = await createTrader(pool, A, "Ade Provisions");
  const bizB = await createTrader(pool, B, "Bola Fabrics");
  await asUser(pool, A, (c) => c.query("insert into public.customers (business_id, name) values ($1, 'Mama Tunde')", [bizA]));
  storeA = new PgStore(pool, bizA, A);
  storeB = new PgStore(pool, bizB, B);
});
after(async () => pool?.end());
beforeEach(async () => {
  if (!dbAvailable) return;
  await pool.query("update public.assistant_messages set created_at = created_at - interval '10 minutes'");
  await pool.query("update public.assistant_turns set updated_at = updated_at - interval '10 minutes'");
  storeA.progressLog = [];
  storeA.failProgress = false;
});

// ── Progress follows the real backend steps ──────────────────────────────
describe("task progress (real stages only)", { skip }, () => {
  test("spoken sale: interpret → understand → find customer → prepare → awaiting confirmation; nothing saved", async () => {
    const turn = uuid();
    const p = new ScriptedProvider().push(SALE);
    const res = await voice(storeA, p, null, turn);
    assert.equal(p.calls.length, 1, "still exactly one understanding call");
    const row = await storeA.turnRow(turn);
    assert.deepEqual(stages(row!.events), [
      "received", "interpreting", "understood:record_sale", "resolving_entities:customer", "resolving_entities:matched",
      "preparing_action:sale", "awaiting_confirmation:sale",
    ]);
    assert.equal(row!.stage, "awaiting_confirmation");
    assert.deepEqual(row!.events.map((e) => e.seq), [1, 2, 3, 4, 5, 6, 7], "gapless, ordered sequence numbers");
    assert.equal(await count("select count(*) from public.transactions"), 0, "awaiting confirmation means nothing saved");
    assert.equal(res.messages.at(-1)?.structured_data?.type, "proposal");
  });

  test("spoken 'yes, save it': executing → completed:saved only after the database wrote the sale", async () => {
    const p = new ScriptedProvider().push(SALE);
    const first = await voice(storeA, p, null);
    const turn = uuid();
    p.push(heard("Yes, save it.", { intent: "confirm" }));
    const before = await count("select count(*) from public.transactions");
    await voice(storeA, p, first.conversation_id, turn);
    const row = await storeA.turnRow(turn);
    assert.deepEqual(stages(row!.events), ["received", "interpreting", "understood:confirm", "executing_action:sale", "completed:saved"]);
    assert.equal(await count("select count(*) from public.transactions"), before + 1);
  });

  test("a confirm that the database refuses ends as failed, never completed", async () => {
    const p = new ScriptedProvider().push(SALE);
    const first = await voice(storeA, p, null);
    const turn = uuid();
    p.push(heard("Yes, save it.", { intent: "confirm" }));
    const before = await count("select count(*) from public.transactions");
    const real = storeA.rpc.bind(storeA);
    storeA.rpc = (async (fn: string, args: Record<string, unknown>) =>
      fn === "assistant_confirm_operation" ? { data: null, error: { message: "Database unavailable.", code: "08006" } } : real(fn as never, args)) as typeof storeA.rpc;
    try {
      await voice(storeA, p, first.conversation_id, turn);
    } finally {
      storeA.rpc = real;
    }
    assert.equal(await count("select count(*) from public.transactions"), before);
    const row = await storeA.turnRow(turn);
    assert.equal(row!.stage, "failed");
    assert.ok(!stages(row!.events).includes("completed:saved"));
  });

  test("summary: retrieving_data:summary, and the spoken text carries the numbers", async () => {
    const turn = uuid();
    const p = new ScriptedProvider().push({ ...fullExtraction({ intent: "daily_summary" }) });
    const res = await text(storeA, p, null, "How much did I make today?", turn);
    const row = await storeA.turnRow(turn);
    // Prototype 1.3 fast path: a plain summary request is understood by rules (no "interpreting" model stage).
    assert.deepEqual(stages(row!.events), ["received", "understood:daily_summary", "retrieving_data:summary", "completed:answered"]);
    assert.equal(p.calls.length, 0, "the fast path made no model call");
    const speech = res.messages.at(-1)?.structured_data?.speech ?? "";
    assert.match(speech, /^Today you sold ₦[\d,]+ from \d+ sales/);
  });

  test("navigation has no preparing stages", async () => {
    const turn = uuid();
    const p = new ScriptedProvider().push(fullExtraction({ intent: "navigate", destination: "summary" }));
    await text(storeA, p, null, "Open my summary", turn);
    const row = await storeA.turnRow(turn);
    assert.deepEqual(stages(row!.events), ["received", "understood:navigate", "completed:navigated"]);
  });

  test("model failure ends as failed with the reason code", async () => {
    const turn = uuid();
    const p = new ScriptedProvider().push({ ok: false, error: "timeout" });
    await voice(storeA, p, null, turn);
    const row = await storeA.turnRow(turn);
    assert.equal(row!.status, "failed");
    assert.deepEqual(stages(row!.events), ["received", "interpreting", "failed:timeout"]);
  });

  test("progress writes failing never break the turn", async () => {
    storeA.failProgress = true;
    const turn = uuid();
    const p = new ScriptedProvider().push(fullExtraction({ intent: "daily_summary" }));
    const res = await text(storeA, p, null, "today's summary", turn);
    assert.equal(res.messages.length, 2);
    const row = await storeA.turnRow(turn);
    assert.equal(row!.status, "completed");
    assert.deepEqual(stages(row!.events), ["received", "completed:answered"], "final state still recorded");
  });

  test("Confirm/Cancel taps are tracked tasks too; a repeated tap replays instead of saving twice", async () => {
    const p = new ScriptedProvider().push(SALE);
    const first = await voice(storeA, p, null);
    const op = first.messages.at(-1)!.structured_data!.operation_id!;
    const turn = uuid();
    const before = await count("select count(*) from public.transactions");
    const r1 = await handleDecision(storeA, { action: "confirm", conversation_id: first.conversation_id, operation_id: op, client_turn_id: turn });
    const r2 = await handleDecision(storeA, { action: "confirm", conversation_id: first.conversation_id, operation_id: op, client_turn_id: turn });
    assert.equal(r2.replayed, true);
    assert.equal(r1.messages[0].id, r2.messages[0].id);
    assert.equal(await count("select count(*) from public.transactions"), before + 1);
    assert.deepEqual(stages((await storeA.turnRow(turn))!.events), ["received", "executing_action:sale", "completed:saved"]);
  });

  test("cancel ends as cancelled", async () => {
    const p = new ScriptedProvider().push(SALE);
    const first = await voice(storeA, p, null);
    const turn = uuid();
    await text(storeA, p, first.conversation_id, "cancel it", turn);
    assert.deepEqual(stages((await storeA.turnRow(turn))!.events), ["received", "executing_action:cancel", "cancelled"]);
  });

  test("one task at a time: a second turn while one is in flight is refused (409)", async () => {
    const turn = uuid();
    const conv = (await text(storeA, new ScriptedProvider().push(fullExtraction({ intent: "greeting" })), null, "hi")).conversation_id;
    await storeA.claimTurn(turn, conv, "text"); // simulates an in-flight request
    await assert.rejects(text(storeA, new ScriptedProvider(), conv, "hello again"), (e: unknown) => e instanceof RequestError && e.status === 409);
    await storeA.completeTurn(turn, "failed", null);
  });
});

// ── Voice commands ───────────────────────────────────────────────────────
describe("voice commands", () => {
  test("lexicon", () => {
    for (const [s, c] of [
      ["Stop", "stop"], ["stop talking", "stop"], ["Muyiwa, be quiet", "stop"], ["dákẹ́", "stop"],
      ["Repeat that", "repeat"], ["say it again please", "repeat"], ["tun so", "repeat"],
      ["Speak slower", "slower"], ["talk small small", "slower"], ["slow down", "slower"],
      ["Don't speak", "mute"], ["text only", "mute"], ["speak to me", "unmute"],
    ] as const) assert.equal(voiceCommand(s), c, s);
    for (const s of ["stop selling rice to Tunde", "cancel that", "yes save it", "repeat the sale for Tunde", "how far"]) {
      assert.equal(voiceCommand(s), null, s);
    }
  });

  test("'stop' while a proposal is pending stops talking and does NOT cancel it", { skip }, async () => {
    const p = new ScriptedProvider().push(SALE);
    const first = await voice(storeA, p, null);
    const op = first.messages.at(-1)!.structured_data!.operation_id!;
    p.push(heard("Stop.", { intent: "cancel" }));
    const res = await voice(storeA, p, first.conversation_id);
    const d = res.messages.at(-1)!.structured_data!;
    assert.equal(d.voice?.command, "stop");
    assert.equal(d.speech, null, "command replies are not spoken");
    const status = (await pool.query("select status from public.assistant_pending_operations where id = $1", [op])).rows[0].status;
    assert.equal(status, "pending");
  });

  test("'repeat that' points at the last spoken reply; typed commands need no model call", { skip }, async () => {
    const p = new ScriptedProvider().push(SALE);
    const first = await voice(storeA, p, null);
    const proposalId = first.messages.at(-1)!.id;
    const res = await text(storeA, p, first.conversation_id, "Repeat that");
    assert.equal(p.calls.length, 1, "no model call for a typed command");
    assert.equal(res.messages.at(-1)!.structured_data!.voice?.target, proposalId);
    const slow = await text(storeA, p, first.conversation_id, "speak slower");
    assert.equal(slow.messages.at(-1)!.structured_data!.voice?.target, proposalId, "skips the command reply in between");
  });
});

// ── Speech text ──────────────────────────────────────────────────────────
describe("spoken text (deterministic)", () => {
  test("numbers in words", () => {
    assert.equal(numberToWords(0), "zero");
    assert.equal(numberToWords(105), "one hundred and five");
    assert.equal(numberToWords(125000), "one hundred and twenty-five thousand");
    assert.equal(numberToWords(2_050_000), "two million fifty thousand");
    assert.equal(numberToWords(1_000_001), "one million and one");
  });
  test("naira amounts, references and symbols", () => {
    assert.equal(toSpeech("Your sales today total ₦125,000.", "en"), "Your sales today total one hundred and twenty-five thousand naira.");
    assert.equal(
      toSpeech("Done — sale S-000123 for ₦50,000 is saved. Mama Tunde now owes ₦25,000.50 on it.", "en"),
      "Done. sale for fifty thousand naira is saved. Mama Tunde now owes twenty-five thousand naira and fifty kobo on it.",
    );
    assert.equal(toSpeech("Done — ₦10,000 received (R-000001) for S-000004. ₦0 left.", "pcm"), "Done. ten thousand naira received. zero naira left.");
    assert.equal(toSpeech("I spent 5k on **transport**", "en"), "I spent five thousand on transport");
    assert.equal(toSpeech("Your latest sales:", "en"), "Your latest sales.");
    assert.ok(!/[₦*#]|S-0/.test(toSpeech("**Total** ₦1,000 · S-000009", "en")));
  });
  test("Yoruba keeps digits (no invented Yoruba numerals)", () => {
    assert.equal(toSpeech("Oja yii je ₦5,000.", "yo"), "Oja yii je 5,000 naira.");
  });
  test("language setting", () => {
    assert.deepEqual(parseSpeechLanguages(undefined), ["en"]);
    assert.deepEqual(parseSpeechLanguages("en, pcm, xx"), ["en", "pcm"]);
  });
  test("raw PCM gets a valid WAV header", () => {
    const wav = pcmToWav(new Uint8Array(480), 24000);
    const v = new DataView(wav.buffer);
    assert.equal(new TextDecoder().decode(wav.slice(0, 4)), "RIFF");
    assert.equal(v.getUint32(24, true), 24000);
    assert.equal(v.getUint32(40, true), 480);
  });
});

class FakeSpeech implements SpeechProvider {
  readonly name = "fake";
  readonly model = "fake-tts";
  readonly languages = ["en", "pcm"] as const;
  calls: { text: string; lang: string; pace: string }[] = [];
  fail: null | "timeout" | "rate_limited" = null;
  async synthesize(req: { text: string; lang: "en" | "pcm" | "yo"; pace: "normal" | "slow" }) {
    this.calls.push(req);
    if (this.fail) return { ok: false as const, error: this.fail };
    return { ok: true as const, audio: new Uint8Array([82, 73, 70, 70]), mimeType: "audio/wav", chars: req.text.length };
  }
}

describe("speak endpoint", { skip }, () => {
  test("speaks a stored reply by id, using its spoken text; never calls the understanding model", async () => {
    const p = new ScriptedProvider().push(fullExtraction({ intent: "daily_summary" }));
    const res = await text(storeA, p, null, "today summary");
    const tts = new FakeSpeech();
    const out = await handleSpeak(storeA, tts, { action: "speak", message_id: res.messages.at(-1)!.id, pace: "normal" }, { languages: ["en"] });
    assert.equal(out.kind, "audio");
    assert.equal(tts.calls.length, 1);
    assert.match(tts.calls[0].text, /^Today you sold [a-z -]+ naira from [a-z -]+ sales/);
    assert.equal(p.calls.length, 0, "the summary went through the fast path and speech made no understanding call");
  });

  test("a language not enabled is not spoken (text stays); provider not called", async () => {
    await establishLanguage(storeA, "pcm");
    const p = new ScriptedProvider().push(fullExtraction({ intent: "greeting", language: "pcm" }));
    const res = await text(storeA, p, null, "how far");
    const tts = new FakeSpeech();
    const out = await handleSpeak(storeA, tts, { action: "speak", message_id: res.messages.at(-1)!.id, pace: "normal" }, { languages: ["en"] });
    assert.equal(out.kind, "unavailable");
    assert.equal(out.kind === "unavailable" && out.code, "language_unsupported");
    assert.equal(tts.calls.length, 0);
  });

  test("Yoruba is refused even if enabled, because the provider does not declare it", async () => {
    await establishLanguage(storeA, "yo");
    const p = new ScriptedProvider().push(fullExtraction({ intent: "greeting", language: "yo" }));
    const res = await text(storeA, p, null, "e kaaro");
    const tts = new FakeSpeech();
    const out = await handleSpeak(storeA, tts, { action: "speak", message_id: res.messages.at(-1)!.id, pace: "normal" }, { languages: ["en", "pcm", "yo"] });
    assert.equal(out.kind === "unavailable" && out.code, "language_unsupported");
    assert.equal(tts.calls.length, 0);
  });

  test("another trader's message cannot be spoken (RLS → 404); user messages are refused", async () => {
    const p = new ScriptedProvider().push(fullExtraction({ intent: "greeting" }));
    const res = await text(storeA, p, null, "hello");
    const tts = new FakeSpeech();
    await assert.rejects(
      handleSpeak(storeB, tts, { action: "speak", message_id: res.messages.at(-1)!.id, pace: "normal" }, { languages: ["en"] }),
      (e: unknown) => e instanceof RequestError && e.status === 404,
    );
    await assert.rejects(
      handleSpeak(storeA, tts, { action: "speak", message_id: res.messages[0].id, pace: "normal" }, { languages: ["en"] }),
      (e: unknown) => e instanceof RequestError && e.status === 404,
    );
    assert.equal(tts.calls.length, 0);
  });

  test("synthesis failure is reported, and the stored reply is untouched", async () => {
    await establishLanguage(storeA, "en");
    const p = new ScriptedProvider().push(fullExtraction({ intent: "greeting" }));
    const res = await text(storeA, p, null, "hello");
    const tts = new FakeSpeech();
    tts.fail = "rate_limited";
    const out = await handleSpeak(storeA, tts, { action: "speak", message_id: res.messages.at(-1)!.id, pace: "slow" }, { languages: ["en"] });
    assert.equal(out.kind === "unavailable" && out.status, 429);
    assert.equal(tts.calls[0].pace, "slow");
  });

  test("command replies are never spoken", async () => {
    const res = await text(storeA, new ScriptedProvider(), null, "stop");
    const out = await handleSpeak(storeA, new FakeSpeech(), { action: "speak", message_id: res.messages.at(-1)!.id, pace: "normal" }, { languages: ["en"] });
    assert.equal(out.kind === "unavailable" && out.code, "nothing_to_say");
  });
});

describe("progress sink", () => {
  test("dedupes identical consecutive events and keeps order", async () => {
    const got: string[] = [];
    const sink = new TurnProgress({ reportProgress: async (_t, s, d) => { await new Promise((r) => setTimeout(r, 5)); got.push(`${s}:${d}`); } }, "t");
    sink.emit("interpreting");
    sink.emit("interpreting");
    sink.emit("resolving_entities", "customer");
    sink.emit("resolving_entities", "matched");
    await sink.flush();
    assert.deepEqual(got, ["interpreting:null", "resolving_entities:customer", "resolving_entities:matched"]);
  });
});
