// Live information (Prototype 1.2): off by default, honest when off or failing, sources shown when on.
// The provider is scripted: these tests prove the wiring and the honesty rules, not the quality of Google Search.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { handleMessage } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { groundingSources } from "../../supabase/functions/_shared/muyiwa/gemini.ts";
import { validateExtraction } from "../../supabase/functions/_shared/muyiwa/schema.ts";
import type { IntentProvider, SearchRequest, SearchResult } from "../../supabase/functions/_shared/muyiwa/types.ts";
import { fullExtraction } from "./fixtures.ts";
import { createTrader, dbAvailable, freshDatabase, PgStore, ScriptedProvider } from "./harness.ts";

const skip = !dbAvailable && "PGHOST not set";
let pool: pg.Pool;
let n = 0;

class Searcher extends ScriptedProvider implements IntentProvider {
  searches: SearchRequest[] = [];
  next: SearchResult = { ok: true, text: "The official rate is about 1,500 naira to a dollar.", sources: [{ title: "CBN", url: "https://www.cbn.gov.ng/rates" }] };
  async search(req: SearchRequest): Promise<SearchResult> {
    this.searches.push(req);
    return this.next;
  }
}

before(async () => {
  if (!dbAvailable) return;
  pool = await freshDatabase("mta_live");
});
after(async () => pool?.end());

async function trader() {
  const user = `eeeeeeee-2222-4000-8000-${String(++n).padStart(12, "0")}`;
  const biz = await createTrader(pool, user, `Live ${n}`);
  return new PgStore(pool, biz, user);
}
const ask = (store: PgStore, p: IntentProvider, liveInfo?: boolean) =>
  handleMessage(store, p, { action: "message", text: "what is the dollar rate today?", conversation_id: null }, { liveInfo });

test("schema: `live` is kept only for a general question", () => {
  assert.equal(validateExtraction({ ...fullExtraction({ intent: "general", answer: "x" }), live: true }).live, true);
  assert.equal(validateExtraction({ ...fullExtraction({ intent: "daily_summary" }), live: true }).live, false);
  assert.equal(validateExtraction(fullExtraction({ intent: "general", answer: "x" })).live, false);
});

test("grounding sources: https only, deduplicated, capped, title falls back to the host", () => {
  const chunk = (uri: string, title?: string) => ({ web: { uri, title } });
  const chunks = [chunk("https://a.com/x", "A"), chunk("http://evil.com"), chunk("https://a.com/x", "A again"), chunk("https://b.com/y"), chunk("javascript:alert(1)"), ...[1, 2, 3, 4, 5].map((k) => chunk(`https://s${k}.com`))];
  const res = { candidates: [{ groundingMetadata: { groundingChunks: chunks } }] };
  const s = groundingSources(res);
  assert.equal(s.length, 5);
  assert.deepEqual(s.slice(0, 2), [{ title: "A", url: "https://a.com/x" }, { title: "b.com", url: "https://b.com/y" }]);
  assert.ok(s.every((x) => x.url.startsWith("https://")));
  assert.deepEqual(groundingSources({}), []);
});

test("off by default: Muyiwa says it cannot check, searches nothing and invents no number", { skip }, async () => {
  const store = await trader();
  const p = new Searcher();
  p.push(fullExtraction({ intent: "general", live: true, answer: null }));
  const res = await ask(store, p);
  const msg = res.messages.at(-1)!;
  assert.equal(p.searches.length, 0);
  assert.equal(msg.structured_data?.type, "info");
  assert.match(msg.content, /can't look up current information/);
  assert.doesNotMatch(msg.content, /\d{3,}/);
});

test("on: the answer is labelled with its sources and the time it was retrieved", { skip }, async () => {
  const store = await trader();
  const p = new Searcher();
  p.push(fullExtraction({ intent: "general", live: true, answer: null }));
  const res = await ask(store, p, true);
  const msg = res.messages.at(-1)!;
  assert.equal(p.searches.length, 1);
  assert.equal(p.searches[0].question, "what is the dollar rate today?");
  const card = msg.structured_data?.card;
  assert.equal(card?.type, "live");
  if (card?.type === "live") {
    assert.deepEqual(card.sources, [{ title: "CBN", url: "https://www.cbn.gov.ng/rates" }]);
    assert.ok(Math.abs(Date.now() - Date.parse(card.retrieved_at)) < 60_000);
  }
  assert.equal(msg.structured_data?.general, true, "still marked as not from the trader's records");
});

test("on but the search fails: an honest failure, never a guessed number", { skip }, async () => {
  const store = await trader();
  const p = new Searcher();
  p.next = { ok: false, error: "timeout" };
  p.push(fullExtraction({ intent: "general", live: true, answer: "It is about 1,000 naira." }));
  const res = await ask(store, p, true);
  const msg = res.messages.at(-1)!;
  assert.equal(msg.structured_data?.type, "error");
  assert.doesNotMatch(msg.content, /1,000/, "the model's own guess is never used as a live answer");
});

test("on but the provider cannot search: treated as off", { skip }, async () => {
  const store = await trader();
  const p = new ScriptedProvider();
  p.push(fullExtraction({ intent: "general", live: true, answer: null }));
  const res = await ask(store, p, true);
  assert.match(res.messages.at(-1)!.content, /can't look up current information/);
});

test("a normal general question does not search even when live information is on", { skip }, async () => {
  const store = await trader();
  const p = new Searcher();
  p.push(fullExtraction({ intent: "general", live: false, answer: "Count your cash at the same time each day." }));
  const res = await ask(store, p, true);
  assert.equal(p.searches.length, 0);
  assert.match(res.messages.at(-1)!.content, /Count your cash/);
});
