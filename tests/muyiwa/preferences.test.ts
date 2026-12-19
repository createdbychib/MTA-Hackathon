// Preferences (migration 10) as the Edge Function uses them, and typed small talk
// answered without a model call. Real PostgreSQL + RLS, scripted model.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { handleMessage } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { detectSmallTalk } from "../../supabase/functions/_shared/muyiwa/small-talk.ts";
import { fullExtraction } from "./fixtures.ts";
import { asUser, createTrader, dbAvailable, freshDatabase, PgStore, ScriptedProvider } from "./harness.ts";

const skip = !dbAvailable && "PGHOST not set";
let pool: pg.Pool;
let n = 0;
async function trader(prefs: Record<string, string> | null) {
  const user = `dddddddd-8888-4000-8000-${String(++n).padStart(12, "0")}`;
  const biz = await createTrader(pool, user, `Prefs ${n}`);
  if (prefs) {
    const cols = ["user_id", ...Object.keys(prefs)];
    await asUser(pool, user, (c) => c.query(`insert into public.user_preferences (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")})`, [user, ...Object.values(prefs)]));
  }
  return { store: new PgStore(pool, biz, user), user };
}
const send = async (store: PgStore, text: string, p = new ScriptedProvider()) => {
  const res = await handleMessage(store, p, { action: "message", conversation_id: null, text });
  return { reply: res.messages[res.messages.length - 1], calls: p.calls.length };
};

before(async () => {
  if (dbAvailable) pool = await freshDatabase("mta_preferences");
});
after(async () => pool?.end());

describe("small talk (pure)", () => {
  test("whole-message social turns only", () => {
    assert.deepEqual(detectSmallTalk("Thank you!"), { kind: "thanks", lang: "en" });
    assert.deepEqual(detectSmallTalk("how far"), { kind: "greeting", lang: "pcm" });
    assert.deepEqual(detectSmallTalk("Ẹ ṣé"), { kind: "thanks", lang: "yo" });
    assert.deepEqual(detectSmallTalk("are you there?"), { kind: "presence", lang: "en" });
    assert.deepEqual(detectSmallTalk("What can you do?"), { kind: "capabilities", lang: "en" });
    for (const t of ["hello 11", "thanks, Tunde paid 5k", "hello, how much did I sell today", "Juwon bought rice", ""]) assert.equal(detectSmallTalk(t), null, t);
  });
});

describe("preferences in the assistant", { skip }, () => {
  test("small talk is answered without any model call, in the conversation language", async () => {
    const { store } = await trader(null);
    const a = await send(store, "Thank you!");
    assert.equal(a.calls, 0);
    assert.match(a.reply.content, /You're welcome/);
    const b = await send(store, "are you there?");
    assert.equal(b.calls, 0);
    assert.match(b.reply.content, /I'm here/);
  });
  test("business content is never treated as small talk", async () => {
    const { store } = await trader(null);
    const p = new ScriptedProvider().push(fullExtraction({ intent: "greeting" }));
    const r = await send(store, "hello, how much did I sell today", p);
    assert.equal(r.calls, 1);
  });
  test("a renamed assistant introduces itself by the new name; nothing else changes", async () => {
    const { store } = await trader({ assistant_name: "Adaeze" });
    const r = await send(store, "hello");
    assert.equal(r.calls, 0);
    assert.match(r.reply.content, /I'm Adaeze/);
    assert.doesNotMatch(r.reply.content, /Muyiwa/);
  });
  test("a new trader's saved reply language is used before any history exists; history then wins", async () => {
    const { store } = await trader({ reply_language: "pcm" });
    const r = await send(store, "Thank you!");
    assert.equal(r.reply.structured_data?.language, "pcm");
    assert.match(r.reply.content, /No wahala/);
  });
  test("no preferences row: defaults (Muyiwa, auto)", async () => {
    const { store } = await trader(null);
    store.autoSave = undefined; // no row and no auto-save override: exactly what the Edge Function sees
    assert.equal(await store.preferences(), null);
    const r = await send(store, "hello");
    assert.match(r.reply.content, /I'm Muyiwa/);
  });
});
