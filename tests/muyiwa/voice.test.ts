// Voice turns end to end on real PostgreSQL with a scripted model:
// one completed recording → one request → ONE model call → transcript + plan.
// Also: request validation, idempotency, failures without silent retries,
// spoken confirmation/cancellation, navigation and authorization.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { MAX_AUDIO_BYTES, parseVoiceRequest, type VoiceRequest } from "../../supabase/functions/_shared/muyiwa/audio.ts";
import { handleMessage, handleVoice, RequestError } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { encodeWav } from "../../src/lib/voice/preroll.ts";
import { COMMAND_CASES, fullExtraction, type Expected } from "./fixtures.ts";
import { asUser, createTrader, dbAvailable, freshDatabase, PgStore, ScriptedProvider } from "./harness.ts";

const A = "aaaaaaaa-3333-4000-8000-00000000000a";
const B = "bbbbbbbb-3333-4000-8000-00000000000b";
const skip = !dbAvailable && "PGHOST not set";
let pool: pg.Pool;
let storeA: PgStore;
let storeB: PgStore;
let bizA: string;
let tundeId: string;

const m = (naira: number | null, text: string) => ({ naira, text });
const count = async (sql: string, args: unknown[] = []) => Number((await pool.query(sql, args)).rows[0].count);
const uuid = () => crypto.randomUUID();

/** A minimal WebM-looking recording (content is irrelevant to the scripted model). */
function webm(size = 4096): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0x1a, 0x45, 0xdf, 0xa3]);
  return b;
}
/** What the model returns for a spoken turn: transcript + the normal extraction. */
const heard = (transcript: string, e: Expected, audio_status = "clear") => ({ transcript, audio_status, ...fullExtraction(e) });

function voiceReq(conversation_id: string | null, client_turn_id = uuid()): VoiceRequest {
  return { action: "voice", conversation_id, client_turn_id, duration_ms: 3200, mime_type: "audio/webm", audio: webm() };
}
async function speak(store: PgStore, p: ScriptedProvider, conv: string | null, turn = uuid()) {
  const res = await handleVoice(store, p, voiceReq(conv, turn));
  return { res, reply: res.messages[res.messages.length - 1], conv: res.conversation_id, turn };
}

before(async () => {
  if (!dbAvailable) return;
  pool = await freshDatabase("mta_muyiwa_voice");
  bizA = await createTrader(pool, A, "Ade Provisions");
  const bizB = await createTrader(pool, B, "Bola Fabrics");
  tundeId = await asUser(pool, A, async (c) => {
    const r = await c.query("insert into public.customers (business_id, name) values ($1, 'Mama Tunde') returning id", [bizA]);
    await c.query("insert into public.customers (business_id, name) values ($1, 'Oga Emeka Ade'), ($1, 'Oga Emeka Bello')", [bizA]);
    return r.rows[0].id as string;
  });
  storeA = new PgStore(pool, bizA, A);
  storeB = new PgStore(pool, bizB, B);
});
after(async () => pool?.end());
beforeEach(async () => {
  if (!dbAvailable) return;
  // Keep the per-minute limits out of the way between cases.
  await pool.query("update public.assistant_messages set created_at = created_at - interval '10 minutes'");
  await pool.query("update public.assistant_turns set updated_at = updated_at - interval '10 minutes'");
});

// ── Request validation (multipart) ───────────────────────────────────────
function form(fields: Record<string, string>, audio?: { bytes: Uint8Array; type: string }) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  if (audio) f.set("audio", new Blob([audio.bytes as unknown as BlobPart], { type: audio.type }), "turn");
  return new Request("http://x/muyiwa", { method: "POST", body: f });
}
const ok = { action: "voice", client_turn_id: "11111111-2222-4333-8444-555555555555", duration_ms: "2500" };

