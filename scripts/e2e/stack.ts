// LOCAL TEST STAND-IN for Supabase, for browser testing only.
//
//   REAL:   PostgreSQL with every migration, RLS and role switching (authenticated + jwt claims, as PostgREST does),
//           the real Muyiwa engine / planner / agent / analytics code, the real Next.js app.
//   FAKE:   the HTTP layer (a small PostgREST subset, a password-only auth endpoint, a polling Realtime broadcaster)
//           and the AI: replies come from a rule-based DemoProvider, NOT from Gemini. Anything shown through this
//           stack says nothing about Gemini quality.
//
// Env: PGHOST/PGPORT/PGUSER (superuser), E2E_DB (default mta_e2e), E2E_PORT (54321), E2E_STEP_DELAY_MS (analytics step
// latency so intermediate states can be seen; default 0).
import http from "node:http";
import crypto from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import pg from "pg";
import { asUser, createTrader, freshDatabase, PgStore } from "../../tests/muyiwa/harness.ts";
import { handleDecision, handleMessage, handleResumeTask, parseRequest, RequestError } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import { DemoProvider } from "./demo-provider.ts";

const PORT = Number(process.env.E2E_PORT ?? 54321);
const DB = process.env.E2E_DB ?? "mta_e2e";
const DELAY = Number(process.env.E2E_STEP_DELAY_MS ?? 0);
const SECRET = "e2e-local-secret-not-a-real-secret";
export const PASSWORD = "Passw0rd!";
const ident = /^[a-z_][a-z0-9_]*$/;

const b64 = (x: Buffer | string) => Buffer.from(x).toString("base64url");
const sign = (p: object) => { const h = b64(JSON.stringify({ alg: "HS256", typ: "JWT" })), b = b64(JSON.stringify(p)); return `${h}.${b}.${crypto.createHmac("sha256", SECRET).update(`${h}.${b}`).digest("base64url")}`; };
function verify(t: string): { sub: string } | null {
  const [h, b, s] = t.split(".");
  if (!s || crypto.createHmac("sha256", SECRET).update(`${h}.${b}`).digest("base64url") !== s) return null;
  const p = JSON.parse(Buffer.from(b, "base64url").toString());
  return p.exp * 1000 > Date.now() ? p : null;
}
const session = (id: string, email: string) => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: sign({ sub: id, role: "authenticated", aud: "authenticated", email, exp }), token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: b64(`${id}:${crypto.randomUUID()}`), user: { id, aud: "authenticated", role: "authenticated", email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } };
};

pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));
const admin = new pg.Client({ database: "postgres" });
await admin.connect();
const exists = (await admin.query("select 1 from pg_database where datname = $1", [DB])).rowCount;
await admin.end();
const pool = process.env.E2E_FRESH || !exists ? await freshDatabase(DB) : new pg.Pool({ database: DB, max: 8 });
export { pool };

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS", "Access-Control-Expose-Headers": "Content-Range,Content-Type", "Access-Control-Max-Age": "600" };
const send = (res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => { res.writeHead(status, { ...cors, "Content-Type": "application/json", ...extra }); res.end(body === undefined ? "" : JSON.stringify(body)); };
const readBody = (req: http.IncomingMessage) => new Promise<string>((ok) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => ok(s)); });
const uidOf = (req: http.IncomingMessage) => { const t = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""); return t ? verify(t)?.sub ?? null : null; };

