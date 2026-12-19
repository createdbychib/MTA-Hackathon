import type { Metadata } from "next";
import { Interpreter } from "@/components/interpreter/interpreter";
import { getAccountContext } from "@/lib/data/account";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { StoredMessage } from "@/types/muyiwa";

export const metadata: Metadata = { title: "Interpreter" };

export default async function InterpreterPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const account = await getAccountContext();
  let id: string | null = null;
  let messages: StoredMessage[] = [];
  if (account.status === "ready" && c && /^[0-9a-f-]{36}$/i.test(c)) {
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      const { data: conv } = await supabase.from("assistant_conversations").select("id").eq("id", c).eq("user_id", account.user.id).maybeSingle();
      if (conv) {
        id = conv.id;
        const { data: rows } = await supabase.from("assistant_messages").select("id, role, content, structured_data, created_at").eq("conversation_id", conv.id).order("created_at", { ascending: true }).limit(200);
        messages = (rows ?? []) as unknown as StoredMessage[];
      }
    }
  }
  return <Interpreter initialConversationId={id} initialMessages={messages} />;
}
