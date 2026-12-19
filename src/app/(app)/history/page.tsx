import type { Metadata } from "next";
import Link from "next/link";
import { Languages, MessageCircle } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { getAccountContext } from "@/lib/data/account";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Conversations" };

type Row = { id: string; title: string | null; mode: "assistant" | "interpreter"; updated_at: string; message_count: number; saved_count: number; customers: string[] | null; last_text: string | null };

const when = new Intl.DateTimeFormat("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" });

/**
 * Conversation history: what was SAID, kept apart from the ledger. A conversation is not a record —
 * "records saved" counts only operations the database confirmed from that conversation.
 */
export default async function HistoryPage() {
  const account = await getAccountContext();
  let rows: Row[] = [];
  let problem: string | null = null;
  if (account.status === "ready") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = supabase ? await supabase.rpc("list_conversations", { p_business_id: account.business.id, p_limit: 60 }) : { data: null, error: null };
    if (error) problem = "Conversation history needs the latest database update (migration 17) before it can be listed.";
    else rows = (Array.isArray(data) ? data : []) as unknown as Row[];
  }
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-6 md:px-8 md:py-8">
      <PageHeader title="Conversations" description="Everything you've said to Muyiwa. Saved records live in Records." />
      {problem && <Notice tone="warning">{problem}</Notice>}
      {account.status !== "ready" && <Notice tone="warning">Connect Supabase to see your conversations.</Notice>}
      {account.status === "ready" && !problem && rows.length === 0 && <Notice>No conversations yet. Say hello to Muyiwa and it will show up here.</Notice>}
      <ul className="space-y-2.5">
        {rows.map((r) => {
          const interp = r.mode === "interpreter";
          const Icon = interp ? Languages : MessageCircle;
          return (
            <li key={r.id}>
              <Link href={interp ? `/interpreter?c=${r.id}` : `/assistant?c=${r.id}`} className="block focus-visible:outline-none">
                <Card className="flex gap-3 p-4 transition-colors hover:bg-canvas">
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700">
                    <Icon className="h-[18px] w-[18px]" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="truncate text-[15px] font-semibold text-ink">{r.title || (interp ? "Interpreter session" : "Conversation")}</p>
                      <time className="shrink-0 text-xs text-ink-subtle" dateTime={r.updated_at}>{when.format(new Date(r.updated_at))}</time>
                    </div>
                    {r.last_text && <p className="mt-0.5 line-clamp-2 text-sm text-ink-muted">{r.last_text}</p>}
                    <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-ink-subtle">
                      <span>{interp ? "Interpreter · nothing recorded" : `${r.saved_count} record${r.saved_count === 1 ? "" : "s"} saved`}</span>
                      <span>{r.message_count} messages</span>
                      {r.customers && r.customers.length > 0 && <span>{r.customers.slice(0, 3).join(", ")}</span>}
                    </p>
                  </div>
                </Card>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
