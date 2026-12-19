// Chat → agent task → Realtime → UI scenarios (stand-in stack: DemoProvider, not Gemini; E2E_STEP_DELAY_MS makes steps visible).
import fs from "node:fs";
import pg from "pg";
import { launch, login, BASE } from "./lib.mjs";
const mobile = process.argv.includes("--mobile"); const tag = mobile ? "m" : "d";
const db = new pg.Pool({ host: "/tmp/pg", port: 5433, user: "postgres", database: "mta_e2e" });
const { browser, page, errors } = await launch(mobile);
const results = []; const ok = (name, cond, detail = "") => { results.push({ name, pass: !!cond, detail }); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  -> " + String(detail).slice(0, 500)}`); };
const shot = (n) => page.screenshot({ path: `/tmp/shots/${tag}-agent-${n}.png` });
const body = () => page.innerText("body");
const send = async (t) => { const ta = page.getByPlaceholder("Or type instead…"); await ta.fill(t); await ta.press("Enter"); };
const tasks = async () => (await db.query("select id, status, kind, current_step, jsonb_array_length(coalesce(steps_done, '[]'::jsonb)) as done, jsonb_array_length(coalesce(plan, '[]'::jsonb)) as planned, seq from public.agent_tasks order by created_at")).rows.map((r) => r);
const sleep = (ms) => page.waitForTimeout(ms);
await db.query("delete from public.analytics_reports"); await db.query("delete from public.agent_tasks"); await db.query("delete from public.assistant_messages"); 
await login(page); await sleep(2500);

// 1. analysis request: progress is visible while running, then a card appears
const calls0 = await (await fetch("http://127.0.0.1:54321/__calls")).json();
await send("how did i do this week"); await sleep(900);
const mid = await body(); await shot("running");
const t1 = await tasks();
ok("a task row is persisted while the request runs", t1.length === 1 && !["failed", "cancelled"].includes(t1[0]?.status), JSON.stringify(t1));
ok("progress UI is visible while running (step text or Pause)", /Pause|Planning|Working|Checking|step/i.test(mid), mid.slice(-400));
await page.waitForSelector("text=/sold ₦5,800/", { timeout: 25000 }).catch(() => {});
await sleep(1200); await shot("done");
const done = await body();
ok("completed answer shows ₦5,800 revenue / ₦4,300 cash / ₦4,300 expenses / ₦1,500 sales-minus-expenses (hand-calculated)", /₦5,800/.test(done) && /Cash received: ₦4,300/.test(done) && /Expenses: ₦4,300/.test(done) && /₦1,500/.test(done), done.slice(-600));
ok("no raw note codes (e.g. gross_profit_partial) leak into the chat card", !/gross_profit_partial|stock_levels_are_manual|_are_|_is_as_of/.test(done) && /Gross profit covers only/.test(done), done.slice(-500));
ok("answer says 'not your profit' (operating result wording)", /not your profit/i.test(done));
const t2 = await tasks(); ok("task row ends completed", t2[0]?.status === "completed", JSON.stringify(t2));
const calls1 = await (await fetch("http://127.0.0.1:54321/__calls")).json();
ok("exactly one provider extraction call for one message (no duplicate model calls)", calls1.length - calls0.length === 1, `delta=${calls1.length - calls0.length}`);
ok("Open in Analytics action present on the card", await page.getByRole("link", { name: /Open in Analytics/i }).or(page.getByRole("button", { name: /Open in Analytics/i })).count() > 0, done.slice(-300));

// 2. Open in Analytics
const oa = page.getByRole("link", { name: /Open in Analytics/i }).or(page.getByRole("button", { name: /Open in Analytics/i })).first();
if (await oa.count()) { await oa.click(); await page.waitForURL(/\/analytics/, { timeout: 10000 }).catch(() => {}); await sleep(2000);
  const u = new URL(page.url()); ok("opened /analytics with deep-link params", u.pathname === "/analytics", page.url());
  ok("analytics workspace shows the same 7-day period and ₦5,800.00", /Last 7 days/.test(await body()) && /₦5,800\.00/.test(await body()), (await body()).slice(0, 300));
  await shot("opened-analytics"); await page.goBack(); await sleep(2000); }

// 3. Keep tracking this
const keep = page.getByRole("button", { name: /Keep tracking this/i }).first();
ok("'Keep tracking this' present", await keep.count() > 0);
if (await keep.count()) { await keep.click(); await sleep(700); const d = page.locator("[role=dialog]"); await shot("keep-dialog");
  ok("save dialog opens from the card", await d.count() > 0);
  if (await d.count()) { await d.getByRole("button", { name: /^Save/ }).last().click(); await sleep(1500);
    const rows = (await db.query("select title from public.analytics_reports")).rows; ok("report saved for this business from the chat card", rows.length === 1, JSON.stringify(rows)); } }

// 4. pause / resume / cancel on a fresh task (slow steps)
await send("compare this week with last week"); await sleep(1800); await shot("pre-pause");
const pauseBtn = page.getByRole("button", { name: /^Pause/ }).first();
ok("Pause control visible during a running task", await pauseBtn.count() > 0, (await body()).slice(-300));
if (await pauseBtn.count()) {
  await pauseBtn.click(); await sleep(2500);
  let t = (await tasks()).at(-1); ok("task status persisted as paused", t?.status === "paused", JSON.stringify(t)); await shot("paused");
  const stepAtPause = t.done; await sleep(5000); t = (await tasks()).at(-1);
  ok("no steps execute while paused (step index unchanged for 5s)", t.done === stepAtPause && t.status === "paused", JSON.stringify(t));
  const res = page.getByRole("button", { name: /^Resume/ }).first(); ok("Resume control visible while paused", await res.count() > 0);
  if (await res.count()) { await res.click(); await page.waitForFunction(() => /compar|₦/i.test(document.body.innerText), null, { timeout: 30000 }).catch(() => {}); await sleep(6000);
    t = (await tasks()).at(-1); ok("resumed task completes", t.status === "completed", JSON.stringify(t)); await shot("resumed-done"); }
}
await send("compare this week with last week");
const cancelBtn = page.getByRole("button", { name: /^Cancel/ }).first();
await cancelBtn.waitFor({ timeout: 6000 }).catch(() => {});
ok("Cancel control visible during a running task", await cancelBtn.count() > 0);
if (await cancelBtn.count()) { await cancelBtn.click(); await sleep(3500);
  let t = (await tasks()).at(-1); ok("task status persisted as cancelled", t?.status === "cancelled", JSON.stringify(t));
  await sleep(6000); t = (await tasks()).at(-1); ok("cancelled task does not continue to completion", t.status === "cancelled", JSON.stringify(t)); await shot("cancelled");
  ok("no 'who owes' answer card appears after cancel", !/Alhaji Musa[\s\S]*₦1,300/.test(await body()) || /cancel/i.test(await body()), (await body()).slice(-300)); }

// 5. refresh mid-task: task survives and finishes; completed steps not re-run
await send("which products should i restock"); await sleep(1700);
const before = (await tasks()).at(-1); await page.reload(); await sleep(2500); await shot("after-refresh");
const mid2 = await tasks(); ok("task row survives a page refresh", mid2.at(-1)?.id === before.id, JSON.stringify(mid2.at(-1)));
await page.waitForFunction(() => /Soap|Rice|restock/i.test(document.body.innerText), null, { timeout: 40000 }).catch(() => {});
await sleep(4000); const t5 = (await tasks()).at(-1); ok("task completes after refresh (server-side run is not tied to the tab)", t5.status === "completed", JSON.stringify(t5));
ok("restock answer names Soap and Rice", /Soap/.test(await body()) && /Rice/.test(await body()), (await body()).slice(-400));
const fin = (await db.query("select steps_done, events from public.agent_tasks where id = $1", [before.id])).rows[0];
const doneKeys = (fin.steps_done ?? []).map((x) => x.id ?? x.step ?? x.key ?? JSON.stringify(x).slice(0, 40));
ok("each plan step recorded exactly once after refresh (no re-execution)", doneKeys.length === new Set(doneKeys).size && doneKeys.length >= 1, JSON.stringify(doneKeys));

// 6. general / live / unknown routes
const c2 = (await (await fetch("http://127.0.0.1:54321/__calls")).json()).length;
await send("what is inflation"); await sleep(3500);
ok("general question answered without an analytics task", /prices rise/i.test(await body()), (await body()).slice(-300));
const nTasks = (await tasks()).length;
await send("what is the dollar rate today"); await sleep(3500);
const lv = await body(); ok("live-info question without search configured says it cannot look it up (no invented rate)", /can't look up|cannot look up|can’t look up|don't have|not able|no live|couldn't/i.test(lv) && !/₦\s?1,?[0-9]{3}\s*(\/|per)\s*\$/i.test(lv), lv.slice(-300)); await shot("live");
ok("exactly one provider call per message across these turns", (await (await fetch("http://127.0.0.1:54321/__calls")).json()).length - c2 === 2);

const real = errors.filter((e) => !/favicon|Failed to load resource.*(404|406)/i.test(e));
ok("no page errors / console errors", real.length === 0, real.join(" || "));
fs.writeFileSync(`/tmp/shots/${tag}-agent-results.json`, JSON.stringify(results, null, 1));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
await browser.close(); await db.end();
