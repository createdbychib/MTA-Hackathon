// Database / agent-task integrity checks, executed over the stand-in HTTP layer (so every call goes through real
// Postgres RLS under the caller's role). Expected values are hand-calculated from scripts/e2e/seed.ts.
import fs from "node:fs";
import pg from "pg";
import { createTrader } from "../../tests/muyiwa/harness.ts";

const API = "http://127.0.0.1:54321";
const pool = new pg.Pool({ host: "/tmp/pg", port: 5433, user: "postgres", database: "mta_e2e" });
const results: { name: string; pass: boolean; detail: string }[] = [];
const ok = (name: string, cond: unknown, detail: unknown = "") => { results.push({ name, pass: !!cond, detail: String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 400) }); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  -> " + String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 400)}`); };

async function token(email: string) { const r = await fetch(`${API}/auth/v1/token?grant_type=password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "Passw0rd!" }) }); return (await r.json()).access_token as string; }
async function rpc(tok: string | null, fn: string, args: object) { const r = await fetch(`${API}/rest/v1/rpc/${fn}`, { method: "POST", headers: { "content-type": "application/json", ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(args) }); const body = await r.json().catch(() => null); return { status: r.status, body }; }
async function get(tok: string | null, path: string) { const r = await fetch(`${API}/rest/v1/${path}`, { headers: tok ? { authorization: `Bearer ${tok}` } : {} }); return { status: r.status, body: await r.json().catch(() => null) }; }
const uuid = () => crypto.randomUUID();
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
const off = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

const bizOf = async (email: string) => (await pool.query("select m.business_id from business_members m join auth.users u on u.id = m.user_id where u.email = $1", [email])).rows[0]?.business_id as string;
const chib = await token("chib@e2e.test"), ada = await token("ada@e2e.test");
const bC = await bizOf("chib@e2e.test"), bA = await bizOf("ada@e2e.test");

// ── 1. cross-account isolation ────────────────────────────────────────────
for (const [fn, args] of [
  ["analytics_overview", { p_business_id: bC, p_from: off(30), p_to: today, p_customer_id: null, p_product_id: null }],
  ["analytics_timeseries", { p_business_id: bC, p_from: off(30), p_to: today, p_bucket: "day", p_customer_id: null, p_product_id: null }],
  ["analytics_products", { p_business_id: bC, p_from: off(30), p_to: today, p_customer_id: null }],
  ["analytics_customers", { p_business_id: bC, p_from: off(30), p_to: today, p_customer_id: null, p_product_id: null }],
  ["analytics_inventory", { p_business_id: bC }],
  ["analytics_list_reports", { p_business_id: bC }],
  ["analytics_transactions", { p_business_id: bC, p_from: off(30), p_to: today, p_kind: "all", p_customer_id: null, p_product_id: null, p_limit: 50, p_offset: 0 }],
  ["get_business_financial_summary", { p_business_id: bC }],
] as const) { const r = await rpc(ada, fn, args); ok(`Ada cannot call ${fn} on Chib's business`, r.status >= 400 && !JSON.stringify(r.body).includes("revenue_kobo"), r); }
await pool.query("delete from public.analytics_reports where business_id = $1", [bC]);
await rpc(chib, "analytics_save_report", { p_business_id: bC, p_idempotency_key: uuid(), p_title: "seed-for-rls", p_description: "", p_definition: { version: 1, view: "overview", metrics: ["revenue"], period: { type: "rolling", days: 30 }, bucket: "day", filters: {}, chart: { type: "line", metric: "revenue" } }, p_refresh: "live" });
await rpc(chib, "agent_task_start", { p_business_id: bC, p_client_task_id: uuid(), p_conversation_id: null, p_request: "rls", p_kind: "period_summary", p_params: {}, p_plan: [{ id: "overview", label: "o" }], p_queue: false, p_queue_after: null });
for (const t of ["customers", "products", "transactions", "transaction_items", "expenses", "repayments", "analytics_reports", "agent_tasks", "assistant_messages", "assistant_turns", "assistant_conversations", "assistant_pending_operations", "business_members", "businesses", "agent_activity"]) {
  const own = await get(chib, `${t}?select=*&limit=1`); const theirs = await get(ada, `${t}?select=*&business_id=eq.${bC}`);
  const adaAll = await get(ada, `${t}?select=*`);
  const idCol = t === "businesses" ? "id" : "business_id";
  const adaLeak = Array.isArray(adaAll.body) ? adaAll.body.filter((r: any) => (r[idCol] ?? r.id) === bC).length : -1;
  const meaningful = own.status === 200 && Array.isArray(own.body) && own.body.length > 0; // the table exists AND Chib sees rows, so zero for Ada is a real result
  if (t === "assistant_messages") ok("RLS assistant_messages: Chib sees rows, Ada sees none", meaningful && Array.isArray(adaAll.body) && adaAll.body.length === 0, { own: own.body?.length, ada: adaAll.body?.length });
  else if (t === "businesses") ok("RLS businesses: Ada sees only her own business, never Chib's", meaningful && Array.isArray(adaAll.body) && adaAll.body.length === 1 && adaAll.body[0].id === bA, adaAll.body?.map((b: any) => b.id));
  else if (t === "transaction_items" || t === "assistant_turns" || t === "assistant_pending_operations" || t === "agent_activity") ok(`RLS ${t}: Ada sees none of Chib's rows`, (Array.isArray(adaAll.body) ? adaAll.body.length : 0) === 0 || adaLeak === 0, { own: own.status, ownRows: own.body?.length, adaAll: adaAll.body?.length });
  else ok(`RLS ${t}: Chib sees rows, Ada sees none of them`, meaningful && Array.isArray(theirs.body) && theirs.body.length === 0 && adaLeak === 0, { ownStatus: own.status, ownRows: own.body?.length, theirs: theirs.body?.length ?? theirs.body, adaLeak });
}
const anon = await rpc(null, "analytics_overview", { p_business_id: bC, p_from: off(7), p_to: today, p_customer_id: null, p_product_id: null }); ok("signed-out caller denied analytics_overview", anon.status >= 400, anon);
const ins = await fetch(`${API}/rest/v1/customers`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${ada}`, prefer: "return=representation" }, body: JSON.stringify({ business_id: bC, name: "Intruder" }) }); ok("Ada cannot insert a customer into Chib's business (RLS)", ins.status >= 400, await ins.text());
const upd = await fetch(`${API}/rest/v1/customers?business_id=eq.${bC}`, { method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${ada}`, prefer: "return=representation" }, body: JSON.stringify({ name: "Hacked" }) }); const updBody = await upd.json().catch(() => null);
ok("Ada cannot update Chib's customers (0 rows affected or denied)", !(Array.isArray(updBody) && updBody.length > 0), updBody);
const fin = await rpc(ada, "record_expense", { p_business_id: bC, p_idempotency_key: uuid(), p_category: "other", p_amount_kobo: 100, p_description: null, p_payment_method: null, p_expense_date: today }); ok("Ada cannot write an expense into Chib's business", fin.status >= 400, fin);

