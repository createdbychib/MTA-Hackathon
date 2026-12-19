// MuyiwaStore backed by Supabase.
//  - `user` client carries the trader's JWT: every read/write is subject to RLS
//    and the in-function membership checks.
//  - `service` client is used ONLY to insert Muyiwa's own chat replies (clients
//    may not write assistant-role messages) after ownership of the conversation
//    has been verified with the user client.
import type { SupabaseClient } from "@supabase/supabase-js";
import { RequestError } from "../_shared/muyiwa/engine.ts";
import {
  type AgentTaskRow,
  ALLOWED_RPCS,
  type AllowedRpc,
  type AssistantData,
  type FinalStage,
  type Lang,
  type MuyiwaStore,
  type OperationKind,
  type ProgressStage,
  type RpcResult,
  type StoredMessage,
  type TurnClaim,
  type TurnKind,
  type TurnRecord,
} from "../_shared/muyiwa/types.ts";

const MESSAGE_COLUMNS = "id, role, content, structured_data, created_at";

export class SupabaseStore implements MuyiwaStore {
  private verified = new Set<string>();

  constructor(
    private readonly user: SupabaseClient,
    private readonly service: SupabaseClient,
    readonly businessId: string,
    readonly userId: string,
  ) {}

  async ensureConversation(conversationId: string | null, mode: "assistant" | "interpreter" = "assistant"): Promise<string> {
    if (conversationId) {
      const { data, error } = await this.user
        .from("assistant_conversations")
        .select("id")
        .eq("id", conversationId)
        .eq("business_id", this.businessId)
        .eq("user_id", this.userId)
        .maybeSingle();
      if (error) throw new Error("conversation lookup failed");
      if (!data) throw new RequestError(404, "Conversation not found.");
      this.verified.add(data.id);
      return data.id;
    }
    const { data, error } = await this.user
      .from("assistant_conversations")
      .insert({ business_id: this.businessId, user_id: this.userId, ...(mode === "interpreter" ? { mode } : {}) })
      .select("id")
      .single();
    if (error || !data) throw new Error("conversation create failed");
    this.verified.add(data.id);
    return data.id;
  }

  async addUserMessage(conversationId: string, text: string): Promise<StoredMessage> {
    const { data, error } = await this.user
      .from("assistant_messages")
      .insert({ conversation_id: conversationId, role: "user", content: text })
      .select(MESSAGE_COLUMNS)
      .single();
    if (error || !data) throw new Error("message insert failed");
    await this.user.from("assistant_conversations").update({ title: text.slice(0, 60) }).eq("id", conversationId).is("title", null);
    return data as StoredMessage;
  }

  async addAssistantMessage(conversationId: string, text: string, data: AssistantData): Promise<StoredMessage> {
    if (!this.verified.has(conversationId)) throw new Error("conversation not verified");
    const { data: row, error } = await this.service
      .from("assistant_messages")
      .insert({ conversation_id: conversationId, role: "assistant", content: text, structured_data: data })
      .select(MESSAGE_COLUMNS)
      .single();
    if (error || !row) throw new Error(`assistant message insert failed: ${error?.code ?? "-"} ${String(error?.message ?? "no row").slice(0, 100)}`);
    await this.service.from("assistant_conversations").update({ updated_at: new Date().toISOString() }).eq("id", conversationId);
    return row as StoredMessage;
  }

  async recentMessages(conversationId: string, limit: number): Promise<StoredMessage[]> {
    const { data, error } = await this.user
      .from("assistant_messages")
      .select(MESSAGE_COLUMNS)
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw new Error("history load failed");
    return ((data ?? []) as StoredMessage[]).reverse();
  }

