"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Languages, TriangleAlert, CornerDownRight, HelpCircle, LifeBuoy, Loader2, PencilLine, Plus, SendHorizontal, Sparkles, Square, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { ErrorNote, MuyiwaCard, ProposalCard } from "@/components/assistant/muyiwa-cards";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { MicButton } from "@/components/muyiwa/voice-dock";
import { AgentTaskPanel } from "@/components/muyiwa/agent-task-panel";
import { SpeakControl, TaskActivity, TaskDetails, VoiceRepliesToggle } from "@/components/muyiwa/task-activity";
import { AgentIdentity } from "@/components/muyiwa/agent-identity";
import { usePrefs } from "@/components/prefs/prefs-provider";
import { LanguagePanel } from "@/components/muyiwa/language-panel";
import { cn } from "@/lib/utils";
import type { PendingStatus, StoredMessage } from "@/types/muyiwa";
import { NAIJA_ATTRIBUTION } from "../../../supabase/functions/_shared/muyiwa/speech/naijallm-stt";



const EXAMPLES = [
  "Mama Tunde bought goods worth 50k, she paid 20k",
  "I spend 3k for transport today",
  "Elo ni Mama Tunde je mi?",
  "I received 10 bags of rice",
  "Who owes me?",
  "Remind Mama Tunde to pay",
];

/** Small, honest notes on HOW a reply was produced (instant rules, a backup AI service, an updated card). */
function ReplyBadges({ d }: { d: NonNullable<StoredMessage["structured_data"]> }) {
  const chips: { icon: React.ReactNode; text: string; tone?: "warn" }[] = [];
  if (d.path === "fast") chips.push({ icon: <Zap className="h-3 w-3" aria-hidden />, text: "Instant · understood without AI" });
  if (d.served_by?.transcribed_by) chips.push({ icon: <LifeBuoy className="h-3 w-3" aria-hidden />, text: "Heard by a backup speech service — check names and amounts", tone: "warn" });
  else if (d.served_by?.degraded) chips.push({ icon: <LifeBuoy className="h-3 w-3" aria-hidden />, text: "Answered by a backup AI service" });
  if (d.autosaved) chips.push({ icon: <Check className="h-3 w-3" aria-hidden />, text: "Saved to your records — confirmed by the database" });
  if (d.save_failed) chips.push({ icon: <TriangleAlert className="h-3 w-3" aria-hidden />, text: "Save failed — nothing was recorded. Tap Save to retry", tone: "warn" });
  if (d.interp) chips.push({ icon: <Languages className="h-3 w-3" aria-hidden />, text: "Translation only — no record was made" });
  if (d.amended) chips.push({ icon: <PencilLine className="h-3 w-3" aria-hidden />, text: "Card updated with your correction" });
  if (!chips.length) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1.5">
      {chips.map((c) => (
        <span key={c.text} className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]", c.tone === "warn" ? "bg-warning-50 text-warning-700" : "bg-canvas text-ink-subtle")}>
          {c.icon}
          {c.text}
        </span>
      ))}
    </div>
  );
}

function Avatar() {
  // The same identity as everywhere else, small and still (no state: past messages don't "work").
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/agent/muyiwa-96.webp" alt="" width={32} height={32} className="mt-0.5 h-8 w-8 shrink-0 select-none" draggable={false} />;
}