describe("voice request validation", () => {
  test("valid webm turn is accepted; codec parameters are stripped", async () => {
    const r = await parseVoiceRequest(form(ok, { bytes: webm(), type: "audio/webm;codecs=opus" }));
    assert.equal(r.mime_type, "audio/webm");
    assert.equal(r.audio.byteLength, 4096);
    assert.equal(r.conversation_id, null);
  });
  test("ogg and Safari mp4 recordings are accepted (mp4 sent to the model as audio/m4a)", async () => {
    const ogg = new Uint8Array(1024);
    ogg.set([0x4f, 0x67, 0x67, 0x53]);
    assert.equal((await parseVoiceRequest(form(ok, { bytes: ogg, type: "audio/ogg;codecs=opus" }))).mime_type, "audio/ogg");
    const mp4 = new Uint8Array(1024);
    mp4.set([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);
    assert.equal((await parseVoiceRequest(form(ok, { bytes: mp4, type: "audio/mp4" }))).mime_type, "audio/m4a");
  });
  test("a wake-phrase utterance captured on the device (16-bit PCM WAV) is accepted; a fake WAV is not", async () => {
    const wav = encodeWav(new Float32Array(16_000), 16_000);
    const r = await parseVoiceRequest(form(ok, { bytes: wav, type: "audio/wav" }));
    assert.equal(r.mime_type, "audio/wav");
    await assert.rejects(parseVoiceRequest(form(ok, { bytes: new Uint8Array(4096).fill(7), type: "audio/wav" })), (e: unknown) => e instanceof RequestError && e.status === 415);
  });
  const bad: [string, () => Request, number][] = [
    ["invalid MIME type", () => form(ok, { bytes: webm(), type: "video/webm" }), 415],
    ["wav is not a MediaRecorder format here", () => form(ok, { bytes: webm(), type: "audio/wav" }), 415],
    ["bytes do not match the declared format", () => form(ok, { bytes: new Uint8Array(4096).fill(7), type: "audio/webm" }), 415],
    ["oversized audio", () => form(ok, { bytes: webm(MAX_AUDIO_BYTES + 1), type: "audio/webm" }), 413],
    ["longer than 60 s", () => form({ ...ok, duration_ms: "75000" }, { bytes: webm(), type: "audio/webm" }), 413],
    ["too short", () => form({ ...ok, duration_ms: "100" }, { bytes: webm(), type: "audio/webm" }), 400],
    ["empty recording", () => form(ok, { bytes: webm(100), type: "audio/webm" }), 400],
    ["missing audio", () => form(ok), 400],
    ["missing client_turn_id", () => form({ ...ok, client_turn_id: "" }, { bytes: webm(), type: "audio/webm" }), 400],
    ["invalid conversation id", () => form({ ...ok, conversation_id: "../../x" }, { bytes: webm(), type: "audio/webm" }), 400],
    ["wrong action", () => form({ ...ok, action: "message" }, { bytes: webm(), type: "audio/webm" }), 400],
    ["not multipart", () => new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), 415],
    ["declared length too large", () => new Request("http://x", { method: "POST", headers: { "content-type": "multipart/form-data; boundary=x", "content-length": "99999999" }, body: "x" }), 413],
  ];
  for (const [label, make, status] of bad) {
    test(`rejects: ${label} (${status})`, async () => {
      await assert.rejects(parseVoiceRequest(make()), (e: unknown) => e instanceof RequestError && e.status === status);
    });
  }
});

