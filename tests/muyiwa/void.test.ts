// Prototype 1.6: "remove the expense I just made" — a safe removal (reversal) through the same prepare → confirm path.
// Runs on real PostgreSQL. Nothing is deleted; ambiguous wording asks which record; a question never removes anything.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { handleMessage } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { autoSaveDecision } from "../../supabase/functions/_shared/muyiwa/autosave.ts";
import { fullExtraction, type Expected } from "./fixtures.ts";
import { asUser, createTrader, dbAvailable, freshDatabase, PgStore, ScriptedProvider } from "./harness.ts";

const U = "dddddddd-6666-4000-8000-00000000000d";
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
const expense = (desc: string, naira: number) => ext({ intent: "record_expense", amount: m(naira, String(naira)), expense_category: "other", expense_description: desc });

before(async () => {
  if (!dbAvailable) return;
  pool = await freshDatabase("mta_void");
  biz = await createTrader(pool, U, "Ade Provisions");
  store = new PgStore(pool, biz, U);
});
after(async () => pool?.end());
beforeEach(async () => {
  if (!dbAvailable) return;
  store.autoSave = true;
  await pool.query("update public.assistant_messages set created_at = created_at - interval '10 minutes'");
});

describe("auto-save wording (pure)", () => {
  const base = { kind: "void" as const, preview: { amount_kobo: 120000 }, notes: [] as string[], prefEnabled: undefined as boolean | undefined };
  test("a polite instruction that names an action is an instruction; a bare ability question is not", () => {
    assert.equal(autoSaveDecision({ ...base, words: "Oh can you remove the expense? I think I made an error" }).save, true);
    assert.equal(autoSaveDecision({ ...base, words: "Could you please record it" }).save, true);
    assert.equal(autoSaveDecision({ ...base, words: "Can you speak Yoruba?" }).save, false);
    assert.equal(autoSaveDecision({ ...base, words: "Should I remove it?" }).save, false);
    assert.equal(autoSaveDecision({ ...base, words: "What happens if I remove it?" }).save, false);
  });
});

describe("removing a saved record on real PostgreSQL", { skip }, () => {
  test("'remove the expense I just made' reverses it: the row stays, marked removed, and the summary changes", async () => {
    const t1 = await say(new ScriptedProvider().push(expense("noodles", 1200)), "I spent 1200 on noodles");
    assert.equal(t1.reply.structured_data!.type, "result");
    assert.equal(await count("select count(*) from public.expenses where status = 'confirmed'"), 1);
    const p = new ScriptedProvider().push(ext({ intent: "void_record", record_kind: "expense" }));
    const t2 = await say(p, "Oh can you remove the expense? I think I made an error", t1.conv);
    const d = t2.reply.structured_data!;
    assert.equal(d.type, "result", t2.reply.content);
    assert.equal(d.autosaved, true);
    assert.match(t2.reply.content, /removed/i);
    assert.equal(await count("select count(*) from public.expenses where status = 'reversed'"), 1);
    assert.equal(await count("select count(*) from public.expenses"), 1, "nothing was deleted");
  });

  test("naming what it was for finds the right record; two matches ask which instead of guessing", async () => {
    await say(new ScriptedProvider().push(expense("transport to market", 2000)), "spent 2000 on transport to market");
    await say(new ScriptedProvider().push(expense("rice from supplier", 50000)), "spent 50000 on rice from supplier");
    const t1 = await say(new ScriptedProvider().push(ext({ intent: "void_record", record_kind: "expense", expense_description: "rice" })), "remove the rice expense");
    assert.equal(t1.reply.structured_data!.type, "result", t1.reply.content);
    assert.equal(await count("select count(*) from public.expenses where status = 'confirmed' and description ilike '%transport%'"), 1, "the other expense is untouched");
    // two similar records → a question, nothing removed
    await say(new ScriptedProvider().push(expense("okada", 500)), "spent 500 on okada");
    await say(new ScriptedProvider().push(expense("okada", 700)), "spent 700 on okada");
    const before = await count("select count(*) from public.expenses where status = 'confirmed'");
    const t2 = await say(new ScriptedProvider().push(ext({ intent: "void_record", record_kind: "expense", expense_description: "okada" })), "remove the okada expense");
    const d2 = t2.reply.structured_data!;
    assert.equal(d2.type, "clarification");
    assert.equal(await count("select count(*) from public.expenses where status = 'confirmed'"), before, "asking removes nothing");
    // answering with the number picks one
    const t3 = await say(new ScriptedProvider(), "1", t2.conv);
    assert.equal(t3.reply.structured_data!.type, "result", t3.reply.content);
    assert.equal(await count("select count(*) from public.expenses where status = 'confirmed'"), before - 1);
  });

  test("a vague 'remove that' (no kind, nothing named) is shown first, never removed unseen", async () => {
    const before = await count("select count(*) from public.expenses where status = 'confirmed'");
    const t = await say(new ScriptedProvider().push(ext({ intent: "void_record" })), "remove that");
    const d = t.reply.structured_data!;
    assert.equal(d.type, "proposal", "an unspecific target is shown first, not removed");
    assert.equal(await count("select count(*) from public.expenses where status = 'confirmed'"), before);
    assert.ok(d.card && d.card.type === "proposal" && d.card.notes.length > 0);
  });

  test("a QUESTION about removing never removes anything", async () => {
    const before = await count("select count(*) from public.expenses where status = 'confirmed'");
    const t = await say(new ScriptedProvider().push(ext({ intent: "general", answer: "You can say remove the expense and I will take it out of your records." })), "How do I remove an expense?");
    assert.notEqual(t.reply.structured_data!.type, "result");
    assert.equal(await count("select count(*) from public.expenses where status = 'confirmed'"), before);
  });

  test("a sale that has a repayment is refused with the real reason, nothing is removed", async () => {
    await asUser(pool, U, (c) => c.query("insert into public.customers (business_id, name) values ($1, 'Bisi')", [biz]));
    await asUser(pool, U, async (c) => {
      const sale = await c.query(`select public.record_sale($1, gen_random_uuid(), '[{"description":"Beans","quantity":2,"unit_price_kobo":500000}]', 100000, (select id from public.customers where name = 'Bisi')) as r`, [biz]);
      await c.query("select public.record_repayment($1, gen_random_uuid(), $2::uuid, 50000, null, null, null)", [biz, sale.rows[0].r.transaction_id]);
    });
    const t = await say(new ScriptedProvider().push(ext({ intent: "void_record", record_kind: "sale", customer_name: "Bisi" })), "remove Bisi's sale");
    assert.notEqual(t.reply.structured_data!.type, "result");
    assert.match(t.reply.content, /repayment/i);
    assert.equal(await count("select count(*) from public.transactions where status = 'reversed'"), 0);
  });
});
