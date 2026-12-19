// Test harness: a real-Postgres MuyiwaStore (mimics PostgREST role switching)
// and a scripted IntentProvider. Requires PGHOST/PGPORT/PGUSER (superuser).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { RequestError } from "../../supabase/functions/_shared/muyiwa/engine.ts";
import {
  ALLOWED_RPCS,
  type AllowedRpc,
  type AgentTaskRow,
  type AssistantData,
  type IntentProvider,
  type MuyiwaStore,
  type ProviderRequest,
  type ProviderResult,
  type RpcResult,
  type StoredMessage,
  type TurnClaim,
  type TurnRecord,
} from "../../supabase/functions/_shared/muyiwa/types.ts";

// Return int8/numeric as JS numbers, as PostgREST does in JSON.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

const ROOT = join(import.meta.dirname, "..", "..");
const TABLE_FUNCTIONS = new Set(["get_customer_balances", "get_transaction_history"]);

export const dbAvailable = Boolean(process.env.PGHOST);

/** Creates a fresh database with the Supabase stand-in and all migrations. */
export async function freshDatabase(name: string): Promise<pg.Pool> {
  const admin = new pg.Client({ database: "postgres" });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const pool = new pg.Pool({ database: name, max: 8 });
  await pool.query(`alter database ${name} set search_path = "$user", public, extensions`);
  await pool.query(readFileSync(join(ROOT, "scripts/db/supabase-shim.sql"), "utf8"));
  const dir = join(ROOT, "supabase/migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    await pool.query(readFileSync(join(dir, f), "utf8"));
  }
  return pool;
}

export async function asUser<T>(pool: pg.Pool, userId: string | null, fn: (c: pg.PoolClient) => Promise<T>, role = "authenticated"): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)", [
      role,
      JSON.stringify(userId ? { sub: userId, role } : { role }),
    ]);
    const r = await fn(c);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

/** Creates an auth user + business (via the real create_business RPC). */
export async function createTrader(pool: pg.Pool, userId: string, businessName: string): Promise<string> {
  await pool.query("insert into auth.users (id, email) values ($1, $2)", [userId, `${userId}@test`]);
  return asUser(pool, userId, async (c) => (await c.query("select public.create_business('Trader', $1, null) as id", [businessName])).rows[0].id);
}

export class PgStore implements MuyiwaStore {
  readonly businessId: string;
  readonly userId: string;
  private readonly pool: pg.Pool;
  rpcCalls: string[] = [];
  /** Legacy tests assert on proposal cards, so auto-save is off by default; set true (or undefined = like a user with no preferences row) to test Prototype 1.5. */
  autoSave: boolean | undefined = false;

  constructor(pool: pg.Pool, businessId: string, userId: string) {
    this.pool = pool;
    this.businessId = businessId;
    this.userId = userId;
  }

  private as<T>(fn: (c: pg.PoolClient) => Promise<T>) {
    return asUser(this.pool, this.userId, fn);
  }

  async ensureConversation(id: string | null, mode: "assistant" | "interpreter" = "assistant"): Promise<string> {
    return this.as(async (c) => {
      if (id) {
        const r = await c.query("select id from public.assistant_conversations where id = $1 and business_id = $2 and user_id = $3", [id, this.businessId, this.userId]);
        if (!r.rows[0]) throw new RequestError(404, "Conversation not found.");
        return r.rows[0].id;
      }
      return (await c.query("insert into public.assistant_conversations (business_id, user_id, mode) values ($1, $2, $3) returning id", [this.businessId, this.userId, mode])).rows[0].id;
    });
  }

  async addUserMessage(conversationId: string, text: string): Promise<StoredMessage> {
    return this.as(async (c) =>
      (await c.query("insert into public.assistant_messages (conversation_id, role, content) values ($1, 'user', $2) returning id, role, content, structured_data, created_at", [conversationId, text])).rows[0],
    );
  }

  /** Like the Edge Function's service client: only for Muyiwa's replies. */
  async addAssistantMessage(conversationId: string, text: string, data: AssistantData): Promise<StoredMessage> {
    return (
      await this.pool.query(
        "insert into public.assistant_messages (conversation_id, role, content, structured_data) values ($1, 'assistant', $2, $3) returning id, role, content, structured_data, created_at",
        [conversationId, text, JSON.stringify(data)],
      )
    ).rows[0];
  }

  async recentMessages(conversationId: string, limit: number): Promise<StoredMessage[]> {
    return this.as(async (c) =>
      (await c.query("select id, role, content, structured_data, created_at from public.assistant_messages where conversation_id = $1 order by created_at desc limit $2", [conversationId, limit])).rows.reverse(),
    );
  }

