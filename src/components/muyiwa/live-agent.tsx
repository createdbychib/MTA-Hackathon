"use client";

// Live Agent mode: talk without tapping. The microphone re-opens by itself after
// each reply (MuyiwaProvider's loop); local voice detection decides when a
// sentence ends; only then is that one recording sent. After the chosen idle
// time Muyiwa sleeps: the conversation microphone is released and, if the
// trader set up a wake phrase on this device, audio is checked locally for that
// phrase only (nothing recorded or sent). Everything shown here comes from the
// shared agent lifecycle and the stored conversation.
// Privacy: the mic state is always visible and truthful; Pause releases the
// microphone; hiding the tab pauses. Nothing listens in the background.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Ear, Keyboard, Moon, Pause, Play, Square, Sun, X } from "lucide-react";
import { usePrefs as usePrefsStore } from "@/components/prefs/prefs-provider";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { usePrefs } from "@/components/prefs/prefs-provider";
import { AgentIdentity } from "@/components/muyiwa/agent-identity";
import { ProposalCard } from "@/components/assistant/muyiwa-cards";
import { cn } from "@/lib/utils";

export function LiveAgent() {
  const m = useMuyiwa();
  const { t } = usePrefs();
  const router = useRouter();
  const endRef = useRef<HTMLButtonElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const on = m.liveMode === "listening" || m.liveMode === "waking";
  const sleeping = m.liveMode === "sleeping";
  const phrase = m.wakeModel?.phrase ?? "";
  const listening = m.voice.state === "recording";

  // Leaving the app (tab hidden / app backgrounded) pauses: never listen in the background.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") m.pauseLive();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [m]);


  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") m.endLive();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [m]);

  const lastUser = [...m.messages].reverse().find((x) => x.role === "user");
  const lastReply = [...m.messages].reverse().find((x) => x.role === "assistant");
  const card = lastReply?.structured_data?.card?.type === "proposal" ? lastReply.structured_data.card : null;
  const cardStatus = card ? m.statuses[card.operation_id] ?? "pending" : null;
  const showGreeting = m.liveGreeting && !lastUser && (m.agent.stage === "idle" || m.agent.stage === "listening");
  const title =
    m.agent.stage === "sleeping"
      ? m.wakeModel
        ? t("live.sleeping", { phrase })
        : t("live.sleepingNoWake")
      : m.liveMode === "paused" && m.agent.stage === "idle"
        ? t("live.paused")
        : showGreeting
          ? m.liveGreeting
          : m.agent.stage === "listening" && m.voice.speechDetected
            ? t("voice.listeningPause")
            : m.agent.label;
  const canInterrupt = m.speaker.status === "playing" || m.speaker.status === "loading";
  // The status line says exactly what the microphone is doing.
  const micStatus = m.micUse === "conversation" ? t("live.micOn") : m.micUse === "wake_only" ? t("live.micWakeOnly", { phrase }) : m.liveMode === "paused" ? t("live.paused") : t("live.micOff");
  const identityAction = sleeping ? m.wakeLive : canInterrupt ? m.stopSpeaking : undefined;

  // Compact by design: a bottom panel above the navigation bar (never the whole screen), so the
  // dashboard or page stays visible behind it. It collapses to a small pill; the task keeps running.
  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        aria-label={`${m.assistantName}: ${m.agent.label}. Open`}
        className="live fixed bottom-[calc(5.4rem+env(safe-area-inset-bottom))] right-3 z-[70] flex max-w-[70vw] items-center gap-2 rounded-full bg-[#071a14]/95 py-1.5 pl-1.5 pr-4 text-white shadow-2xl backdrop-blur md:bottom-6 md:right-6"
      >
        <AgentIdentity agent={m.agent} name={m.assistantName} size={36} onDark levels={m.audioLevels} />
        <span className="min-w-0 truncate text-[13px] font-medium" aria-live="polite">{m.agent.label}</span>
        <span className={cn("h-2 w-2 shrink-0 rounded-full", m.micUse === "conversation" ? "bg-[#2fd28f]" : "bg-white/40", on && listening && "live-dot")} aria-hidden />
      </button>
    );
  }

  return (
    <div
      role="dialog"
      aria-label={`${m.assistantName} — ${t("live.title")}`}
      className="live fixed inset-x-2 bottom-[calc(5.4rem+env(safe-area-inset-bottom))] z-[70] flex max-h-[min(26rem,52dvh)] flex-col overflow-hidden rounded-3xl bg-[#071a14]/97 text-white shadow-[0_20px_60px_rgba(0,0,0,0.35)] backdrop-blur md:inset-x-auto md:bottom-6 md:right-6 md:w-[24rem]"
    >
      <div className="flex items-center gap-3 px-3 pt-3">
        <button
          type="button"
          onClick={identityAction}
          aria-label={sleeping ? `${t("live.wake")} — ${m.assistantName}` : canInterrupt ? `${t("voice.cancel")} — ${m.agent.label}` : m.agent.label}
          className={cn("shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40", !identityAction && "cursor-default")}
          tabIndex={identityAction ? 0 : -1}
        >
          <AgentIdentity agent={m.agent} name={m.assistantName} size={52} levels={m.audioLevels} onDark />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold leading-tight" aria-live="polite">{title}</p>
          <p className="mt-0.5 flex items-center gap-1.5 truncate text-[12px] text-white/55">
            <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", m.micUse === "conversation" ? "bg-[#2fd28f]" : m.micUse === "wake_only" ? "bg-[#8fa3c7]" : "bg-white/40", on && listening && "live-dot")} aria-hidden />
            {micStatus}
          </p>
        </div>
        <button type="button" onClick={() => setCollapsed(true)} aria-label="Minimise" className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.07] text-white/80 hover:bg-white/[0.12]">
          <ChevronDown className="h-5 w-5" aria-hidden />
        </button>
        <button ref={endRef} type="button" onClick={m.endLive} aria-label={t("live.end")} className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.07] text-white/80 hover:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50">
          <X className="h-5 w-5" aria-hidden />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-2 pt-3">
        {lastUser && (
          <p className="line-clamp-2 text-[13px] text-white/50">
            {t("live.youSaid")}: “{lastUser.content}”
          </p>
        )}
        {lastReply && !showGreeting && <p className="line-clamp-5 text-[15px] leading-snug text-white/90">{lastReply.content}</p>}
        {lastReply?.structured_data?.autosaved && <p className="text-[12px] font-medium text-[#2fd28f]">✓ Saved</p>}

        {card && cardStatus === "pending" && (
          <div className="text-ink">
            <ProposalCard
              card={card}
              status={cardStatus}
              busy={m.busyOp === card.operation_id}
              onConfirm={() => m.decide(card.operation_id, "confirm")}
              onCancel={() => m.decide(card.operation_id, "cancel")}
            />
          </div>
        )}

        {m.liveMode === "paused" && m.voice.state === "error" && m.voice.error && <p className="text-sm text-[#fda29b]">{m.voice.error.message}</p>}
        {sleeping && !m.wakeModel && <p className="text-xs text-white/55">{t("live.wakeTip")}</p>}
        {sleeping && m.wakeError && <p className="text-sm text-[#fda29b]">{m.wakeError}</p>}
        {m.deviceNotice && <p className="text-sm text-[#fec84b]">{m.deviceNotice}</p>}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2 px-3 pb-3 pt-1">
        {sleeping ? (
          <ControlButton onClick={m.wakeLive} icon={Sun} label={t("live.wake")} />
        ) : (
          <ControlButton onClick={on ? m.pauseLive : m.resumeLive} icon={on ? Pause : Play} label={on ? t("live.pause") : t("live.resume")} />
        )}
        {(m.agent.stage === "speaking" || m.agent.stage === "responding" || (m.agent.busy && m.agent.stage !== "listening" && !m.busyOp)) && (
          <ControlButton onClick={m.interrupt} icon={Square} label="Stop" />
        )}
        {on && !m.agent.busy && m.agent.stage !== "awaiting_confirmation" && <ControlButton onClick={m.sleepLive} icon={Moon} label={t("live.sleep")} />}
        <BargeInToggle />
        <ControlButton
          onClick={() => {
            m.endLive();
            router.push("/assistant");
            setTimeout(() => document.getElementById("muyiwa-input")?.focus(), 300);
          }}
          icon={Keyboard}
          label={t("live.type")}
        />
      </div>
    </div>
  );
}