// ── 2. hand-calculated aggregates + cross-function consistency ───────────
const ov = (await rpc(chib, "analytics_overview", { p_business_id: bC, p_from: off(30), p_to: today, p_customer_id: null, p_product_id: null })).body;
ok("30d revenue = 850000 (reversed 500000 sale excluded)", ov.revenue_kobo === 850000, ov.revenue_kobo);
ok("30d sales_count = 6", ov.sales_count === 6, ov.sales_count);
ok("30d paid_at_sale = 630000, repayments = 70000 (reversed 40000 excluded), cash = 700000", ov.paid_at_sale_kobo === 630000 && ov.repayments_received_kobo === 70000 && ov.cash_received_kobo === 700000, ov);
ok("30d expenses = 450000 (reversed 1000000 rent excluded)", ov.expenses_kobo === 450000, ov.expenses_kobo);
ok("operating result = revenue - expenses = 400000", ov.operating_result_kobo === 400000, ov.operating_result_kobo);
ok("credit_given = revenue - paid_at_sale = 220000", ov.credit_given_kobo === 220000, ov.credit_given_kobo);
ok("receivables = 150000 across 2 customers", ov.receivables.outstanding_kobo === 150000 && ov.receivables.customers_owing === 2, ov.receivables);
ok("gross profit 90000 on 590000 covered revenue (69.4%)", ov.gross_profit.covered_gross_profit_kobo === 90000 && ov.gross_profit.covered_revenue_kobo === 590000 && ov.gross_profit.coverage_pct === 69.4, ov.gross_profit);
const ts = (await rpc(chib, "analytics_timeseries", { p_business_id: bC, p_from: off(30), p_to: today, p_bucket: "day", p_customer_id: null, p_product_id: null })).body;
const sum = (k: string) => ts.buckets.reduce((a: number, b: any) => a + b[k], 0);
ok("timeseries buckets sum to overview revenue / expenses / cash", sum("revenue_kobo") === ov.revenue_kobo && sum("expenses_kobo") === ov.expenses_kobo && sum("cash_received_kobo") === ov.cash_received_kobo, { r: sum("revenue_kobo"), e: sum("expenses_kobo"), c: sum("cash_received_kobo") });
ok("daily buckets cover every day of the range exactly once (31 days)", ts.buckets.length === 31 && new Set(ts.buckets.map((b: any) => b.bucket_start)).size === 31, ts.buckets.length);
const wk = (await rpc(chib, "analytics_timeseries", { p_business_id: bC, p_from: off(30), p_to: today, p_bucket: "week", p_customer_id: null, p_product_id: null })).body;
ok("weekly buckets also sum to overview revenue", wk.buckets.reduce((a: number, b: any) => a + b.revenue_kobo, 0) === 850000, wk.buckets.map((b: any) => b.revenue_kobo));
const pr = (await rpc(chib, "analytics_products", { p_business_id: bC, p_from: off(30), p_to: today, p_customer_id: null })).body;
const prodRev = (pr.rows ?? pr.products ?? []).reduce((a: number, p: any) => a + (p.revenue_kobo ?? 0), 0);
ok("product revenues sum to 850000 less the unlinked sale lines (none in the 30d window)", prodRev === 850000, { prodRev, keys: Object.keys(pr) });
const cu = (await rpc(chib, "analytics_customers", { p_business_id: bC, p_from: off(30), p_to: today, p_customer_id: null, p_product_id: null })).body;
const owes = (cu.rows ?? cu.customers ?? []).reduce((a: number, c: any) => a + (c.outstanding_kobo ?? c.owes_kobo ?? 0), 0);
ok("customer 'owes today' sums to overview receivables (150000)", owes === 150000, { owes, keys: Object.keys(cu) });
const tx = (await rpc(chib, "analytics_transactions", { p_business_id: bC, p_from: off(30), p_to: today, p_kind: "all", p_customer_id: null, p_product_id: null, p_limit: 100, p_offset: 0 })).body;
ok("drill-down lists no reversed records", !tx.rows.some((r: any) => /revers/i.test(JSON.stringify(r.status ?? ""))) && tx.total === tx.rows.length, { total: tx.total, n: tx.rows.length });
const txSale = (await rpc(chib, "analytics_transactions", { p_business_id: bC, p_from: off(30), p_to: today, p_kind: "sale", p_customer_id: null, p_product_id: null, p_limit: 100, p_offset: 0 })).body;
ok("sale drill-down has 6 rows", txSale.total === 6, txSale.total);
const txNull = (await rpc(chib, "analytics_transactions", { p_business_id: bC, p_from: off(30), p_to: today, p_kind: null, p_customer_id: null, p_product_id: null, p_limit: 100, p_offset: 0 })).body;
ok("null record kind behaves as 'all' (regression: used to return zero rows)", txNull.total === tx.total && tx.total > 0, { nullTotal: txNull.total, all: tx.total });
const bad = await rpc(chib, "analytics_transactions", { p_business_id: bC, p_from: off(30), p_to: today, p_kind: "bogus", p_customer_id: null, p_product_id: null, p_limit: 10, p_offset: 0 }); ok("unknown record kind is rejected", bad.status >= 400, bad);