  async preferences(): Promise<{ assistant_name: string; reply_language: "auto" | "en" | "pcm" | "yo"; auto_save?: boolean } | null> {
    return this.as(async (c) => {
      const r = await c.query("select assistant_name, reply_language from public.user_preferences").catch(() => ({ rows: [] as Record<string, string>[] }));
      const row = r.rows[0];
      if (!row) return this.autoSave === undefined ? null : { assistant_name: "Muyiwa", reply_language: "auto", auto_save: this.autoSave };
      return { assistant_name: row.assistant_name, reply_language: row.reply_language as "auto", ...(this.autoSave === undefined ? {} : { auto_save: this.autoSave }) };
    });
  }

  async latestPending(conversationId: string) {
    return this.as(async (c) => {
      const r = await c.query("select id, kind, preview from public.assistant_pending_operations where conversation_id = $1 and status = 'pending' and expires_at > now() order by created_at desc limit 1", [conversationId]);
      const row = r.rows[0];
      return row ? { operationId: row.id as string, kind: row.kind, preview: row.preview as Record<string, unknown> } : null;
    });
  }

  async addMemory(conversationId: string, subject: string | null, body: string): Promise<boolean> {
    return this.as(async (c) => {
      await c.query("insert into public.assistant_memories (business_id, user_id, kind, subject, body, conversation_id) values ($1, $2, $3, $4, $5, $6)", [this.businessId, this.userId, subject ? "customer_note" : "note", subject, body, conversationId]);
      return true;
    });
  }

  async memories(subject: string | null, limit: number) {
    return this.as(async (c) => {
      const r = subject
        ? await c.query("select subject, body, created_at from public.assistant_memories where business_id = $1 and subject ilike $2 order by created_at desc limit $3", [this.businessId, subject, limit])
        : await c.query("select subject, body, created_at from public.assistant_memories where business_id = $1 order by created_at desc limit $2", [this.businessId, limit]);
      return r.rows.map((x) => ({ subject: x.subject as string | null, body: x.body as string, at: new Date(x.created_at).toISOString() }));
    });
  }

  async conversationDigests(exclude: string, limit: number) {
    return this.as(async (c) => {
      const r = await c.query("select public.list_conversations($1, 20) as r", [this.businessId]);
      return (r.rows[0].r as { id: string; title: string | null; mode: string; updated_at: string; saved_count: number; customers: string[] }[])
        .filter((x) => x.id !== exclude && x.mode === "assistant").slice(0, limit)
        .map((x) => ({ title: x.title, updated_at: x.updated_at, saved_count: Number(x.saved_count), customers: x.customers }));
    });
  }

  async lastReplyLanguage(excludeConversationId: string): Promise<"en" | "pcm" | "yo" | null> {
    return this.as(async (c) => {
      const r = await c.query(
        "select structured_data->>'language' as l from public.assistant_messages where role = 'assistant' and conversation_id <> $1 order by created_at desc limit 1",
        [excludeConversationId],
      );
      const l = r.rows[0]?.l;
      return l === "en" || l === "pcm" || l === "yo" ? l : null;
    });
  }

  async countRecentUserMessages(seconds: number): Promise<number> {
    return this.as(async (c) =>
      Number((await c.query("select count(*) from public.assistant_messages where role = 'user' and created_at > now() - make_interval(secs => $1)", [seconds])).rows[0].count),
    );
  }

