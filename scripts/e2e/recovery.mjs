// An abandoned task (worker died, lease lapsed) must not spin forever: the UI says so and Resume recovers it safely.
import pg from "pg";
import { launch, login } from "./lib.mjs";
const db = new pg.Pool({ host: "/tmp/pg", port: 5433, user: "postgres", database: "mta_e2e" });
const results = []; const ok = (n, c, d = "") => { results.push({ name: n, pass: !!c, detail: d }); console.log(`${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  -> " + String(d).slice(0, 400)}`); };
const mobile = process.argv.includes("--mobile"); const tag = mobile ? "m" : "d";
// Build one clean abandoned task from a real analysis: start it through the app's own path, then kill its worker.
const biz = (await db.query("select business_id b, user_id u from business_members m join auth.users x on x.id=m.user_id where x.email='chib@e2e.test'")).rows[0];
await db.query("delete from agent_tasks where user_id=$1", [biz.u]);
const { browser, page } = await launch(mobile); await login(page); await page.waitForTimeout(2500);
const ta = page.getByPlaceholder("Or type instead…");
// 1. let a real analysis finish, so its row has a real kind, params, plan and conversation
await ta.fill("compare this week with last week"); await ta.press("Enter");
for (let i = 0; i < 40; i++) { if ((await db.query("select 1 from agent_tasks where user_id=$1 and status='completed'", [biz.u])).rowCount) break; await page.waitForTimeout(1000); }
await page.waitForTimeout(800);
const real = (await db.query("select id from agent_tasks where user_id=$1 and status='completed' order by created_at desc limit 1", [biz.u])).rows[0];
// 2. rewind the row to what a killed worker leaves behind: mid-run, one step recorded or none, lease lapsed, long untouched
// FIXTURE ONLY: a real crash never moves a finished task backwards, so the database (migration 15's transition guard) refuses
// this rewind. The fixture steps around the guard, in one transaction, to build the state a killed worker leaves behind.
const rewind = async (set) => { const c = await db.connect(); try { await c.query("begin"); await c.query("alter table public.agent_tasks disable trigger agent_tasks_guard"); await c.query(`update agent_tasks set ${set} where id=$1`, [real.id]); await c.query("alter table public.agent_tasks enable trigger agent_tasks_guard"); await c.query("commit"); } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); } };
await rewind("status='retrieving', current_step='overview', steps_done='[]'::jsonb, results='{}'::jsonb, completed_at=null, control='none', worker_id=null, lease_until=now()-interval '2 minutes', updated_at=now()-interval '3 minutes'");
const row = (await db.query("select id, status, jsonb_array_length(steps_done) done from agent_tasks where id=$1", [real.id])).rows[0];
console.log("   frozen task:", JSON.stringify(row));
await page.evaluate(() => { document.body.dataset.before = "1"; });
await page.waitForTimeout(500); await page.reload(); await page.waitForTimeout(3500);
const txt = await page.innerText("body"); await page.screenshot({ path: `/tmp/shots/${tag}-recovery-interrupted.png` });
ok("after reload an abandoned task is labelled interrupted (not an endless spinner)", /stopped before it finished/i.test(txt), txt.slice(-400));
ok("Resume is offered and Pause is not", await page.getByRole("button", { name: /^Resume/ }).count() > 0 && await page.getByRole("button", { name: /^Pause/ }).count() === 0);
ok("Cancel remains available", await page.getByRole("button", { name: /^Cancel/ }).count() > 0);
await page.getByRole("button", { name: /^Resume/ }).first().click();
await page.waitForFunction(() => /compar|₦/i.test(document.body.innerText) && !/stopped before it finished/.test(document.body.innerText), null, { timeout: 40000 }).catch(() => {});
await page.waitForTimeout(3000);
const after = (await db.query("select status, jsonb_array_length(steps_done) done, events from agent_tasks where id=$1", [row.id])).rows[0];
ok("resumed task completes", after.status === "completed", JSON.stringify({ s: after.status, d: after.done }));
ok("the event log records the takeover as 'recovered'", JSON.stringify(after.events).includes("recovered"), JSON.stringify(after.events).slice(0, 300));
const ids = (await db.query("select jsonb_path_query_array(steps_done, '$[*].id') ids from agent_tasks where id=$1", [row.id])).rows[0].ids;
ok("each step recorded once after recovery (no double execution)", new Set(ids).size === ids.length && ids.length >= 2, JSON.stringify(ids));
const led = (await db.query("select (select count(*) from transactions where business_id=$1)::int t, (select count(*) from expenses where business_id=$1)::int e, (select count(*) from repayments where business_id=$1)::int r", [biz.b])).rows[0];
ok("ledger unchanged by crash and recovery (7 / 4 / 3)", led.t === 7 && led.e === 4 && led.r === 3, JSON.stringify(led));
const body = await page.innerText("body"); await page.screenshot({ path: `/tmp/shots/${tag}-recovery-done.png` });
ok("the interrupted panel is gone once it finishes", !/stopped before it finished/.test(body));
// cancel path for an interrupted task whose pending cancel request was lost with the worker
await rewind("status='executing', current_step='overview', steps_done='[]'::jsonb, results='{}'::jsonb, completed_at=null, control='cancel', worker_id=null, lease_until=now()-interval '2 minutes', updated_at=now()-interval '3 minutes'");
await page.reload(); await page.waitForTimeout(3500);
const cb = page.getByRole("button", { name: /^Cancel/ }).first(); ok("with a lost cancel request, Cancel is still enabled on an interrupted task", await cb.isEnabled());
await cb.click(); await page.waitForTimeout(2500);
const st = (await db.query("select status from agent_tasks where id=$1", [real.id])).rows[0].status; ok("cancelling an interrupted task takes effect immediately", st === "cancelled", st);
// Resume racing a pending cancel (migration 15): the worker died with a cancel request pending; Resume must not discard it.
await rewind("status='executing', current_step='overview', steps_done='[]'::jsonb, results='{}'::jsonb, completed_at=null, control='cancel', worker_id=null, lease_until=now()-interval '2 minutes', updated_at=now()-interval '3 minutes'");
const calls0 = (await db.query("select jsonb_array_length(steps_done) n from agent_tasks where id=$1", [real.id])).rows[0].n;
await page.reload(); await page.waitForTimeout(3500);
await page.getByRole("button", { name: /^Resume/ }).first().click(); await page.waitForTimeout(4000);
const rr = (await db.query("select status, control, worker_id, jsonb_array_length(steps_done) n from agent_tasks where id=$1", [real.id])).rows[0];
ok("Resume on an interrupted task with a pending cancel cancels it instead of running it", rr.status === "cancelled" && rr.control === "none" && rr.worker_id === null && rr.n === calls0, JSON.stringify(rr));
const ledAfter = (await db.query("select (select count(*) from transactions where business_id=$1)::int t, (select count(*) from expenses where business_id=$1)::int e, (select count(*) from repayments where business_id=$1)::int r", [biz.b])).rows[0];
ok("...and the ledger is still unchanged (7 / 4 / 3)", ledAfter.t === 7 && ledAfter.e === 4 && ledAfter.r === 3, JSON.stringify(ledAfter));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
await browser.close(); await db.end();