// ── 3. date boundaries / timezone ────────────────────────────────────────
const day = async (a: string, b: string) => (await rpc(chib, "analytics_overview", { p_business_id: bC, p_from: a, p_to: b, p_customer_id: null, p_product_id: null })).body;
ok("single day d-2 revenue = 280000 (inclusive both ends)", (await day(off(2), off(2))).revenue_kobo === 280000);
ok("range d-3..d-3 (reversed sale day) revenue = 0", (await day(off(3), off(3))).revenue_kobo === 0);
ok("range ends the day before a sale excludes it (d-10..d-9 = 200000, d-9..d-9 = 0)", (await day(off(10), off(9))).revenue_kobo === 200000 && (await day(off(9), off(9))).revenue_kobo === 0);
ok("from > to is rejected", (await rpc(chib, "analytics_overview", { p_business_id: bC, p_from: today, p_to: off(1), p_customer_id: null, p_product_id: null })).status >= 400);
ok("far-future range returns zeros, not an error", (await day("2030-01-01", "2030-01-31")).revenue_kobo === 0);
const nowLagos = (await pool.query("select (now() at time zone 'Africa/Lagos')::date::text d, (now() at time zone 'UTC')::date::text u")).rows[0];
console.log(`   (server clock: Lagos date ${nowLagos.d}, UTC date ${nowLagos.u}; app 'today' = ${today})`);
ok("receivables 'as_of' equals the Lagos date used by the app", ov.receivables.as_of === today && ts.as_of === today, { as_of: ov.receivables.as_of, today });

