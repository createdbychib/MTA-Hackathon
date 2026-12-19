"use client";

// Muyiwa's live work, shown as ONE updating assistant bubble (not a stream of
// messages), plus small controls for his spoken replies.
// Every line comes from a backend progress event; before the first event
// arrives (or if live updates are disconnected) only "Sending…" is shown.

import { Check, ChevronDown, Loader2, Square, Volume2, VolumeX, X } from "lucide-react";
import { useMuyiwa, type ActiveTask } from "@/components/muyiwa/muyiwa-provider";
import { taskHeadline, taskSteps, type TaskState } from "@/lib/muyiwa/tasks";
import { usePrefs } from "@/components/prefs/prefs-provider";

/** Activity text follows the APP language (Igbo/Hausa: English until reviewed labels exist). */
function useTaskLang(): "en" | "pcm" | "yo" {
  const l = usePrefs().prefs.uiLanguage;
  return l === "pcm" || l === "yo" ? l : "en";
}
import type { SpeakMode } from "@/lib/voice/speaker";
import { cn } from "@/lib/utils";
import type { StoredMessage } from "@/types/muyiwa";

function StepList({ task, compact = false }: { task: TaskState; compact?: boolean }) {
  const steps = taskSteps(task, useTaskLang());
  return (
    <ol className={cn("space-y-1", compact ? "text-xs" : "text-[13px]")}>
      {steps.map((s) => (
        <li key={s.key} className={cn("flex items-center gap-2", s.state === "failed" ? "text-danger-700" : s.state === "current" ? "text-ink" : "text-ink-muted")}>
          {s.state === "done" && <Check className="h-3.5 w-3.5 shrink-0 text-brand-600" aria-hidden />}
          {s.state === "current" && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-600" aria-hidden />}
          {s.state === "failed" && <X className="h-3.5 w-3.5 shrink-0" aria-hidden />}
          <span>{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

/** The single "Muyiwa is working" bubble for the active task. */
export function TaskActivity({ active, compact = false }: { active: ActiveTask; compact?: boolean }) {
  const t = active.task;
  const lang = useTaskLang();
  const headline = t ? taskHeadline(t, lang) : active.kind === "voice" ? "Sending your recording…" : active.kind === "decision" ? "Sending…" : "Sending to Muyiwa…";
  return (
    <div role="status" aria-live="polite" className={cn(compact ? "space-y-2" : "rounded-2xl rounded-tl-md border border-line bg-surface px-4 py-2.5")}>
      <p className={cn("flex items-center gap-2 font-medium text-ink", compact ? "text-sm" : "text-[15px]")}>
        {(!t || t.status === "processing") && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-brand-600" aria-hidden />}
        {headline}
      </p>
      {t && t.events.length > 1 && (
        <div className={compact ? "" : "mt-2"}>
          <StepList task={t} compact={compact} />
        </div>
      )}
    </div>
  );
}

/** Collapsed "how I did this" under a finished reply. */
export function TaskDetails({ task }: { task: TaskState }) {
  const steps = taskSteps(task, useTaskLang());
  if (steps.length < 2) return null;
  return (
    <details className="group mt-1.5 text-xs text-ink-muted">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30">
        <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden />
        {steps.length} steps
      </summary>
      <div className="mt-1.5 pl-1">
        <StepList task={task} compact />
      </div>
    </details>
  );
}

/** Play / stop for one reply, plus "tap to hear" when the browser blocked autoplay. */
export function SpeakControl({ message }: { message: StoredMessage }) {
  const m = useMuyiwa();
  const d = message.structured_data;
  if (message.role !== "assistant" || d?.speech === null || d?.voice) return null;
  const mine = m.speaker.messageId === message.id;
  const playing = mine && m.speaker.status === "playing";
  const loading = mine && m.speaker.status === "loading";
  const blocked = mine && m.speaker.status === "blocked";
  const notice = m.speaker.notice?.messageId === message.id ? m.speaker.notice.text : null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => (playing || loading ? m.stopSpeaking() : m.replay(message.id))}
        aria-label={playing || loading ? "Stop speaking" : "Play this reply"}
        className={cn(
          "inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30",
          blocked ? "bg-brand-600 text-white hover:bg-brand-700" : "text-ink-muted hover:bg-canvas hover:text-ink",
        )}
      >
        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : playing ? <Square className="h-3 w-3 fill-current" aria-hidden /> : <Volume2 className="h-3.5 w-3.5" aria-hidden />}
        {blocked ? "Tap to hear" : playing ? "Stop" : loading ? "Loading voice…" : "Play"}
      </button>
      {notice && <span className="text-xs text-ink-muted">{notice}</span>}
    </div>
  );
}

const NEXT: Record<SpeakMode, SpeakMode> = { auto: "on", on: "off", off: "auto" };
const MODE_LABEL: Record<SpeakMode, string> = {
  auto: "Voice replies: when I speak",
  on: "Voice replies: always",
  off: "Voice replies: off",
};

/** Cycles automatic spoken replies: when you speak (default) → always → off. Saved on this device. */
export function VoiceRepliesToggle() {
  const m = useMuyiwa();
  const mode = m.speaker.mode;
  return (
    <button
      type="button"
      onClick={() => m.setVoiceReplies(NEXT[mode])}
      title={MODE_LABEL[mode]}
      aria-label={`${MODE_LABEL[mode]}. Tap to change.`}
      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-xs font-medium text-ink hover:bg-canvas focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30"
    >
      {mode === "off" ? <VolumeX className="h-4 w-4 text-ink-muted" aria-hidden /> : <Volume2 className="h-4 w-4 text-brand-600" aria-hidden />}
      <span className="hidden sm:inline">{mode === "auto" ? "Voice: auto" : mode === "on" ? "Voice: on" : "Voice: off"}</span>
    </button>
  );
}