export function AssistantChat({
  configured,
  initialConversationId,
  initialMessages,
  initialStatuses,
  explicit,
}: {
  configured: boolean;
  initialConversationId: string | null;
  initialMessages: StoredMessage[];
  initialStatuses: Record<string, PendingStatus>;
  explicit?: boolean;
}) {
  const m = useMuyiwa();
  const { t, prefs } = usePrefs();
  const { messages, statuses, sending, busyOp, voice, activeTask } = m;
  const error = m.textError;
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { hydrate } = m;

  useEffect(() => {
    hydrate({ conversationId: initialConversationId, messages: initialMessages, statuses: initialStatuses, explicit });
  }, [hydrate, initialConversationId, initialMessages, initialStatuses, explicit]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, sending, voice.state, activeTask?.task?.seq]);

  async function send(text: string) {
    const content = text.trim();
    if (!content) return;
    setDraft("");
    const ok = await m.sendText(content);
    if (!ok) setDraft(content); // keep the trader's input
    inputRef.current?.focus();
  }
  const decide = m.decide;
  function newChat() {
    m.newChat();
    inputRef.current?.focus();
  }

  const last = messages[messages.length - 1];
  const quickReplies = last?.role === "assistant" && last.structured_data?.type === "clarification" ? last.structured_data.quick_replies ?? [] : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-line bg-surface px-4 py-3 md:px-8">
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          <AgentIdentity agent={m.agent} name={m.assistantName} size={44} />
          <div className="min-w-0 flex-1">
            <h1 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{m.assistantName}</h1>
            {m.agent.stage === "idle" || m.agent.stage === "awaiting_confirmation" ? (
              <LanguagePanel />
            ) : (
              <p className="truncate text-xs text-ink-muted" aria-live="polite">{m.agent.label}</p>
            )}
          </div>
          {prefs.interactionMode === "voice" && <button
            type="button"
            onClick={m.startLive}
            disabled={m.agent.busy}
            title={t("chat.liveHint")}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-ink px-3.5 text-[13px] font-semibold text-white transition-[transform,opacity] duration-150 hover:bg-ink/90 active:scale-[0.97] disabled:opacity-40"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[#2fd28f]" aria-hidden />
            {t("chat.live")}
          </button>}
          <VoiceRepliesToggle />
          <Button variant="secondary" size="sm" onClick={newChat} disabled={!messages.length || sending || Boolean(activeTask)}>
            <Plus className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">{t("chat.newChat")}</span>
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-8" aria-live="polite">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          <div className="flex gap-2.5">
            <Avatar />
            <div className="max-w-[85%] rounded-2xl rounded-tl-md border border-line bg-surface px-4 py-2.5 text-[15px] leading-relaxed text-ink">
              {t("chat.intro")}
            </div>
          </div>

          {!configured && <Notice tone="warning">Connect Supabase to talk to Muyiwa.</Notice>}
          {m.degraded.includes("gemini") && (
            <Notice tone="warning">Muyiwa&apos;s main AI service is busy right now, so a backup may answer. Your records, cards and confirmations work exactly as usual.</Notice>
          )}

          {messages.length === 0 && configured && (
            <div className="rounded-[var(--radius-card)] border border-dashed border-line-strong bg-surface/60 p-4">
              <div className="flex items-center gap-2 text-sm font-medium text-ink">
                <Sparkles className="h-4 w-4 text-brand-600" aria-hidden /> Try saying
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => {
                      setDraft(ex);
                      inputRef.current?.focus();
                    }}
                    className="rounded-full border border-line bg-surface px-3 py-1.5 text-left text-sm text-ink hover:border-brand-200 hover:bg-brand-50"
                  >
                    {ex}
                  </button>
                ))}
              </div>
              <p className="mt-3 text-xs text-ink-muted">
                Muyiwa saves a record when you clearly tell it to, or after you tap Save on its card — and only reports it saved once the database confirms. Sending messages is always your call. You can also use{" "}
                <Link href="/records" className="font-medium text-brand-700 hover:underline">
                  Records
                </Link>
                .
              </p>
            </div>
          )}

          {messages.map((msg, i) => {
            if (msg.role === "user") {
              // A transcript produced by NaijaLLM must carry its attribution (NaijaLLM terms of use).
              const byNaija = messages[i + 1]?.structured_data?.transcribed_by === "naijallm";
              return (
                <div key={msg.id} className="flex flex-col items-end">
                  <div className={cn("max-w-[80%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-ink px-4 py-2.5 text-[15px] leading-relaxed text-white", msg.id.startsWith("local-") && "opacity-70")}>
                    {msg.content}
                  </div>
                  {byNaija && <p className="mt-1 max-w-[80%] text-right text-[11px] leading-snug text-ink-subtle">{NAIJA_ATTRIBUTION}</p>}
                </div>
              );
            }
            const d = msg.structured_data;
            const isError = d?.type === "error";
            const isQuestion = d?.type === "clarification";
            return (
              <div key={msg.id} className="flex gap-2.5">
                <Avatar />
                <div className="min-w-0 max-w-[85%]">
                  <div
                    className={cn(
                      "whitespace-pre-wrap break-words rounded-2xl rounded-tl-md border px-4 py-2.5 text-[15px] leading-relaxed",
                      isError ? "border-danger-200 bg-danger-50 text-danger-700" : "border-line bg-surface text-ink",
                    )}
                  >
                    {isQuestion && <HelpCircle className="mr-1.5 inline h-4 w-4 -translate-y-px text-brand-600" aria-label="Question" />}
                    {msg.content}
                  </div>
                  {isError && <ErrorNote />}
                  {d && <ReplyBadges d={d} />}
                  {d?.general && <p className="mt-1 text-[11px] leading-snug text-ink-subtle">{t("chat.generalNote")}</p>}
                  <SpeakControl message={msg} />
                  {d?.card?.type === "proposal" ? (
                    <ProposalCard
                      card={d.card}
                      status={statuses[d.card.operation_id] ?? "pending"}
                      busy={busyOp === d.card.operation_id}
                      onConfirm={() => decide(d.card!.type === "proposal" ? d.card!.operation_id : "", "confirm")}
                      onCancel={() => decide(d.card!.type === "proposal" ? d.card!.operation_id : "", "cancel")}
                    />
                  ) : d?.card ? (
                    <MuyiwaCard card={d.card} />
                  ) : null}
                  {(() => {
                    const task = m.taskFor(msg.id);
                    return task ? <TaskDetails task={task} /> : null;
                  })()}
                </div>
              </div>
            );
          })}

          {m.agentTask && (
            <div className="flex gap-2.5">
              <Avatar />
              <div className="min-w-0 max-w-[85%] flex-1">
                <AgentTaskPanel />
              </div>
            </div>
          )}

          {activeTask && !m.agentTask && (
            <div className="flex gap-2.5">
              <Avatar />
              <div className="min-w-0 max-w-[85%]">
                <TaskActivity active={activeTask} />
              </div>
            </div>
          )}

          {/* Typed while Muyiwa was busy: sent in order once the current request finishes. */}
          {m.queue.map((q, i) => (
            <div key={q.id} className="flex flex-col items-end">
              <div className="flex max-w-[80%] items-start gap-2 rounded-2xl rounded-br-md border border-dashed border-ink/30 bg-ink/[0.04] px-4 py-2.5 text-[15px] leading-relaxed text-ink">
                <span className="whitespace-pre-wrap break-words">{q.text}</span>
                <button type="button" onClick={() => m.removeQueued(q.id)} aria-label="Remove from queue" className="-mr-1 mt-0.5 rounded-full p-0.5 text-ink-subtle hover:bg-ink/10 hover:text-ink">
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </div>
              <p className="mt-1 flex items-center gap-1 text-[11px] text-ink-subtle">
                {q.urgent ? <><CornerDownRight className="h-3 w-3" aria-hidden />Correction · runs next</> : i === 0 ? "Next" : `Waiting · ${i + 1} in line`}
              </p>
            </div>
          ))}

          {quickReplies.length === 0 && !sending && !activeTask && last?.role === "assistant" && (last.structured_data?.suggestions?.length ?? 0) > 0 && (
            <div className="flex flex-wrap gap-2 pl-10" role="group" aria-label="Follow-ups">
              {last.structured_data!.suggestions!.map((q) => (
                <button key={q} type="button" onClick={() => send(q)} className="rounded-full border border-line bg-surface px-3 py-1.5 text-sm text-ink hover:border-brand-200 hover:bg-brand-50">
                  {q}
                </button>
              ))}
            </div>
          )}
          {quickReplies.length > 0 && !sending && (
            <div className="flex flex-wrap gap-2 pl-10" role="group" aria-label="Suggested answers">
              {quickReplies.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => send(q)}
                  className="rounded-full border border-brand-200 bg-brand-50 px-3 py-1.5 text-sm font-medium text-brand-700 hover:bg-brand-100"
                >
                  {q}
                </button>
              ))}
            </div>
          )}
          <div ref={endRef} />
        </div>
      </div>

      <div className="shrink-0 border-t border-line bg-surface px-4 py-3 md:px-8">
        {error && (
          <div className="mx-auto mb-2 max-w-3xl">
            <Notice tone="danger">{error}</Notice>
          </div>
        )}
        {/* Voice first: the microphone is the main control; typing is secondary. */}
        <div className="relative mx-auto mb-2.5 flex max-w-3xl flex-col items-center gap-1.5">
          <MicButton size="xl" />
          {(m.agent.busy && m.agent.stage !== "listening" && !busyOp) || m.agent.stage === "speaking" || m.agent.stage === "responding" ? (
            <button
              type="button"
              onClick={m.interrupt}
              className="absolute right-0 top-1/2 inline-flex h-9 -translate-y-1/2 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-[13px] font-semibold text-ink shadow-sm transition-transform duration-100 hover:bg-canvas active:scale-[0.97] md:right-4"
              aria-label="Stop Muyiwa"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden />Stop
            </button>
          ) : null}
          <p className="text-xs text-ink-muted" aria-hidden>
            {m.agent.stage === "listening" ? t("chat.tapWhenDone") : m.agent.stage === "idle" ? (prefs.interactionMode === "text" ? "Typing mode — switch to Voice from the ⋯ menu" : t("chat.tapToSpeak")) : m.agent.label}
          </p>
        </div>
        <form
          className="mx-auto flex max-w-3xl items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          <label htmlFor="muyiwa-input" className="sr-only">
            Message Muyiwa
          </label>
          <textarea
            id="muyiwa-input"
            ref={inputRef}
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(draft);
              }
            }}
            placeholder={configured ? (m.agent.busy ? "Type to add, correct (\"actually…\") or stop" : t("chat.typeInstead")) : "Supabase is not configured"}
            maxLength={1000}
            disabled={!configured}
            className="max-h-36 min-h-10 flex-1 resize-none rounded-xl border border-line bg-canvas px-3.5 py-2 text-[15px] leading-6 text-ink placeholder:text-ink-subtle focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-canvas"
          />
          {draft.trim() && (
            <Button type="submit" size="icon" className="h-10 w-10 rounded-xl" disabled={!configured || m.queue.length >= 5} aria-label={t("chat.send")}>
              {sending ? <Loader2 className="h-[18px] w-[18px] animate-spin" aria-hidden /> : <SendHorizontal className="h-[18px] w-[18px]" aria-hidden />}
            </Button>
          )}
        </form>
      </div>
    </div>
  );
}