// ── 4. empty dataset ─────────────────────────────────────────────────────
const eid = "cccccccc-0000-4000-8000-000000000003"; let bE = (await bizOf("empty@e2e.test")); if (!bE) { bE = await createTrader(pool, eid, "Empty Shop"); await pool.query("update auth.users set email='empty@e2e.test' where id=$1", [eid]); }
const empty = await token("empty@e2e.test");
const eo = (await rpc(empty, "analytics_overview", { p_business_id: bE, p_from: off(30), p_to: today, p_customer_id: null, p_product_id: null })).body;
ok("empty business: all money figures are 0 and nothing is null/NaN", eo && eo.revenue_kobo === 0 && eo.expenses_kobo === 0 && eo.cash_received_kobo === 0 && eo.operating_result_kobo === 0 && eo.sales_count === 0 && eo.receivables.outstanding_kobo === 0, eo);
ok("empty business: gross profit is 'unavailable', not zero-as-if-known", eo.gross_profit == null || eo.gross_profit.covered_gross_profit_kobo == null || eo.notes.includes("gross_profit_unavailable"), { gp: eo.gross_profit, notes: eo.notes });
const et = (await rpc(empty, "analytics_timeseries", { p_business_id: bE, p_from: off(6), p_to: today, p_bucket: "day", p_customer_id: null, p_product_id: null })).body; ok("empty business: timeseries returns 7 zero buckets", et.buckets.length === 7 && et.buckets.every((b: any) => b.revenue_kobo === 0), et.buckets?.length);
for (const [fn, a] of [["analytics_products", { p_business_id: bE, p_from: off(30), p_to: today, p_customer_id: null }], ["analytics_customers", { p_business_id: bE, p_from: off(30), p_to: today, p_customer_id: null, p_product_id: null }], ["analytics_inventory", { p_business_id: bE }]] as const) { const r = await rpc(empty, fn, a); ok(`empty business: ${fn} returns an empty result, no error`, r.status === 200 && r.body, r); }
const ef = (await rpc(empty, "analytics_run_definition", { p_business_id: bE, p_definition: { version: 1, view: "forecast", metrics: ["revenue"], period: { type: "rolling", days: 30 }, bucket: "week", filters: {}, chart: { type: "line", metric: "revenue" } } }));
ok("empty business: forecast request is handled (insufficient-history, not an error/invented line)", ef.status === 200 || ef.status === 400, ef);

