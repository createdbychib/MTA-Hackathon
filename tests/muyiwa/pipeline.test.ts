// Language pipeline: each fixture's expected extraction goes through the real
// engine, planner and PostgreSQL functions. This verifies MTA's handling of
// English/Pidgin/Yoruba requests — NOT the model's understanding (see
// scripts/muyiwa-eval.ts for that, which needs a real GEMINI_API_KEY).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { handleMessage } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { asUser, createTrader, dbAvailable, establishLanguage, freshDatabase, PgStore, ScriptedProvider } from "./harness.ts";
import { fullExtraction, LANGUAGE_CASES } from "./fixtures.ts";

const USER = "aaaaaaaa-1111-4000-8000-00000000000a";
let pool: pg.Pool;
let store: PgStore;

before(async () => {
  if (!dbAvailable) return;
  pool = await freshDatabase("mta_muyiwa_pipeline");
  const biz = await createTrader(pool, USER, "Ade Provisions");
  await asUser(pool, USER, async (c) => {
    for (const name of ["Mama Tunde", "Iya Bisi", "Oga Emeka", "Oga Musa"]) {
      await c.query("insert into public.customers (business_id, name) values ($1, $2)", [biz, name]);
    }
    // Mama Tunde: one open sale, ₦50,000 total, ₦20,000 paid → owes ₦30,000.
    await c.query(
      `select public.record_sale($1, gen_random_uuid(), '[{"description":"Provisions","quantity":1,"unit_price_kobo":5000000}]', 2000000,
        (select id from public.customers where name = 'Mama Tunde'))`,
      [biz],
    );
  });
  store = new PgStore(pool, biz, USER);
});
after(async () => pool?.end());

for (const c of LANGUAGE_CASES) {
  test(`${c.lang} · ${c.id}: "${c.message}"`, { skip: !dbAvailable && "PGHOST not set" }, async () => {
    const provider = new ScriptedProvider().push(fullExtraction(c.expected));
    const before = Number((await pool.query("select count(*) from public.transactions")).rows[0].count);
    // A trader who talks to Muyiwa in this language (mixed-language traders: English).
    await establishLanguage(store, c.lang === "mixed" ? "en" : c.lang);
    const res = await handleMessage(store, provider, { action: "message", conversation_id: null, text: c.message });
    const data = res.messages[1].structured_data!;
    const o = c.outcome;

    assert.equal(data.type, o.type, `${c.id}: expected ${o.type}, got ${data.type}: ${res.messages[1].content}`);
    if (o.type === "proposal") {
      assert.equal(data.card?.type, "proposal");
      const card = data.card as Extract<typeof data.card, { type: "proposal" }>;
      const p = card.preview as Record<string, number | string | null>;
      assert.equal(card.kind, o.kind);
      if (o.kind === "sale") {
        assert.equal(p.total_amount_kobo, o.total_kobo, "total from database");
        assert.equal(p.amount_paid_kobo, o.paid_kobo, "paid");
        assert.equal(p.outstanding_kobo, o.outstanding_kobo, "outstanding from database");
        if (o.customer !== undefined) assert.equal(p.customer_name, o.customer);
      } else if (o.kind === "expense") {
        assert.equal(p.amount_kobo, o.amount_kobo);
        assert.equal(p.category, o.category);
      } else {
        assert.equal(p.amount_kobo, o.amount_kobo);
        assert.equal(p.outstanding_after_kobo, o.after_kobo);
      }
    } else if (o.type === "answer") {
      assert.equal(data.card?.type, o.card);
      if (o.outstanding_kobo !== undefined && data.card?.type === "balance") assert.equal(data.card.outstanding_kobo, o.outstanding_kobo);
    } else {
      assert.equal(data.draft?.awaiting?.field, o.awaiting);
    }
    // Reply language is the trader's established conversation language (mixed → English).
    assert.equal(data.language, c.lang === "mixed" ? "en" : c.lang);
    // Nothing is ever written to the ledger without confirmation.
    assert.equal(Number((await pool.query("select count(*) from public.transactions")).rows[0].count), before, "no ledger write before confirmation");
    // Keep the per-minute rate limiter out of this suite (it has its own test).
    await pool.query("update public.assistant_messages set created_at = created_at - interval '10 minutes'");
    if (c.id === "yo-number-words") {
      const card = data.card as Extract<typeof data.card, { type: "proposal" }>;
      assert.equal(card.notes.length, 2, "amounts said in Yoruba words are flagged on the card");
    }
  });
}