function ControlButton({ onClick, icon: Icon, label, tone }: { onClick(): void; icon: typeof Pause; label: string; tone?: "end" }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex h-10 items-center justify-center gap-1.5 rounded-xl px-3.5 text-[14px] font-medium transition-[background-color,transform] duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50",
        tone === "end" ? "bg-[#d92d20]/90 text-white hover:bg-[#d92d20]" : "bg-white/[0.08] text-white hover:bg-white/[0.13]",
      )}
    >
      <Icon className="h-[18px] w-[18px]" aria-hidden />
      {label}
    </button>
  );
}

/** "Talk over Muyiwa": keep listening while it speaks (this browser only; best with headphones). */
function BargeInToggle() {
  const { prefs, update } = usePrefsStore();
  return (
    <button
      type="button"
      onClick={() => update({ bargeIn: !prefs.bargeIn })}
      aria-pressed={prefs.bargeIn}
      title="Keep listening while Muyiwa speaks, so you can talk over it. Works best with headphones."
      className={cn(
        "flex h-10 items-center justify-center gap-1.5 rounded-xl px-3.5 text-[14px] font-medium transition-[background-color,transform] duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50",
        prefs.bargeIn ? "bg-white text-[#111]" : "bg-white/[0.08] text-white hover:bg-white/[0.13]",
      )}
    >
      <Ear className="h-[18px] w-[18px]" aria-hidden />
      Talk over
    </button>
  );
}
