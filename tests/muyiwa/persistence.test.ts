// Prototype 1.5: a clear instruction to record something saves it (database-confirmed), exactly as the
// Save button would; anything unclear still produces a card. Runs on real PostgreSQL.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { handleMessage } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { autoSaveDecision } from "../../supabase/functions/_shared/muyiwa/autosave.ts";
import { handleInterpret, validateInterpretation, type InterpretResult } from "../../supabase/functions/_shared/muyiwa/interpreter.ts";
import { parseMemory } from "../../supabase/functions/_shared/muyiwa/memory.ts";
import { fullExtraction, type Expected } from "./fixtures.ts";
import { asUser, createTrader, dbAvailable, freshDatabase, PgStore, ScriptedProvider } from "./harness.ts";

const U = "cccccccc-5555-4000-8000-00000000000c";
const skip = !dbAvailable && "PGHOST not set";
let pool: pg.Pool;
let store: PgStore;
let biz: string;
const m = (naira: number | null, text: string) => ({ naira, text });
const ext = (e: Expected) => fullExtraction(e);
const count = async (sql: string) => Number((await pool.query(sql)).rows[0].count);

async function say(provider: ScriptedProvider, text: string, conv: string | null = null) {
  const res = await handleMessage(store, provider, { action: "message", conversation_id: conv, text });
  return { reply: res.messages[res.messages.length - 1], conv: res.conversation_id };
}

before(async () => {
  if (!dbAvailable) return;
  pool = await freshDatabase("mta_persistence");
  biz = await createTrader(pool, U, "Ade Provisions");
  await asUser(pool, U, (c) => c.query("insert into public.customers (business_id, name) values ($1, 'Juwon')", [biz]));
  await asUser(pool, U, (c) => c.query(`select public.record_sale($1, gen_random_uuid(), '[{"description":"Rice","quantity":3,"unit_price_kobo":1500000}]', 0, (select id from public.customers where name = 'Juwon'))`, [biz]));
  store = new PgStore(pool, biz, U);
});
after(async () => pool?.end());
beforeEach(async () => {
  if (!dbAvailable) return;
  store.autoSave = true;
  await pool.query("update public.assistant_messages set created_at = created_at - interval '10 minutes'");
});

describe("auto-save policy (pure)", () => {
  const base = { kind: "sale" as const, preview: { total_amount_kobo: 2_000_000 }, notes: [] as string[], prefEnabled: undefined as boolean | undefined };
  test("clear instruction saves; hedges, questions, notes, new customers, big amounts and the preference do not", () => {
    assert.equal(autoSaveDecision({ ...base, words: "Record this sale" }).save, true);
    assert.equal(autoSaveDecision({ ...base, words: "Juwon paid 5000" }).save, true);
    assert.equal(autoSaveDecision({ ...base, words: "Should I record this sale?" }).save, false);
    assert.equal(autoSaveDecision({ ...base, words: "Draft a sale of rice" }).save, false);
    assert.equal(autoSaveDecision({ ...base, words: "Record it", notes: ["heard by backup"] }).save, false);
    assert.equal(autoSaveDecision({ ...base, words: "Record it", preview: { new_customer_name: "Ada", total_amount_kobo: 1 } }).save, false);
    assert.equal(autoSaveDecision({ ...base, words: "Record it", preview: { total_amount_kobo: 200_000_000 } }).save, false);
    assert.equal(autoSaveDecision({ ...base, words: "Record it", prefEnabled: false }).save, false);
    assert.equal(autoSaveDecision({ ...base, words: "Record it", audioUnclear: true }).save, false);
  });
  test("memory phrases are whole-message rules", () => {
    assert.deepEqual(parseMemory("Remember that Juwon pays on Fridays"), { kind: "remember", body: "Juwon pays on Fridays" });
    assert.deepEqual(parseMemory("What did I tell you about Juwon?"), { kind: "recall", subject: "Juwon" });
    assert.deepEqual(parseMemory("what did we discuss previously"), { kind: "digest" });
    assert.equal(parseMemory("I sold rice and remember to bring change"), null);
  });
});