// ── PostgREST subset ──────────────────────────────────────────────────────
function splitTop(s: string): string[] { const out: string[] = []; let d = 0, cur = ""; for (const ch of s) { if (ch === "(") d++; if (ch === ")") d--; if (ch === "," && d === 0) { out.push(cur.trim()); cur = ""; } else cur += ch; } if (cur.trim()) out.push(cur.trim()); return out; }
const col = (c: string) => { if (!ident.test(c)) throw new Error(`bad identifier ${c}`); return `"${c}"`; };
function selectList(sel: string, table: string): string {
  if (!sel || sel === "*") return "t.*";
  return splitTop(sel).map((f) => {
    const m = f.match(/^(?:([a-z_]+):)?([a-z_]+)\((.*)\)$/);
    if (m) { const [, alias, rel, inner] = m; return `(select to_jsonb(x) from (select ${splitTop(inner).map((c) => col(c.trim())).join(", ")} from public.${col(rel)} x where x.id = t.${col((rel === "businesses" ? "business" : rel.replace(/s$/, "")) + "_id")}) x) as ${col(alias ?? rel)}`; }
    return `t.${col(f)}`;
  }).join(", ");
}
function where(params: URLSearchParams, args: unknown[]): string {
  const w: string[] = [];
  for (const [k, v] of params) {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(k)) continue;
    const m = v.match(/^(not\.)?(eq|neq|gt|gte|lt|lte|in|is)\.(.*)$/); if (!m) throw new Error(`unsupported filter ${k}=${v}`);
    const [, neg, op, val] = m; let c: string;
    if (op === "in") { const items = val.replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")); args.push(items); c = `t.${col(k)}::text = any($${args.length}::text[])`; }
    else if (op === "is") c = `t.${col(k)} is ${val === "null" ? "null" : val === "true" ? "true" : "false"}`;
    else { args.push(val); c = `t.${col(k)} ${{ eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }[op]} $${args.length}`; }
    w.push(neg ? `not (${c})` : c);
  }
  return w.length ? ` where ${w.join(" and ")}` : "";
}
const pgErr = (e: any) => ({ code: e.code ?? "XX000", message: e.message, details: e.detail ?? null, hint: e.hint ?? null });
const pgStatus = (e: any) => (e.code === "42501" ? 403 : e.code === "23505" ? 409 : e.code === "PGRST116" ? 406 : e.code?.startsWith("22") || e.code?.startsWith("23") || e.code === "P0001" ? 400 : 400);