  async rpc<T>(fn: AllowedRpc, args: Record<string, unknown>): Promise<RpcResult<T>> {
    if (!(ALLOWED_RPCS as readonly string[]).includes(fn)) throw new Error(`rpc ${fn} not allowed`);
    this.rpcCalls.push(fn);
    const keys = Object.keys(args);
    const params = keys.map((k, i) => `${k} => $${i + 1}`).join(", ");
    const values = keys.map((k) => (args[k] !== null && typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k]));
    try {
      return await this.as(async (c) => {
        if (TABLE_FUNCTIONS.has(fn)) return { data: (await c.query(`select * from public.${fn}(${params})`, values)).rows as T, error: null };
        return { data: (await c.query(`select public.${fn}(${params}) as r`, values)).rows[0].r as T, error: null };
      });
    } catch (e) {
      const err = e as { code?: string; message: string; hint?: string };
      return { data: null, error: { code: err.code, message: err.message, hint: err.hint ?? null } };
    }
  }

  async claimTurn(clientTurnId: string, conversationId: string, kind: "voice" | "text" | "decision"): Promise<TurnClaim> {
    try {
      return await this.as(async (c) =>
        (await c.query("select public.assistant_claim_turn($1, $2, $3) as r", [clientTurnId, conversationId, kind])).rows[0].r,
      );
    } catch (e) {
      const err = e as { hint?: string; message: string };
      if (err.hint === "conversation_not_found") throw new RequestError(404, "Conversation not found.");
      if (err.hint === "turn_mismatch" || err.hint === "turn_attempts_exceeded" || err.hint === "turn_busy") throw new RequestError(409, err.message);
      throw e;
    }
  }

  async completeTurn(
    clientTurnId: string,
    status: "completed" | "failed",
    response: TurnRecord | null,
    final?: { stage: string; detail?: string | null },
  ): Promise<void> {
    await this.as((c) =>
      c.query("select public.assistant_complete_turn($1, $2, $3, $4, $5)", [
        clientTurnId, status, response ? JSON.stringify(response) : null, final?.stage ?? null, final?.detail ?? null,
      ]),
    );
  }

  /** Progress calls in the order the database received them (tests inspect this). */
  progressLog: { turn: string; stage: string; detail: string | null }[] = [];
  failProgress = false;

  async reportProgress(clientTurnId: string, stage: string, detail: string | null, lang: string | null): Promise<void> {
    if (this.failProgress) throw new Error("progress down");
    this.progressLog.push({ turn: clientTurnId, stage, detail });
    await this.as((c) => c.query("select public.assistant_turn_progress($1, $2, $3, $4)", [clientTurnId, stage, detail, lang]));
  }

  async speakableMessage(messageId: string): Promise<StoredMessage | null> {
    return this.as(async (c) =>
      (await c.query("select id, role, content, structured_data, created_at from public.assistant_messages where id = $1", [messageId])).rows[0] ?? null,
    );
  }

  async turnRow(clientTurnId: string): Promise<{ status: string; stage: string; seq: number; events: { seq: number; stage: string; detail?: string }[] } | null> {
    return this.as(async (c) =>
      (await c.query("select status, stage, seq, events from public.assistant_turns where client_turn_id = $1", [clientTurnId])).rows[0] ?? null,
    );
  }

  async agentTask(taskId: string): Promise<AgentTaskRow | null> {
    return this.as(async (c) =>
      (await c.query("select id, client_task_id, conversation_id, kind, params, request, status from public.agent_tasks where id = $1 and user_id = $2", [taskId, this.userId])).rows[0] ?? null,
    );
  }

  async activeAgentTasks(): Promise<AgentTaskRow[]> {
    return this.as(async (c) =>
      (await c.query("select id, client_task_id, conversation_id, kind, params, request, status from public.agent_tasks where user_id = $1 and status not in ('completed','failed','cancelled') order by created_at desc limit 5", [this.userId])).rows,
    );
  }

  async turnConversation(clientTurnId: string): Promise<string | null> {
    return this.as(async (c) =>
      (await c.query("select conversation_id from public.assistant_turns where client_turn_id = $1", [clientTurnId])).rows[0]?.conversation_id ?? null,
    );
  }

  async messagesByIds(conversationId: string, ids: string[]): Promise<StoredMessage[]> {
    return this.as(async (c) =>
      (await c.query(
        "select id, role, content, structured_data, created_at from public.assistant_messages where conversation_id = $1 and id = any($2::uuid[]) order by created_at",
        [conversationId, ids],
      )).rows,
    );
  }
}

/** Scripted model: returns queued responses (objects, raw strings or failures) and counts calls. */
export class ScriptedProvider implements IntentProvider {
  readonly name = "scripted";
  readonly model = "test-model";
  calls: ProviderRequest[] = [];
  private queue: ProviderResult[] = [];

  push(...results: (ProviderResult | Record<string, unknown>)[]) {
    for (const r of results) this.queue.push("ok" in r && typeof r.ok === "boolean" ? (r as ProviderResult) : { ok: true, raw: r });
    return this;
  }

  /** Optional hook to observe timing (e.g. that nothing is called during recording). */
  onCall?: (req: ProviderRequest) => void;

  async extract(req: ProviderRequest): Promise<ProviderResult> {
    this.calls.push(req);
    this.onCall?.(req);
    const next = this.queue.shift();
    if (!next) throw new Error("ScriptedProvider: no response queued");
    return next;
  }
}

/**
 * Gives a trader an established conversation language (language locking): an
 * earlier conversation whose last reply was in `lang`. New chats inherit it.
 */
export async function establishLanguage(store: MuyiwaStore, lang: "en" | "pcm" | "yo"): Promise<void> {
  const conv = await store.ensureConversation(null);
  await store.addAssistantMessage(conv, "…", { type: "info", language: lang });
}