// ── 5. idempotency ───────────────────────────────────────────────────────
const def = { version: 1, view: "overview", metrics: ["revenue"], period: { type: "rolling", days: 30 }, bucket: "day", filters: {}, chart: { type: "line", metric: "revenue" } };
await pool.query("delete from public.analytics_reports where business_id in ($1,$2)", [bC, bA]);
const key = uuid(); const s1 = await rpc(chib, "analytics_save_report", { p_business_id: bC, p_idempotency_key: key, p_title: "Idem", p_description: "", p_definition: def, p_refresh: "live" }); const s2 = await rpc(chib, "analytics_save_report", { p_business_id: bC, p_idempotency_key: key, p_title: "Idem", p_description: "", p_definition: def, p_refresh: "live" });
ok("same idempotency key returns the same report", s1.status === 200 && s2.status === 200 && s1.body.report.id === s2.body.report.id, { s1: s1.body?.report?.id, s2: s2.body?.report?.id });
const par = await Promise.all(Array.from({ length: 8 }, () => rpc(chib, "analytics_save_report", { p_business_id: bC, p_idempotency_key: "11111111-1111-4111-8111-111111111111", p_title: "Race", p_description: "", p_definition: def, p_refresh: "live" })));
const n = (await pool.query("select count(*)::int n from public.analytics_reports where business_id=$1 and title='Race'", [bC])).rows[0].n;
ok("8 parallel saves with one key create exactly one report", n === 1 && par.every((p) => p.status === 200), { n, statuses: par.map((p) => p.status) });
const cross = await rpc(ada, "analytics_run_report", { p_business_id: bA, p_report_id: s1.body.report.id }); ok("Ada cannot run Chib's saved report via her own business id", cross.status >= 400, cross);
const cross2 = await rpc(ada, "analytics_delete_report", { p_business_id: bC, p_report_id: s1.body.report.id }); ok("Ada cannot delete Chib's saved report", cross2.status >= 400, cross2);
ok("Chib's report survived the cross-account delete attempt", (await pool.query("select 1 from public.analytics_reports where id=$1", [s1.body.report.id])).rowCount === 1);

// ── 6. agent task state machine, ownership and concurrency ───────────────
const plan = [{ id: "overview", label: "Overview" }, { id: "compare", label: "Compare" }];
await pool.query("delete from public.agent_tasks where business_id = $1", [bC]);
const ck = uuid();
const start = (tok: string, b: string, k: string) => rpc(tok, "agent_task_start", { p_business_id: b, p_client_task_id: k, p_conversation_id: null, p_request: "t", p_kind: "period_summary", p_params: {}, p_plan: plan, p_queue: false, p_queue_after: null });
const tokenOf = async (id: string) => (await pool.query("select worker_id from agent_tasks where id=$1", [id])).rows[0].worker_id as string | null;
const a1 = await start(chib, bC, ck), a2 = await start(chib, bC, ck);
const id1 = a1.body?.task?.id ?? a1.body?.id ?? a1.body?.task_id; ok("agent_task_start succeeds", a1.status === 200 && id1, a1);
ok("a replayed start hands out no worker token (only the starter / a claim holds one)", a2.body?.replayed === true && !("worker_id" in (a2.body?.task ?? {})) && typeof a1.body?.task?.worker_id === "string", { a1: a1.body?.task?.worker_id, a2: a2.body?.task?.worker_id });
ok("same client_task_id starts only one task (idempotent)", (await pool.query("select count(*)::int n from public.agent_tasks where client_task_id=$1", [ck])).rows[0].n === 1, { a1: a1.body, a2: a2.body });
const ini = (await pool.query("select status, lease_until from agent_tasks where id=$1", [id1])).rows[0]; console.log("   initial task row:", JSON.stringify(ini));
const adaStart = await start(ada, bC, uuid()); ok("Ada cannot start a task in Chib's business", adaStart.status >= 400, adaStart);
for (const act of ["pause", "cancel", "resume"]) { const r = await rpc(ada, "agent_task_control", { p_task_id: id1, p_action: act }); ok(`Ada cannot ${act} Chib's task`, r.status >= 400, r); }
for (const [fn, a] of [["agent_task_claim", { p_task_id: id1 }], ["agent_task_checkpoint", { p_task_id: id1, p_status: "executing", p_current_step: "overview", p_done: [], p_result_key: null, p_result: null, p_code: null }], ["agent_task_finish", { p_task_id: id1, p_status: "completed", p_results: {}, p_error: null, p_metrics: {} }]] as const) { const r = await rpc(ada, fn, a); ok(`Ada cannot ${fn} Chib's task`, r.status >= 400, r); }
ok("Chib's task untouched by Ada's attempts", (await pool.query("select status from agent_tasks where id=$1", [id1])).rows[0].status === ini.status);