async function rest(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const uid = uidOf(req); const role = uid ? "authenticated" : "anon";
  const name = url.pathname.replace("/rest/v1/", "");
  try {
    if (name.startsWith("rpc/")) {
      const fn = name.slice(4); if (!ident.test(fn)) throw new Error("bad function");
      const args = JSON.parse((await readBody(req)) || "{}");
      const keys = Object.keys(args); keys.forEach((k) => { if (!ident.test(k)) throw new Error("bad arg"); });
      const call = `public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`;
      const vals = keys.map((k) => (args[k] !== null && typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k]));
      const out = await asUser(pool, uid, async (c) => {
        const meta = (await c.query("select proretset from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace limit 1", [fn])).rows[0];
        if (!meta) throw Object.assign(new Error(`function ${fn} not found`), { code: "PGRST202" });
        return meta.proretset ? (await c.query(`select to_jsonb(f) as r from ${call} f`, vals)).rows.map((r) => r.r) : (await c.query(`select ${call} as r`, vals)).rows[0].r;
      }, role);
      return send(res, 200, out ?? null);
    }
    const table = name; if (!ident.test(table)) throw new Error("bad table");
    const accept = String(req.headers.accept ?? ""); const single = accept.includes("vnd.pgrst.object");
    const prefer = String(req.headers.prefer ?? "");
    const args: unknown[] = [];
    if (req.method === "GET") {
      const order = (url.searchParams.get("order") ?? "").split(",").filter(Boolean).map((o) => { const [c, d, n] = o.split("."); return `t.${col(c)} ${d === "desc" ? "desc" : "asc"}${n ? ` nulls ${n.replace("nulls", "").replace("last", "last").replace("first", "first")}` : ""}`; });
      let q = `select ${selectList(url.searchParams.get("select") ?? "*", table)} from public.${col(table)} t${where(url.searchParams, args)}${order.length ? ` order by ${order.join(", ")}` : ""}`;
      if (url.searchParams.get("limit")) q += ` limit ${Number(url.searchParams.get("limit"))}`;
      if (url.searchParams.get("offset")) q += ` offset ${Number(url.searchParams.get("offset"))}`;
      const rows = await asUser(pool, uid, async (c) => (await c.query(q, args)).rows, role);
      if (single) return rows.length === 1 ? send(res, 200, rows[0]) : send(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${rows.length} rows`, hint: null });
      return send(res, 200, rows, { "Content-Range": `0-${Math.max(rows.length - 1, 0)}/*` });
    }
    if (req.method === "POST") {
      const body = JSON.parse(await readBody(req)); const rowsIn: Record<string, unknown>[] = Array.isArray(body) ? body : [body];
      const cols = [...new Set(rowsIn.flatMap((r) => Object.keys(r)))]; cols.forEach((c) => col(c));
      const vals: unknown[] = []; const tuples = rowsIn.map((r) => `(${cols.map((c) => { const v = r[c]; vals.push(v !== null && typeof v === "object" ? JSON.stringify(v) : v ?? null); return `$${vals.length}`; }).join(", ")})`).join(", ");
      let q = `insert into public.${col(table)} (${cols.map(col).join(", ")}) values ${tuples}`;
      const oc = url.searchParams.get("on_conflict");
      if (oc && prefer.includes("merge-duplicates")) q += ` on conflict (${oc.split(",").map(col).join(", ")}) do update set ${cols.filter((c) => !oc.split(",").includes(c)).map((c) => `${col(c)} = excluded.${col(c)}`).join(", ")}`;
      q += " returning *";
      const rows = await asUser(pool, uid, async (c) => (await c.query(q, vals)).rows, role);
      if (!prefer.includes("return=representation")) return send(res, 201, undefined);
      return single ? send(res, 201, rows[0]) : send(res, 201, rows);
    }
    return send(res, 405, { message: "not supported by the stand-in" });
  } catch (e: any) { return send(res, pgStatus(e), pgErr(e)); }
}

// ── Auth subset ───────────────────────────────────────────────────────────
async function auth(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const p = url.pathname.replace("/auth/v1", "");
  if (p === "/token") {
    const body = JSON.parse((await readBody(req)) || "{}"); const grant = url.searchParams.get("grant_type");
    let id: string | null = null, email = "";
    if (grant === "password") { const r = (await pool.query("select id, email from auth.users where email = $1", [String(body.email).toLowerCase()])).rows[0]; if (r && body.password === PASSWORD) { id = r.id; email = r.email; } }
    else if (grant === "refresh_token") { const r = (await pool.query("select id, email from auth.users where id::text = $1", [Buffer.from(String(body.refresh_token), "base64url").toString().split(":")[0]])).rows[0]; if (r) { id = r.id; email = r.email; } }
    return id ? send(res, 200, session(id, email)) : send(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials", code: 400, msg: "Invalid login credentials" });
  }
  if (p === "/user") { const uid = uidOf(req); if (!uid) return send(res, 401, { code: 401, msg: "invalid JWT" }); const r = (await pool.query("select id, email, created_at from auth.users where id = $1", [uid])).rows[0]; return r ? send(res, 200, { id: r.id, aud: "authenticated", role: "authenticated", email: r.email, app_metadata: {}, user_metadata: {}, created_at: r.created_at }) : send(res, 401, { msg: "no such user" }); }
  if (p === "/logout") return send(res, 204, undefined);
  return send(res, 404, { msg: "not supported by the stand-in" });
}

// ── The Muyiwa function (real engine, DemoProvider instead of Gemini) ─────
class DelayStore extends PgStore {
  async rpc(name: any, args: any): Promise<any> { if (DELAY && String(name).startsWith("analytics_")) await new Promise((r) => setTimeout(r, DELAY)); return super.rpc(name, args); }
}
export const geminiCalls: { at: number; message: string | null }[] = [];
async function fn(req: http.IncomingMessage, res: http.ServerResponse) {
  const uid = uidOf(req); if (!uid) return send(res, 401, { error: "Please sign in." });
  try {
    const m = (await asUser(pool, uid, async (c) => (await c.query("select business_id from public.business_members where user_id = $1 order by created_at limit 1", [uid])).rows[0]));
    if (!m) return send(res, 403, { error: "Set up your business first." });
    const body = parseRequest(JSON.parse(await readBody(req)));
    const store = new DelayStore(pool, m.business_id, uid);
    const provider = new DemoProvider(); const orig = provider.extract.bind(provider);
    provider.extract = async (r) => { geminiCalls.push({ at: Date.now(), message: r.message }); return orig(r); };
    const log = (x: Record<string, unknown>) => console.log(JSON.stringify(x));
    if (body.action === "message") return send(res, 200, await handleMessage(store, provider, body, { log }));
    if (body.action === "resume_task") return send(res, 200, await handleResumeTask(store, provider, body, { log }));
    return send(res, 200, await handleDecision(store, body, { log }));
  } catch (e: any) { if (e instanceof RequestError) return send(res, e.status, { error: e.message }); console.error("fn error", e); return send(res, 500, { error: "Something went wrong. Nothing was saved." }); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  try {
    if (url.pathname.startsWith("/rest/v1/")) return await rest(req, res, url);
    if (url.pathname.startsWith("/auth/v1/")) return await auth(req, res, url);
    if (url.pathname === "/functions/v1/muyiwa") return await fn(req, res);
    if (url.pathname === "/__calls") return send(res, 200, geminiCalls);
    send(res, 404, { message: "not found" });
  } catch (e) { console.error(e); send(res, 500, { message: String(e) }); }
});

// ── Realtime: private broadcast topics, owner only, fed by realtime.messages ─
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => { if (!(req.url ?? "").startsWith("/realtime/v1/websocket")) return socket.destroy(); wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req)); });
wss.on("connection", (ws: WebSocket, req) => {
  const v2 = new URL(req.url ?? "", "http://x").searchParams.get("vsn") !== "1.0.0";
  const joined = new Map<string, { cursor: number; joinRef: string | null }>();
  const out = (joinRef: string | null, ref: string | null, topic: string, event: string, payload: unknown) => ws.send(JSON.stringify(v2 ? [joinRef, ref, topic, event, payload] : { topic, event, payload, ref, join_ref: joinRef }));
  ws.on("message", async (raw, isBinary) => {
    if (isBinary) return;
    let jr: string | null, ref: string | null, topic: string, event: string, payload: any;
    const m = JSON.parse(raw.toString()); if (Array.isArray(m)) [jr, ref, topic, event, payload] = m; else ({ join_ref: jr = null, ref, topic, event, payload } = m);
    if (event === "heartbeat") return out(null, ref, "phoenix", "phx_reply", { status: "ok", response: {} });
    if (event === "phx_join") {
      const t = topic.replace(/^realtime:/, ""); const claims = verify(String(payload?.access_token ?? payload?.config?.access_token ?? ""));
      if (!claims || t !== `muyiwa:${claims.sub}`) return out(jr, ref, topic, "phx_reply", { status: "error", response: { reason: "Unauthorized" } });
      const cur = Number((await pool.query("select coalesce(max(id), 0) as m from realtime.messages")).rows[0].m);
      joined.set(topic, { cursor: cur, joinRef: jr });
      return out(jr, ref, topic, "phx_reply", { status: "ok", response: { postgres_changes: [] } });
    }
    if (event === "phx_leave") { joined.delete(topic); return out(jr, ref, topic, "phx_reply", { status: "ok", response: {} }); }
    out(jr, ref, topic, "phx_reply", { status: "ok", response: {} });
  });
  const timer = setInterval(async () => {
    for (const [topic, j] of joined) {
      const rows = (await pool.query("select id, event, payload from realtime.messages where topic = $1 and id > $2 order by id", [topic.replace(/^realtime:/, ""), j.cursor])).rows;
      for (const r of rows) { j.cursor = Number(r.id); out(j.joinRef, null, topic, "broadcast", { type: "broadcast", event: r.event, payload: r.payload }); }
    }
  }, 120);
  ws.on("close", () => clearInterval(timer));
});

// ── Seed (optional): E2E_SEED=1 creates the demo trader with hand-checkable data ──
export const ANON = sign({ role: "anon", iss: "e2e" });
server.listen(PORT, "127.0.0.1", () => console.log(`e2e stack on http://127.0.0.1:${PORT}  db=${DB}  step delay=${DELAY}ms  (stand-in: not Supabase, not Gemini)`));
export { createTrader };
