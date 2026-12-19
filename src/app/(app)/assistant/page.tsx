import type { Metadata } from "next";
import { AssistantChat } from "@/components/assistant/assistant-chat";
import { getAccountContext } from "@/lib/data/account";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { PendingStatus, StoredMessage } from "@/types/muyiwa";

export const metadata: Metadata = { title: "Muyiwa" };

/** Restores the trader's latest conversation (messages + live card status) from the database. */
async function loadLatestConversation(businessId: string, userId: string, wanted?: string) {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { id: null, messages: [], statuses: {} };
  // A conversation picked from History (?c=…), else the latest ASSISTANT conversation (interpreter
  // sessions are separate). Before migration 17 the mode column does not exist: fall back to "latest".
  const base = () => supabase.from("assistant_conversations").select("id").eq("business_id", businessId).eq("user_id", userId);
  let conv: { id: string } | null = null;
  if (wanted && /^[0-9a-f-]{36}$/i.test(wanted)) {
    conv = (await base().eq("id", wanted).maybeSingle()).data;
  }
  if (!conv) {
    const r = await base().eq("mode", "assistant").order("updated_at", { ascending: false }).limit(1).maybeSingle();
    conv = r.error ? (await base().order("updated_at", { ascending: false }).limit(1).maybeSingle()).data : r.data;
  }
  if (!conv) return { id: null, messages: [], statuses: {} };

  const { data: rows } = await supabase
    .from("assistant_messages")
    .select("id, role, content, structured_data, created_at")
    .eq("conversation_id", conv.id)
    .order("created_at", { ascending: false })
    .limit(60);
  const messages = ((rows ?? []) as unknown as StoredMessage[]).reverse();

  const opIds = messages.map((m) => m.structured_data?.operation_id).filter((x): x is string => !!x);
  const statuses: Record<string, PendingStatus> = {};
  if (opIds.length) {
    const { data: ops } = await supabase.from("assistant_pending_operations").select("id, status").in("id", opIds);
    for (const op of ops ?? []) statuses[op.id] = op.status;
  }
  return { id: conv.id, messages, statuses };
}

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const account = await getAccountContext();
  const ready = account.status === "ready";
  const conv = ready ? await loadLatestConversation(account.business.id, account.user.id, c) : { id: null, messages: [], statuses: {} };
  return (
    <AssistantChat
      configured={ready}
      initialConversationId={conv.id}
      initialMessages={conv.messages}
      initialStatuses={conv.statuses}
      explicit={Boolean(c && conv.id === c)}
    />
  );
}