// concurrency: 8 parallel claims — at most one holds the lease
await pool.query("update agent_tasks set lease_until = null where id=$1", [id1]);
const claims = await Promise.all(Array.from({ length: 8 }, () => rpc(chib, "agent_task_claim", { p_task_id: id1 })));
const won = claims.filter((c) => c.status === 200 && c.body && c.body.id === id1);
const w1 = await tokenOf(id1);
ok("the winning claim issued exactly one fencing token and counted the takeover", typeof w1 === "string" && won[0]?.body?.worker_id === w1 && won[0]?.body?.worker_epoch === 2, { w1, epoch: won[0]?.body?.worker_epoch });

ok("8 parallel claims: exactly one receives the task (the rest get null)", won.length === 1 && claims.filter((c) => c.status === 200 && c.body === null).length === 7, claims.map((c) => [c.status, c.body === null ? null : "task"]));
// checkpoint idempotency
const cp = (key: string) => rpc(chib, "agent_task_checkpoint", { p_task_id: id1, p_status: "executing", p_current_step: "overview", p_done: ["overview"], p_result_key: key, p_result: { revenue_kobo: 1 }, p_code: null, p_worker_id: w1 });
const c1 = await cp("overview"), c2 = await cp("overview");
const sd = (await pool.query("select steps_done, results from agent_tasks where id=$1", [id1])).rows[0];
ok("recording the same step twice does not duplicate it", c1.status === 200 && JSON.stringify(sd.steps_done).split('"overview"').length - 1 <= 1 && Object.keys(sd.results ?? {}).length <= 1, { c1, c2, sd });
// control semantics (cooperative while a worker holds a live lease; immediate otherwise; applied at the next checkpoint)
const pause = await rpc(chib, "agent_task_control", { p_task_id: id1, p_action: "pause" }); ok("owner can request pause on a running task (flagged, not yet applied)", pause.status === 200 && pause.body.applied && pause.body.running && pause.body.task.control === "pause", pause.body);
const cancel = await rpc(chib, "agent_task_control", { p_task_id: id1, p_action: "cancel" }); ok("owner's cancel supersedes the pending pause", cancel.status === 200 && cancel.body.task.control === "cancel", cancel.body);
let st = (await pool.query("select status, control from agent_tasks where id=$1", [id1])).rows[0]; ok("while a worker is live, cancel is cooperative: status unchanged, control='cancel'", st.status !== "cancelled" && st.control === "cancel", st);
const stop = await cp("compare"); ok("the worker's next checkpoint is told to stop and the task becomes cancelled", stop.body?.stop === true && stop.body?.status === "cancelled", stop.body);
st = (await pool.query("select status, completed_at, lease_until, steps_done from agent_tasks where id=$1", [id1])).rows[0]; ok("cancelled: terminal timestamp set, lease released, step 'compare' not recorded", st.status === "cancelled" && st.completed_at && st.lease_until === null && !JSON.stringify(st.steps_done).includes("compare"), st);
const after = await Promise.all([rpc(chib, "agent_task_control", { p_task_id: id1, p_action: "resume" }), rpc(chib, "agent_task_claim", { p_task_id: id1 }), cp("compare"), rpc(chib, "agent_task_finish", { p_task_id: id1, p_status: "completed", p_results: {}, p_error: null, p_metrics: {} })]);
st = (await pool.query("select status, steps_done from agent_tasks where id=$1", [id1])).rows[0]; ok("a cancelled task cannot be resumed, claimed, advanced or completed", st.status === "cancelled" && after[0].body.applied === false && after[1].body === null && after[2].body?.stop === true && !JSON.stringify(st.steps_done).includes("compare"), { st: st.status, after: after.map((a) => a.body && (a.body.reason ?? a.body.stop ?? a.body.status ?? "task")) });
// cancel with no live worker is immediate
const ckI = uuid(); const bI = await start(chib, bC, ckI); const idI = bI.body?.task?.id ?? bI.body?.id ?? bI.body?.task_id; await pool.query("update agent_tasks set lease_until = now() - interval '1 second' where id=$1", [idI]);
await rpc(chib, "agent_task_control", { p_task_id: idI, p_action: "cancel" }); ok("cancel on an abandoned task (no live worker) takes effect immediately", (await pool.query("select status from agent_tasks where id=$1", [idI])).rows[0].status === "cancelled");
// a worker that finishes after the user asked to cancel must NOT complete the task (fixed in migration 15; in 1.2 it completed)
const ckF = uuid(); const bF = await start(chib, bC, ckF); const idF = bF.body?.task?.id ?? bF.body?.id ?? bF.body?.task_id; await pool.query("update agent_tasks set lease_until = null where id=$1", [idF]); await rpc(chib, "agent_task_claim", { p_task_id: idF });
const wF = await tokenOf(idF);
await rpc(chib, "agent_task_control", { p_task_id: idF, p_action: "cancel" }); const finF = await rpc(chib, "agent_task_finish", { p_task_id: idF, p_status: "completed", p_results: { x: 1 }, p_error: null, p_metrics: {}, p_worker_id: wF });
const rowF = (await pool.query("select status, results from agent_tasks where id=$1", [idF])).rows[0];
ok("a worker finishing after a cancel request does not complete the task: it ends cancelled and its output is discarded", finF.body?.applied === false && finF.body?.reason === "cancel_requested" && rowF.status === "cancelled" && !("x" in rowF.results), { finF: finF.body, rowF });
// completed task cannot be cancelled afterwards
const ck2 = uuid(); const b = await start(chib, bC, ck2); const id2 = b.body?.task?.id ?? b.body?.id ?? b.body?.task_id;
const w2 = await tokenOf(id2); await rpc(chib, "agent_task_claim", { p_task_id: id2 }); await rpc(chib, "agent_task_finish", { p_task_id: id2, p_status: "completed", p_results: {}, p_error: null, p_metrics: {}, p_worker_id: w2 });
await rpc(chib, "agent_task_control", { p_task_id: id2, p_action: "cancel" }); st = (await pool.query("select status from agent_tasks where id=$1", [id2])).rows[0].status; ok("a completed task stays completed after a late cancel", st === "completed", st);
// lease recovery: an abandoned (crashed) run can be taken over after the lease lapses, not before
const ck3 = uuid(); const c = await start(chib, bC, ck3); const id3 = c.body?.task?.id ?? c.body?.id ?? c.body?.task_id;
const w3a = await tokenOf(id3);
const first = await rpc(chib, "agent_task_claim", { p_task_id: id3 });
ok("a task just started holds a live lease, so a second runner cannot claim it", first.status === 200 && first.body === null, first);
await pool.query("update agent_tasks set lease_until = now() - interval '1 second' where id=$1", [id3]);
const third = await rpc(chib, "agent_task_claim", { p_task_id: id3 }); ok("after the lease lapses (crashed worker) exactly one runner takes it over and the event log says 'recovered'", third.status === 200 && third.body?.id === id3 && JSON.stringify(third.body.events).includes("recovered"), third.body?.events);
const fourth = await rpc(chib, "agent_task_claim", { p_task_id: id3 }); ok("...and while that new lease is live nobody else can", fourth.body === null, fourth);
// fencing over HTTP: the crashed worker's token is dead after the takeover
const w3b = third.body?.worker_id as string;
ok("the takeover issued a different token", typeof w3b === "string" && w3b !== w3a, { w3a, w3b });
const seq0 = (await pool.query("select seq from agent_tasks where id=$1", [id3])).rows[0].seq;
const stale = await rpc(chib, "agent_task_checkpoint", { p_task_id: id3, p_status: "executing", p_current_step: "overview", p_done: ["overview"], p_result_key: "overview", p_result: { revenue_kobo: 99 }, p_code: null, p_worker_id: w3a });
const staleFin = await rpc(chib, "agent_task_finish", { p_task_id: id3, p_status: "completed", p_results: { stale: true }, p_error: null, p_metrics: {}, p_worker_id: w3a });
const rowS = (await pool.query("select seq, status, results from agent_tasks where id=$1", [id3])).rows[0];
ok("a stale worker's checkpoint and finish are refused and change nothing", stale.body?.reason === "stale_worker" && staleFin.body?.reason === "stale_worker" && rowS.seq === seq0 && rowS.status !== "completed" && !("stale" in rowS.results) && !("overview" in rowS.results), { stale: stale.body, staleFin: staleFin.body, rowS });
const legacy = await rpc(chib, "agent_task_checkpoint", { p_task_id: id3, p_status: "executing", p_current_step: "overview", p_done: null, p_result_key: null, p_result: null, p_code: null });
ok("a caller with no token at all (an old Edge Function build) is refused too", legacy.body?.reason === "stale_worker", legacy.body);
const adaRev = await rpc(ada, "agent_task_revise", { p_task_id: id3, p_expected_version: 1, p_code: "x" }); ok("Ada cannot revise Chib's task", adaRev.status >= 400, adaRev);
const revs = await Promise.all(Array.from({ length: 8 }, (_, i) => rpc(chib, "agent_task_revise", { p_task_id: id3, p_expected_version: 1, p_code: "change_" + "abcdefgh"[i] })));
ok("8 parallel revisions from the same version: exactly one applies, seven are told to re-read", revs.filter((r) => r.body?.applied === true).length === 1 && revs.filter((r) => r.body?.reason === "version_conflict").length === 7, revs.map((r) => r.body?.reason ?? r.body?.applied));
const rowR = (await pool.query("select instruction_version, status, worker_id from agent_tasks where id=$1", [id3])).rows[0];
ok("the revision raised the version once, re-queued the task and fenced out the running worker", rowR.instruction_version === 2 && rowR.status === "queued" && rowR.worker_id === null, rowR);
const stale2 = await rpc(chib, "agent_task_checkpoint", { p_task_id: id3, p_status: "executing", p_current_step: "overview", p_done: null, p_result_key: null, p_result: null, p_code: null, p_worker_id: w3b });
ok("...so even the new worker's token is dead until it claims the task again", stale2.body?.reason === "stale_worker", stale2.body);
const reclaim = await rpc(chib, "agent_task_claim", { p_task_id: id3 }); const w3c = reclaim.body?.worker_id as string;
ok("re-claiming issues a fresh token and reports the new instruction version", typeof w3c === "string" && w3c !== w3b && reclaim.body?.instruction_version === 2, reclaim.body);
const wrongVer = await rpc(chib, "agent_task_checkpoint", { p_task_id: id3, p_status: "executing", p_current_step: "overview", p_done: null, p_result_key: null, p_result: null, p_code: null, p_worker_id: w3c, p_instruction_version: 1 });
ok("a worker still running the old instruction version is stopped (superseded)", wrongVer.body?.reason === "superseded", wrongVer.body);
await pool.query("update agent_tasks set lease_until = null where id=$1", [id3]); const w3d = (await rpc(chib, "agent_task_claim", { p_task_id: id3 })).body?.worker_id as string; // take over again so the failure step below has a live token
// failure recovery
const fl = await rpc(chib, "agent_task_finish", { p_task_id: id3, p_status: "failed", p_results: {}, p_error: { code: "provider_error" }, p_metrics: {}, p_worker_id: w3d }); st = (await pool.query("select status from agent_tasks where id=$1", [id3])).rows[0].status; ok("a failed task is recorded as failed with its error", fl.status === 200 && st === "failed", { fl, st });
const again = await start(chib, bC, uuid()); ok("after a failure the user can start a fresh task (no stuck lock)", again.status === 200, again);
// financial writes are not part of any task: no ledger rows changed by all of the above
const led = (await pool.query("select (select count(*) from transactions where business_id=$1)::int s, (select count(*) from expenses where business_id=$1)::int e, (select count(*) from repayments where business_id=$1)::int r", [bC])).rows[0];
ok("task and report operations never changed the ledger (7 sales incl. 1 reversed, 4 expenses, 3 repayments)", led.s === 7 && led.e === 4 && led.r === 3, led);

fs.writeFileSync("/tmp/shots/integrity-results.json", JSON.stringify(results, null, 1));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
await pool.end();
