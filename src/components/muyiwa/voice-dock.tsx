"use client";

// The microphone button used on the chat page. Everywhere else Muyiwa is the floating bubble (muyiwa-orb.tsx).

import { Loader2, Mic, Square } from "lucide-react";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { usePrefs } from "@/components/prefs/prefs-provider";
import { cn } from "@/lib/utils";

/**
 * The microphone. Reads the shared agent lifecycle: it can start a recording only
 * when Muyiwa is not busy, and finishes the recording while listening. Starting a
 * recording silences any spoken reply first (handled by startVoice).
 */
export function MicButton({ className, size = "lg" }: { className?: string; size?: "xl" | "lg" | "md" }) {
  const { voice, agent, startVoice, finishVoice } = useMuyiwa();
  const { prefs } = usePrefs();
  const recording = voice.state === "recording";
  const busy = agent.busy && !recording;
  if (prefs.interactionMode === "text" && !recording) return null; // typing mode: no mic on screen
  return (
    <button
      type="button"
      onClick={recording ? finishVoice : startVoice}
      disabled={busy}
      aria-label={recording ? "Finish speaking" : "Speak to Muyiwa"}
      aria-pressed={recording}
      data-stage={agent.stage}
      className={cn(
        "relative flex shrink-0 items-center justify-center rounded-full text-white shadow-lg transition-[background-color,transform] duration-150 focus:outline-none focus-visible:ring-4 focus-visible:ring-brand-500/30 active:scale-95 disabled:opacity-60",
        size === "xl" ? "h-16 w-16" : size === "lg" ? "h-14 w-14" : "h-11 w-11 rounded-xl shadow-none",
        recording ? "bg-danger-600 hover:bg-danger-700" : "bg-brand-600 hover:bg-brand-700",
        className,
      )}
    >
      {recording && (
        // Real microphone level (0..1) from the recorder; no fake pulse.
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-full bg-danger-500 opacity-30 transition-transform duration-75 motion-reduce:hidden"
          style={{ transform: `scale(${1 + agent.level * 0.45})` }}
        />
      )}
      <span className="relative">
        {busy ? (
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        ) : recording ? (
          <Square className="h-5 w-5 fill-current" aria-hidden />
        ) : (
          <Mic className={size === "xl" ? "h-7 w-7" : "h-6 w-6"} aria-hidden />
        )}
      </span>
    </button>
  );
}