describe("one completed utterance = one inference", { skip }, () => {
  test("voice sale: one model call with the audio, transcript stored as the user's message, proposal not saved", async () => {
    const p = new ScriptedProvider().push(
      heard("Mama Tunde bought three bags of rice for 150k. She paid 100k.", {
        intent: "record_sale", customer_name: "Mama Tunde",
        items: [{ description: "rice", quantity: 3, unit: "bag", unit_price: null }],
        total_amount: m(150000, "150k"), amount_paid: m(100000, "100k"), payment: "partial",
      }),
    );
    const { res, reply } = await speak(storeA, p, null);
    assert.equal(p.calls.length, 1, "exactly one model call");
    assert.equal(p.calls[0].message, null, "no separate text/transcription request");
    assert.equal(p.calls[0].audio?.mimeType, "audio/webm");
    assert.ok((p.calls[0].audio?.base64.length ?? 0) > 1000, "audio sent inline in the same request");
    assert.equal(res.messages[0].role, "user");
    assert.equal(res.messages[0].content, "Mama Tunde bought three bags of rice for 150k. She paid 100k.");
    assert.equal(reply.structured_data?.type, "proposal");
    assert.match(reply.content, /₦150,000.*₦100,000.*₦50,000/, "spoken summary carries the database's numbers");
    assert.equal(await count("select count(*) from public.transactions"), 0);
    assert.equal(await count("select count(*) from public.assistant_turns where status = 'completed'"), 1);
  });

  test("duplicate client_turn_id replays the result: no model call, nothing prepared again", async () => {
    const p = new ScriptedProvider().push(heard("I spent 5k on transportation today.", { intent: "record_expense", amount: m(5000, "5k"), expense_category: "transport" }));
    const first = await speak(storeA, p, null);
    const ops = await count("select count(*) from public.assistant_pending_operations");
    const msgs = await count("select count(*) from public.assistant_messages");
    for (let i = 0; i < 3; i++) {
      const again = await handleVoice(storeA, p, voiceReq(first.conv, first.turn));
      assert.equal(again.replayed, true);
      assert.deepEqual(again.messages.map((x) => x.id), first.res.messages.map((x) => x.id));
    }
    assert.equal(p.calls.length, 1, "Gemini was called once for four submissions");
    assert.equal(await count("select count(*) from public.assistant_pending_operations"), ops);
    assert.equal(await count("select count(*) from public.assistant_messages"), msgs);
  });

  test("two simultaneous submissions of one turn (double-tap): one is processed, the other refused", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const p = new ScriptedProvider().push(heard("Show me today's summary.", { intent: "daily_summary" }));
    const slow = { name: "slow", model: "test", calls: p.calls, extract: async (r: Parameters<ScriptedProvider["extract"]>[0]) => { await gate; return p.extract(r); } };
    const conv = await storeA.ensureConversation(null);
    const turn = uuid();
    const a = handleVoice(storeA, slow, voiceReq(conv, turn));
    await new Promise((r) => setTimeout(r, 50));
    await assert.rejects(handleVoice(storeA, slow, voiceReq(conv, turn)), (e: unknown) => e instanceof RequestError && e.status === 409);
    release();
    await a;
    assert.equal(p.calls.length, 1);
  });

  const failures: [string, unknown, string, boolean][] = [
    ["Gemini timeout", { ok: false, error: "timeout" }, "timeout", true],
    ["Gemini 429", { ok: false, error: "rate_limited" }, "rate_limited", true],
    ["Gemini unavailable", { ok: false, error: "unavailable" }, "unavailable", true],
    ["malformed structured output", { transcript: "x", intent: "drop_table" }, "malformed", true],
    ["model-supplied URL as destination", heard("open evil", { intent: "navigate", destination: "https://evil.example" as never }), "malformed", true],
    ["missing API key", { ok: false, error: "not_configured" }, "not_configured", false],
    ["no speech in the recording", heard("", { intent: "unsupported" }, "no_speech"), "no_speech", false],
  ];
  for (const [label, response, code, retryable] of failures) {
    test(`${label}: no silent retry, nothing stored, turn recoverable`, async () => {
      const p = new ScriptedProvider().push(response as Record<string, unknown>);
      const conv = await storeA.ensureConversation(null);
      const before = await count("select count(*) from public.assistant_messages where conversation_id = $1", [conv]);
      const { res } = await speak(storeA, p, conv);
      assert.equal(p.calls.length, 1, "exactly one inference, no automatic retry");
      assert.equal(res.failure?.code, code);
      assert.equal(res.failure?.retryable, retryable);
      assert.equal(res.messages.length, 0);
      assert.equal(await count("select count(*) from public.assistant_messages where conversation_id = $1", [conv]), before, "no empty or misleading messages");
    });
  }

  test("explicit retry of a failed turn (same id) makes one new inference and then completes", async () => {
    const p = new ScriptedProvider().push({ ok: false, error: "timeout" }, heard("How much is Mama Tunde still owing me?", { intent: "customer_balance", customer_name: "Mama Tunde" }));
    const first = await speak(storeA, p, null);
    assert.equal(first.res.failure?.code, "timeout");
    const retry = await handleVoice(storeA, p, voiceReq(first.conv, first.turn));
    assert.equal(p.calls.length, 2, "the user's retry is the only second call");
    assert.equal(retry.messages[1].structured_data?.card?.type, "balance");
    const again = await handleVoice(storeA, p, voiceReq(first.conv, first.turn));
    assert.equal(again.replayed, true);
    assert.equal(p.calls.length, 2);
  });

  test("lost response on a brand-new chat: retry without conversation_id lands in the same conversation and replays", async () => {
    const p = new ScriptedProvider().push(heard("Open my customers.", { intent: "navigate", destination: "customers" }));
    const first = await speak(storeA, p, null);
    const again = await handleVoice(storeA, p, voiceReq(null, first.turn)); // browser never saw conversation_id
    assert.equal(again.conversation_id, first.conv);
    assert.equal(again.replayed, true);
    assert.equal(again.navigate?.path, "/customers");
    assert.equal(p.calls.length, 1);
  });

  test("per-minute limit is enforced before the model is called", async () => {
    const conv = await storeA.ensureConversation(null);
    const p = new ScriptedProvider();
    for (let i = 0; i < 15; i++) await storeA.addUserMessage(conv, `msg ${i}`);
    const { res } = await speak(storeA, p, conv);
    assert.equal(res.failure?.code, "too_fast");
    assert.equal(p.calls.length, 0);
  });

  test("conversation continues by voice: answer to 'How much did she pay?'", async () => {
    const p = new ScriptedProvider().push(
      fullExtraction({ intent: "record_sale", customer_name: "Mama Tunde", items: [{ description: "goods", quantity: null, unit: null, unit_price: null }], total_amount: m(50000, "50k") }),
      heard("She paid twenty thousand.", { intent: "continue", amount_paid: m(20000, "twenty thousand"), payment: "partial" }),
    );
    const t1 = await handleMessage(storeA, p, { action: "message", conversation_id: null, text: "Mama Tunde bought goods worth 50k." });
    assert.equal(t1.messages[1].structured_data?.type, "clarification");
    const t2 = await speak(storeA, p, t1.conversation_id);
    assert.equal(p.calls.length, 2);
    assert.ok(p.calls[1].draft, "the open draft was sent with the audio");
    const preview = (t2.reply.structured_data?.card as { preview: Record<string, number> }).preview;
    assert.equal(preview.outstanding_kobo, 3_000_000);
  });
});