  async preferences(): Promise<{ assistant_name: string; reply_language: "auto" | Lang; auto_save?: boolean } | null> {
    try {
      // RLS: own row only. Missing table (migration 10 not applied) or no row → null, never an error.
      // auto_save arrives with migration 17: if the column is missing, read without it (default: on).
      let withSave = true;
      let res = await this.user.from("user_preferences").select("assistant_name, reply_language, auto_save").maybeSingle();
      if (res.error) {
        withSave = false;
        res = await this.user.from("user_preferences").select("assistant_name, reply_language").maybeSingle();
      }
      const { data, error } = res;
      if (error || !data) return null;
      const d = data as { assistant_name?: unknown; reply_language?: unknown; auto_save?: unknown };
      const name = typeof d.assistant_name === "string" && /^[\p{L}][\p{L} .'-]{0,23}$/u.test(d.assistant_name.trim()) ? d.assistant_name.trim() : "Muyiwa";
      const rl = d.reply_language;
      return { assistant_name: name, reply_language: rl === "en" || rl === "pcm" || rl === "yo" ? rl : "auto", ...(withSave ? { auto_save: d.auto_save !== false } : {}) };
    } catch {
      return null;
    }
  }

  async latestPending(conversationId: string) {
    const { data, error } = await this.user
      .from("assistant_pending_operations")
      .select("id, kind, preview")
      .eq("conversation_id", conversationId)
      .eq("status", "pending")
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as { id: string; kind: string; preview: Record<string, unknown> };
    return { operationId: row.id, kind: row.kind as OperationKind, preview: row.preview };
  }

  async addMemory(conversationId: string, subject: string | null, body: string): Promise<boolean> {
    const { error } = await this.user.from("assistant_memories").insert({
      business_id: this.businessId,
      user_id: this.userId,
      kind: subject ? "customer_note" : "note",
      subject,
      body: body.slice(0, 400),
      conversation_id: conversationId,
    });
    return !error;
  }

  async memories(subject: string | null, limit: number) {
    let q = this.user.from("assistant_memories").select("subject, body, created_at").eq("business_id", this.businessId).order("created_at", { ascending: false }).limit(limit);
    if (subject) q = q.ilike("subject", subject.replace(/[%_]/g, ""));
    const { data, error } = await q;
    if (error || !data) return [];
    return (data as { subject: string | null; body: string; created_at: string }[]).map((r) => ({ subject: r.subject, body: r.body, at: r.created_at }));
  }

  async conversationDigests(excludeConversationId: string, limit: number) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.user.rpc as any)("list_conversations", { p_business_id: this.businessId, p_limit: limit + 3 });
    if (error || !Array.isArray(data)) return [];
    return (data as { id: string; title: string | null; mode: string; updated_at: string; saved_count: number; customers: string[] }[])
      .filter((c) => c.id !== excludeConversationId && c.mode === "assistant")
      .slice(0, limit)
      .map((c) => ({ title: c.title, updated_at: c.updated_at, saved_count: Number(c.saved_count ?? 0), customers: c.customers ?? [] }));
  }

  async lastReplyLanguage(excludeConversationId: string): Promise<Lang | null> {
    // RLS limits this to the caller's own conversations.
    const { data, error } = await this.user
      .from("assistant_messages")
      .select("structured_data")
      .eq("role", "assistant")
      .neq("conversation_id", excludeConversationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    const l = (data as { structured_data: { language?: unknown } | null }).structured_data?.language;
    return l === "en" || l === "pcm" || l === "yo" ? l : null;
  }

  async countRecentUserMessages(seconds: number): Promise<number> {
    const since = new Date(Date.now() - seconds * 1000).toISOString();
    const { count, error } = await this.user
      .from("assistant_messages")
      .select("id", { count: "exact", head: true })
      .eq("role", "user")
      .gte("created_at", since);
    if (error) return 0;
    return count ?? 0;
  }

  async rpc<T>(fn: AllowedRpc, args: Record<string, unknown>): Promise<RpcResult<T>> {
    if (!(ALLOWED_RPCS as readonly string[]).includes(fn)) throw new Error(`rpc ${fn} is not allowed`);
    const { data, error } = await this.user.rpc(fn, args);
    return { data: (data as T) ?? null, error: error ? { code: error.code, message: error.message, hint: error.hint } : null };
  }

  async claimTurn(clientTurnId: string, conversationId: string, kind: TurnKind): Promise<TurnClaim> {
    const { data, error } = await this.user.rpc("assistant_claim_turn", {
      p_client_turn_id: clientTurnId,
      p_conversation_id: conversationId,
      p_kind: kind,
    });
    if (error) {
      if (error.hint === "conversation_not_found") throw new RequestError(404, "Conversation not found.");
      if (error.hint === "turn_mismatch" || error.hint === "turn_attempts_exceeded" || error.hint === "turn_busy") {
        throw new RequestError(409, error.message);
      }
      throw new Error("turn claim failed");
    }
    return data as TurnClaim;
  }

  async completeTurn(clientTurnId: string, status: "completed" | "failed", response: TurnRecord | null, final?: FinalStage): Promise<void> {
    const { error } = await this.user.rpc("assistant_complete_turn", {
      p_client_turn_id: clientTurnId,
      p_status: status,
      p_response: response,
      p_stage: final?.stage ?? null,
      p_detail: final?.detail ?? null,
    });
    if (error) throw new Error(`turn completion failed: ${error.code ?? "-"} ${error.hint ?? ""}`.trim());
  }

  async reportProgress(clientTurnId: string, stage: ProgressStage, detail: string | null, lang: Lang | null): Promise<void> {
    const { error } = await this.user.rpc("assistant_turn_progress", {
      p_client_turn_id: clientTurnId,
      p_stage: stage,
      p_detail: detail,
      p_lang: lang,
    });
    if (error) throw new Error(`progress failed: ${error.code ?? "-"}`);
  }

  async speakableMessage(messageId: string): Promise<StoredMessage | null> {
    // User client: RLS limits this to messages in the caller's own conversations.
    const { data, error } = await this.user.from("assistant_messages").select(MESSAGE_COLUMNS).eq("id", messageId).maybeSingle();
    if (error) throw new Error("message lookup failed");
    return (data as StoredMessage | null) ?? null;
  }

  async messagesByIds(conversationId: string, ids: string[]): Promise<StoredMessage[]> {
    if (!ids.length) return [];
    const { data, error } = await this.user
      .from("assistant_messages")
      .select(MESSAGE_COLUMNS)
      .eq("conversation_id", conversationId)
      .in("id", ids.slice(0, 10))
      .order("created_at", { ascending: true });
    if (error) throw new Error("history load failed");
    return (data ?? []) as StoredMessage[];
  }

  async turnConversation(clientTurnId: string): Promise<string | null> {
    const { data } = await this.user
      .from("assistant_turns")
      .select("conversation_id")
      .eq("user_id", this.userId)
      .eq("client_turn_id", clientTurnId)
      .maybeSingle();
    return (data?.conversation_id as string | undefined) ?? null;
  }

  async agentTask(taskId: string): Promise<AgentTaskRow | null> {
    const { data } = await this.user
      .from("agent_tasks")
      .select("id, client_task_id, conversation_id, kind, params, request, status, instruction_version")
      .eq("id", taskId)
      .eq("user_id", this.userId)
      .maybeSingle();
    return (data as AgentTaskRow | null) ?? null;
  }

  async businessName(): Promise<string | null> {
    const { data } = await this.user.from("businesses").select("name").eq("id", this.businessId).maybeSingle();
    return (data as { name?: string } | null)?.name ?? null;
  }

  /** Service-role RPC for the provider ledger (migration 16). Never used for trader data. */
  serviceRpc = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await this.service.rpc(fn, args);
    return { data, error };
  };

  async activeAgentTasks(): Promise<AgentTaskRow[]> {
    const { data } = await this.user
      .from("agent_tasks")
      .select("id, client_task_id, conversation_id, kind, params, request, status, instruction_version")
      .eq("user_id", this.userId)
      .not("status", "in", "(completed,failed,cancelled)")
      .order("created_at", { ascending: false })
      .limit(5);
    return (data as AgentTaskRow[] | null) ?? [];
  }
}