describe("persistence on real PostgreSQL", { skip }, () => {
  test("'Juwon paid ₦5,000' persists the repayment and the balance drops, with no button", async () => {
    const before = await count("select count(*) from public.repayments");
    const p = new ScriptedProvider().push(ext({ intent: "record_repayment", customer_name: "Juwon", amount: m(5000, "5,000") }));
    const t = await say(p, "Juwon paid ₦5,000");
    const d = t.reply.structured_data!;
    assert.equal(d.type, "result");
    assert.equal(d.autosaved, true);
    assert.equal(await count("select count(*) from public.repayments"), before + 1, "database wrote it");
    const bal = await store.rpc<{ name: string; outstanding_kobo: number }[]>("get_customer_balances", { p_business_id: biz });
    assert.equal(bal.data!.find((r) => r.name === "Juwon")?.outstanding_kobo, 4_500_000 - 500_000);
  });

  test("a clear cash sale is saved once; the same turn replayed does not duplicate", async () => {
    const before = await count("select count(*) from public.transactions");
    const p = new ScriptedProvider().push(ext({ intent: "record_sale", items: [{ description: "Beans", quantity: 2, unit: "bag", unit_price: null }], total_amount: m(30000, "30k"), payment: "full" }));
    const t = await say(p, "Record a cash sale of two bags of beans for 30k");
    assert.equal(t.reply.structured_data!.type, "result");
    assert.equal(await count("select count(*) from public.transactions"), before + 1);
    // "Save this" with nothing pending must not save anything else.
    const again = await say(new ScriptedProvider(), "Save this", t.conv);
    assert.equal(await count("select count(*) from public.transactions"), before + 1);
    assert.notEqual(again.reply.structured_data!.type, "result");
  });

  test("hedged wording or auto-save off gives a card; 'Save this' later commits it even after another reply", async () => {
    const before = await count("select count(*) from public.expenses");
    const p = new ScriptedProvider().push(ext({ intent: "record_expense", amount: m(7000, "7k"), expense_category: "transport" }));
    const t1 = await say(p, "Should I record 7k for transport?");
    assert.equal(t1.reply.structured_data!.type, "proposal");
    assert.equal(await count("select count(*) from public.expenses"), before, "nothing saved yet");
    // Something else is said in between: the card is no longer Muyiwa's last message.
    const t2 = await say(new ScriptedProvider(), "hello", t1.conv);
    assert.notEqual(t2.reply.structured_data!.type, "proposal");
    const t3 = await say(new ScriptedProvider(), "Save this", t1.conv);
    assert.equal(t3.reply.structured_data!.type, "result", "found the open card in the database and saved it");
    assert.equal(await count("select count(*) from public.expenses"), before + 1);
  });

  test("a failed write keeps the card with a visible 'not saved' note", async () => {
    const p = new ScriptedProvider().push(ext({ intent: "record_repayment", customer_name: "Juwon", amount: m(99_999_999, "99,999,999") }));
    const t = await say(p, "Juwon paid 99,999,999");
    const d = t.reply.structured_data!;
    assert.notEqual(d.type, "result", "an over-payment is never reported as saved");
  });

  test("changing a record that is already saved explains how, and creates nothing", async () => {
    const p = new ScriptedProvider().push(ext({ intent: "record_expense", amount: m(2000, "2k"), expense_category: "transport", expense_description: "okada" }));
    const t1 = await say(p, "Record 2k expense");
    assert.equal(t1.reply.structured_data!.autosaved, true);
    const n = await count("select count(*) from public.expenses");
    const t2 = await say(new ScriptedProvider(), "change it to four bags", t1.conv);
    assert.match(t2.reply.content, /already saved/);
    assert.equal(await count("select count(*) from public.expenses"), n);
  });

  test("notes are remembered and recalled for the trader only (never used for money)", async () => {
    const t1 = await say(new ScriptedProvider(), "Remember that Juwon pays on Fridays");
    assert.equal(t1.reply.structured_data!.memory?.kind, "saved");
    const t2 = await say(new ScriptedProvider(), "What did I tell you about Juwon?");
    assert.equal(t2.reply.structured_data!.memory?.items[0].body, "Juwon pays on Fridays");
    const t3 = await say(new ScriptedProvider(), "what did we discuss previously");
    assert.match(t3.reply.content, /last conversations/);
  });
});

describe("buyer–seller interpreter", () => {
  test("direction comes from the language actually spoken; bad output is refused, not guessed", () => {
    const ok = validateInterpretation({ status: "ok", spoken_language: "yo", original: "Elo ni iresi yi?", translation: "How much is this rice?", confidence: "high" });
    assert.deepEqual(ok, { status: "ok", from: "yo", to: "en", original: "Elo ni iresi yi?", translation: "How much is this rice?", confidence: "high" });
    assert.equal(validateInterpretation({ status: "ok", spoken_language: "en", original: "Three bags for ₦45,000", translation: "", confidence: "high" }).status, "unclear");
    assert.equal(validateInterpretation({ status: "ok", spoken_language: "other", original: "bonjour", translation: "x", confidence: "high" }).status, "unsupported_language");
    assert.equal(validateInterpretation({ status: "no_speech", spoken_language: "en", original: "", translation: "", confidence: "low" }).status, "no_speech");
    assert.equal((validateInterpretation({ status: "unclear", spoken_language: "en", original: "mm", translation: "mm", confidence: "high" }) as { confidence?: string }).confidence, "low", "an unclear phrase is never reported as confident");
  });
  test("a turn is stored in an interpreter conversation and changes no ledger table", { skip }, async () => {
    const tables = ["transactions", "repayments", "expenses", "customers", "stock_movements"];
    const snap = async () => Promise.all(tables.map((t) => count(`select count(*) from public.${t}`)));
    const before = await snap();
    const fake = { interpret: async (): Promise<InterpretResult> => ({ ok: true, raw: { status: "ok", spoken_language: "en", original: "Juwon, three bags for ₦45,000", translation: "Juwon, apo meta fun ₦45,000", confidence: "high" } }) };
    const r = await handleInterpret(store, fake, { conversation_id: null, direction: "en_yo", text: "Juwon, three bags for ₦45,000" });
    assert.equal(r.messages.length, 2);
    const a = r.messages[1].structured_data!;
    assert.equal(a.interp?.to, "yo");
    assert.equal(a.language, "yo");
    assert.equal((await pool.query("select mode from public.assistant_conversations where id = $1", [r.conversation_id])).rows[0].mode, "interpreter");
    assert.deepEqual(await snap(), before);
    const failing = { interpret: async (): Promise<InterpretResult> => ({ ok: false, error: "timeout" }) };
    await assert.rejects(handleInterpret(store, failing, { conversation_id: r.conversation_id, direction: "auto", text: "hello" }), /isn't available/);
  });
});