describe("spoken confirmation and cancellation", { skip }, () => {
  async function proposeExpense(p: ScriptedProvider) {
    p.push(heard("I spent 5k on transportation today.", { intent: "record_expense", amount: m(5000, "5k"), expense_category: "transport" }));
    const r = await speak(storeA, p, null);
    assert.equal(r.reply.structured_data?.type, "proposal");
    return r;
  }
  const expenses = () => count("select count(*) from public.expenses");

  for (const [lang, words] of [
    ["English", "Yes, confirm the sale."],
    ["English", "Yes, save it."],
    ["Pidgin", "Yes o, make you save am."],
    ["Yoruba", "Bẹ́ẹ̀ni, fi pamọ́."],
  ] as const) {
    test(`${lang} "${words}" confirms the single pending proposal via assistant_confirm_operation`, async () => {
      const p = new ScriptedProvider();
      const prop = await proposeExpense(p);
      const n = await expenses();
      p.push(heard(words, { intent: "confirm" }));
      const yes = await speak(storeA, p, prop.conv);
      assert.equal(yes.reply.structured_data?.type, "result");
      assert.equal(await expenses(), n + 1);
      assert.ok(storeA.rpcCalls.includes("assistant_confirm_operation"));
      // Saying it again cannot record twice.
      p.push(heard(words, { intent: "confirm" }));
      const twice = await speak(storeA, p, prop.conv);
      assert.match(twice.reply.content, /nothing waiting|Nothing dey wait|Ko si nkan/);
      assert.equal(await expenses(), n + 1);
    });
  }

  for (const words of ["Okay.", "Yes but make it 4k.", "I think so.", "Maybe.", "Yes, and also add rice."]) {
    test(`unclear "${words}" does not move money, even if the model labels it confirm`, async () => {
      const p = new ScriptedProvider();
      const prop = await proposeExpense(p);
      const n = await expenses();
      p.push(heard(words, { intent: "confirm" }));
      await speak(storeA, p, prop.conv);
      assert.equal(await expenses(), n);
      const st = await pool.query("select status from public.assistant_pending_operations where id = $1", [prop.reply.structured_data!.operation_id]);
      assert.notEqual(st.rows[0].status, "confirmed");
    });
  }

  test("a transaction request never confirms itself ('…save it' in the same breath)", async () => {
    const p = new ScriptedProvider().push(heard("I spent 2k on packaging, save it.", { intent: "record_expense", amount: m(2000, "2k"), expense_category: "packaging" }));
    const n = await expenses();
    const r = await speak(storeA, p, null);
    assert.equal(r.reply.structured_data?.type, "proposal");
    assert.equal(await expenses(), n);
  });

  test("'Cancel that' cancels through assistant_cancel_operation", async () => {
    const p = new ScriptedProvider();
    const prop = await proposeExpense(p);
    p.push(heard("Cancel that.", { intent: "cancel" }));
    const r = await speak(storeA, p, prop.conv);
    assert.match(r.reply.content, /cancelled/i);
    const st = await pool.query("select status from public.assistant_pending_operations where id = $1", [prop.reply.structured_data!.operation_id]);
    assert.equal(st.rows[0].status, "cancelled");
  });

  test("'Ok, …' followed by a new request is understood as the request, not as an unclear yes", async () => {
    const p = new ScriptedProvider();
    const prop = await proposeExpense(p);
    p.push(fullExtraction({ intent: "record_expense", amount: m(2000, "2k"), expense_category: "packaging" }));
    const r = await handleMessage(storeA, p, { action: "message", conversation_id: prop.conv, text: "Ok, I also spent 2k on packaging" });
    assert.equal(p.calls.length, 2, "went to the model");
    assert.equal(r.messages[1].structured_data?.type, "proposal");
  });

  test("typed 'yes, save it' also confirms; a bare 'ok' asks for an explicit yes", async () => {
    const p = new ScriptedProvider();
    const prop = await proposeExpense(p);
    const n = await expenses();
    const soft = await handleMessage(storeA, p, { action: "message", conversation_id: prop.conv, text: "ok" });
    assert.match(soft.messages[1].content, /haven't saved/);
    assert.equal(p.calls.length, 1, "no model call for 'ok'");
    // The pending card is no longer the last message, so re-propose before confirming.
    const prop2 = await proposeExpense(p);
    const yes = await handleMessage(storeA, p, { action: "message", conversation_id: prop2.conv, text: "yes, save it" });
    assert.equal(yes.messages[1].structured_data?.type, "result");
    assert.equal(await expenses(), n + 1);
  });
});

describe("navigation", { skip }, () => {
  test("'Take me to my sales records' → server-built path from the allow-list", async () => {
    const p = new ScriptedProvider().push(heard("Take me to my sales records.", { intent: "navigate", destination: "sales_records" }));
    const r = await speak(storeA, p, null);
    assert.deepEqual(r.res.navigate, { destination: "sales_records", path: "/records?tab=sales" });
    assert.match(r.reply.content, /Opening your sales records/);
  });

  test("open one customer: resolved against the trader's own customers", async () => {
    const p = new ScriptedProvider().push(heard("Open Mama Tunde's page.", { intent: "navigate", destination: "customer", customer_name: "Mama Tunde" }));
    const r = await speak(storeA, p, null);
    assert.deepEqual(r.res.navigate, { destination: "customer", path: `/customers/${tundeId}` });
  });

  test("similar names: asks which, then the choice (no model call) navigates", async () => {
    const p = new ScriptedProvider().push(heard("Open Oga Emeka.", { intent: "navigate", destination: "customer", customer_name: "Oga Emeka" }));
    const r = await speak(storeA, p, null);
    assert.equal(r.reply.structured_data?.type, "clarification");
    assert.equal(r.res.navigate, null);
    const pick = await handleMessage(storeA, p, { action: "message", conversation_id: r.conv, text: "Oga Emeka Bello" });
    assert.equal(p.calls.length, 1);
    assert.match(pick.navigate?.path ?? "", /^\/customers\/[0-9a-f-]{36}$/);
  });

  test("another business's customer cannot be opened", async () => {
    const p = new ScriptedProvider().push(heard("Open Mama Tunde.", { intent: "navigate", destination: "customer", customer_name: "Mama Tunde" }));
    const r = await speak(storeB, p, null);
    assert.equal(r.res.navigate, null);
    assert.doesNotMatch(JSON.stringify(r.res), new RegExp(tundeId));
  });
});

describe("authorization", { skip }, () => {
  test("another user's conversation is refused before any model call", async () => {
    const convA = await storeA.ensureConversation(null);
    const p = new ScriptedProvider().push(heard("Show me all my outstanding debts.", { intent: "outstanding_debt" }));
    await assert.rejects(handleVoice(storeB, p, voiceReq(convA)), (e: unknown) => e instanceof RequestError && e.status === 404);
    assert.equal(p.calls.length, 0);
  });

  test("turn ids are per user: B reusing A's id cannot read A's result", async () => {
    const p = new ScriptedProvider().push(
      heard("Show me all my outstanding debts.", { intent: "outstanding_debt" }),
      heard("Show me all my outstanding debts.", { intent: "outstanding_debt" }),
    );
    const a = await speak(storeA, p, null);
    const b = await handleVoice(storeB, p, voiceReq(null, a.turn));
    assert.notEqual(b.replayed, true);
    assert.equal(p.calls.length, 2);
    assert.ok(!b.messages.some((x) => a.res.messages.some((y) => y.id === x.id)));
  });
});

describe("command set through the real pipeline (correct interpretation assumed)", { skip }, () => {
  for (const c of COMMAND_CASES.filter((x) => x.outcome)) {
    test(`[${c.lang}] ${c.id}: "${c.message}"`, async () => {
      const p = new ScriptedProvider().push(heard(c.message, c.expected));
      const r = await speak(storeA, p, null);
      assert.equal(p.calls.length, 1);
      const o = c.outcome!;
      if ("navigate" in o) assert.equal(r.res.navigate?.path, o.navigate.replace("<id>", tundeId));
      else if ("card" in o && o.card === "debtors") {
        // No unpaid sales in this business: the database answer is "nobody owes you" (no table).
        assert.ok(r.reply.structured_data?.card?.type === "debtors" || /Nobody (owes|dey owe)/.test(r.reply.content), r.reply.content);
      } else if ("card" in o) assert.equal(r.reply.structured_data?.card?.type, o.card);
      else {
        assert.equal(r.reply.structured_data?.type, "proposal");
        assert.equal((r.reply.structured_data?.card as { preview: Record<string, number> }).preview.amount_kobo, o.amount_kobo);
      }
    });
  }
});
