"use client";

// The agent's real plan, as the database knows it: each line is a planned step; a tick means the database
// recorded that step as finished. Pause and Cancel take effect at the next step, and the text says so.
// Neither changes a financial record: analysis tasks only read.

import { useEffect, useState } from "react";
import { Check, Circle, Loader2, Pause, Play, X } from "lucide-react";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { usePrefs } from "@/components/prefs/prefs-provider";
import { isInterrupted, statusText, taskLines, taskTitle } from "@/lib/muyiwa/agent-task";
import { cn } from "@/lib/utils";

export function AgentTaskPanel() {
  const m = useMuyiwa();
  const l = usePrefs().prefs.uiLanguage;
  const lang = l === "pcm" || l === "yo" ? l : "en";
  const t = m.agentTask;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(id); }, []);
  if (!t) return null;
  const interrupted = isInterrupted(t, now);
  // An interrupted task is not working on anything: no step shows as running.
  const lines = taskLines(t, lang).map((l) => (interrupted && l.state === "current" ? { ...l, state: "waiting" as const } : l));
  const paused = t.status === "paused" || interrupted;
  const stopping = t.control !== "none" && !interrupted;
  const labels = {
    pause: { en: "Pause", pcm: "Pause", yo: "Dúró" }[lang],
    resume: { en: "Resume", pcm: "Continue", yo: "Tẹ̀síwájú" }[lang],
    cancel: { en: "Cancel", pcm: "Cancel", yo: "Fagilé" }[lang],
  };
  return (
    <section aria-label={taskTitle(t.kind, lang)} className="rounded-2xl border border-line bg-surface px-4 py-3">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-2">
        {!paused && t.status !== "queued" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-brand-600" aria-hidden /> : <Pause className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />}
        <div className="min-w-[9rem] flex-1">
          <h2 className="truncate text-[15px] font-medium text-ink">{taskTitle(t.kind, lang)}</h2>
          <p className="text-xs text-ink-muted" role="status" aria-live="polite">{statusText(t, lang, interrupted)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {paused ? (
            <button type="button" onClick={() => void m.resumeAgentTask()} disabled={m.agent.busy} className="inline-flex h-8 items-center gap-1 rounded-full bg-ink px-3 text-xs font-semibold text-white transition-transform active:scale-[0.97] disabled:opacity-40">
              <Play className="h-3.5 w-3.5" aria-hidden />{labels.resume}
            </button>
          ) : (
            <button type="button" onClick={() => void m.controlAgentTask("pause")} disabled={stopping} className="inline-flex h-8 items-center gap-1 rounded-full border border-line px-3 text-xs font-medium text-ink transition-transform hover:bg-canvas active:scale-[0.97] disabled:opacity-40">
              <Pause className="h-3.5 w-3.5" aria-hidden />{labels.pause}
            </button>
          )}
          <button type="button" onClick={() => void m.controlAgentTask("cancel")} disabled={t.control === "cancel" && !interrupted} className="inline-flex h-8 items-center gap-1 rounded-full border border-line px-3 text-xs font-medium text-ink transition-transform hover:bg-canvas active:scale-[0.97] disabled:opacity-40">
            <X className="h-3.5 w-3.5" aria-hidden />{labels.cancel}
          </button>
        </div>
      </header>
      {lines.length > 0 && (
        <ol className="mt-2.5 space-y-1 text-[13px]">
          {lines.map((s) => (
            <li key={s.id} className={cn("flex items-center gap-2", s.state === "waiting" ? "text-ink-subtle" : s.state === "current" ? "text-ink" : "text-ink-muted")}>
              {s.state === "done" ? <Check className="h-3.5 w-3.5 shrink-0 text-brand-600" aria-hidden /> : s.state === "current" ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-600" aria-hidden /> : <Circle className="h-3 w-3 shrink-0" aria-hidden />}
              <span>{s.label}</span>
            </li>
          ))}
        </ol>
      )}
      {m.agentTaskError && <p className="mt-2 text-xs text-danger-700" role="alert">{m.agentTaskError}</p>}
    </section>
  );
}
