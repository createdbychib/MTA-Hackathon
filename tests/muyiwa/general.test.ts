// General intelligence: questions that aren't about the shop's records are
// answered from the SAME model call (no extra request), marked as general
// knowledge, never touch the database, and never stand in for business figures.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { handleMessage } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { buildUserPrompt, SYSTEM_PROMPT } from "../../supabase/functions/_shared/muyiwa/prompt.ts";
import { ExtractionError, MAX_ANSWER_CHARS, validateExtraction, EXTRACTION_JSON_SCHEMA } from "../../supabase/functions/_shared/muyiwa/schema.ts";
import { fullExtraction } from "./fixtures.ts";
import { asUser, createTrader, dbAvailable, establishLanguage, freshDatabase, PgStore, ScriptedProvider } from "./harness.ts";

const skip = !dbAvailable && "PGHOST not set";
let pool: pg.Pool;
let n = 0;
async function trader(lang: "en" | "pcm" | "yo" | null = "en") {
  const user = `dddddddd-1111-4000-8000-${String(++n).padStart(12, "0")}`;
  const biz = await createTrader(pool, user, `General ${n}`);
  await asUser(pool, user, (c) => c.query("insert into public.customers (business_id, name) values ($1, 'Mama Tunde')", [biz]));
  const store = new PgStore(pool, biz, user);
  if (lang) await establishLanguage(store, lang);
  return store;
}
const general = (answer: string | null, language: "en" | "pcm" | "yo" | "mixed" = "en") => fullExtraction({ intent: "general", language, answer });
async function ops(store: PgStore) {
  return asUser(pool, store.userId, async (c) => Number((await c.query("select count(*) from public.assistant_pending_operations")).rows[0].count));
}

before(async () => {
  if (dbAvailable) pool = await freshDatabase("mta_general");
});
after(async () => pool?.end());
beforeEach(async () => {
  if (dbAvailable) await pool.query("update public.assistant_messages set created_at = created_at - interval '10 minutes'");
});

test("schema and validator: `answer` exists, is bounded, and is kept only for general questions", () => {
  assert.ok((EXTRACTION_JSON_SCHEMA.required as readonly string[]).includes("answer"));
  assert.equal(validateExtraction({ ...general("Keep a small notebook."), intent: "general" }).answer, "Keep a small notebook.");
  // An answer attached to a record intent is ignored: figures come from the database only.
  assert.equal(validateExtraction({ ...fullExtraction({ intent: "customer_balance", customer_name: "Mama Tunde" }), answer: "She owes 20k" }).answer, null);
  assert.throws(() => validateExtraction({ ...general("x".repeat(MAX_ANSWER_CHARS + 1)) }), ExtractionError);
});

test("prompt: general intent, honest about live data, never business figures, reply language passed", () => {
  assert.match(SYSTEM_PROMPT, /general: a general question/);
  assert.match(SYSTEM_PROMPT, /no live information yourself \(weather/);
  assert.match(SYSTEM_PROMPT, /set "live" to true and leave "answer" empty/);
  assert.match(SYSTEM_PROMPT, /NEVER state or guess anything about THIS trader's sales/);
  const p = buildUserPrompt({ message: "wetin be inflation", history: [], draft: null, today: "2026-12-17", replyLanguage: "pcm" });
  assert.match(p, /Reply language \(for "answer" only\): Nigerian Pidgin/);
});

test("a general question is answered in one call, marked general, nothing prepared", { skip }, async () => {
  const store = await trader("en");
  const p = new ScriptedProvider().push(general("Inflation means prices go up over time, so the same money buys less."));
  const res = await handleMessage(store, p, { action: "message", conversation_id: null, text: "what is inflation?" });
  const reply = res.messages.at(-1)!;
  assert.equal(p.calls.length, 1, "same single model call");
  assert.equal(p.calls[0].replyLanguage, "en");
  assert.equal(reply.content, "Inflation means prices go up over time, so the same money buys less.");
  assert.equal(reply.structured_data?.type, "answer");
  assert.equal(reply.structured_data?.general, true);
  assert.equal(await ops(store), 0);
  assert.equal(store.rpcCalls.length, 0, "no business data read");
});

test("the model is told the conversation language (Pidgin conversation)", { skip }, async () => {
  const store = await trader("pcm");
  const p = new ScriptedProvider().push(general("Inflation na when price dey go up, so your money no fit buy like before.", "en"));
  const res = await handleMessage(store, p, { action: "message", conversation_id: null, text: "what is inflation" });
  assert.equal(p.calls[0].replyLanguage, "pcm");
  assert.equal(res.messages.at(-1)!.structured_data?.language, "pcm");
});

test("no answer from the model → an honest 'not sure', not an invention", { skip }, async () => {
  const store = await trader("en");
  const res = await handleMessage(store, new ScriptedProvider().push(general(null)), { action: "message", conversation_id: null, text: "what is the meaning of life" });
  assert.match(res.messages.at(-1)!.content, /not sure/);
});

test("a side question while Muyiwa waits for an answer keeps the open request", { skip }, async () => {
  const store = await trader("en");
  // 1. Sale with no total → Muyiwa asks for the total.
  const p1 = new ScriptedProvider().push(fullExtraction({ intent: "record_sale", customer_name: "Mama Tunde", items: [{ description: "rice", quantity: 2, unit: "bag", unit_price: null }] }));
  const r1 = await handleMessage(store, p1, { action: "message", conversation_id: null, text: "Mama Tunde bought 2 bags of rice" });
  const conv = r1.conversation_id;
  assert.equal(r1.messages.at(-1)!.structured_data?.draft?.awaiting?.field, "total");
  // 2. A general question in between.
  const r2 = await handleMessage(store, new ScriptedProvider().push(general("Count it at the end of each day.")), { action: "message", conversation_id: conv, text: "how often should I count my stock?" });
  const d2 = r2.messages.at(-1)!.structured_data!;
  assert.equal(d2.general, true);
  assert.equal(d2.draft?.awaiting?.field, "total", "the open question survives");
  // 3. "50k" still completes the sale (deterministic, no model call).
  const p3 = new ScriptedProvider();
  const r3 = await handleMessage(store, p3, { action: "message", conversation_id: conv, text: "50k" });
  assert.equal(p3.calls.length, 0);
  const d3 = r3.messages.at(-1)!.structured_data!;
  assert.ok(d3.type === "proposal" || d3.type === "clarification", `got ${d3.type}`);
});

test("custom assistant name appears in general answers too", { skip }, async () => {
  const store = await trader("en");
  await pool.query("insert into public.user_preferences (user_id, assistant_name) values ($1, 'Adaeze') on conflict (user_id) do update set assistant_name = 'Adaeze'", [store.userId]);
  const res = await handleMessage(store, new ScriptedProvider().push(general("I'm Muyiwa, your shop assistant.")), { action: "message", conversation_id: null, text: "who are you really" });
  assert.equal(res.messages.at(-1)!.content, "I'm Adaeze, your shop assistant.");
});
