"use client";

// Muyiwa as a floating bubble you can put anywhere on the screen (Prototype 1.6).
//
// • Drag it anywhere. It tracks the finger 1:1, keeps the flick's momentum, and a spring settles it on the
//   nearest edge (it never hides behind the header or the bottom bar). Where you leave it is remembered
//   on this device (side + height only: a harmless layout preference).
// • Tap: talk. Tapping while Muyiwa is speaking or working interrupts him at once and starts listening
//   (nothing already saved is touched). Long-press: open the panel without listening. Hands-free "Live"
//   mode, "Talk over" (barge-in) and typing live in the panel.
// • The panel is a small glass card anchored to the bubble, never the whole screen: the page behind stays
//   visible. It shows what he heard, what he said, a card to approve when one is waiting, and
//   suggestions for the page you are on.
// Everything shown comes from the shared agent lifecycle and the stored conversation.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ChevronDown, Ear, Keyboard, Mic, Moon, Pause, Play, Radio, Send, Square, Sun, X } from "lucide-react";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { usePrefs } from "@/components/prefs/prefs-provider";
import { AgentIdentity } from "@/components/muyiwa/agent-identity";
import { TaskActivity } from "@/components/muyiwa/task-activity";
import { MuyiwaCard, ProposalCard } from "@/components/assistant/muyiwa-cards";
import { barsFromBands, barsFromEnvelope } from "@/lib/voice/eq";
import {
  clamp,
  isSettled,
  parsePlace,
  placeToPosition,
  positionToPlace,
  releaseVelocity,
  restingPlace,
  stepSpring,
  trackWithResistance,
  type Bounds,
  type Sample,
  type Side,
  type Spring,
  type Vec,
} from "@/lib/ui/orb-physics";
import { cn } from "@/lib/utils";

const SIZE = 60;
const STORAGE_KEY = "mta.orb.place";
const TAP_SLOP = 6; // px of movement before a touch becomes a drag
const LONG_PRESS_MS = 480;
const AUTO_CLOSE_MS = 9000;

/** Where the bubble may rest: clear of the header, the bottom bar and (on desktop) the sidebar. */
function boundsNow(): Bounds {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const desktop = vw >= 768;
  return { minX: desktop ? 256 + 14 : 10, maxX: vw - SIZE - 10, minY: desktop ? 16 : 64, maxY: vh - SIZE - (desktop ? 22 : 106) };
}

/** Pages that already have their own full-screen conversation controls. */
const OWN_CONTROLS = ["/assistant", "/interpreter"];

type Chip = { text: string; send: string };
const CHIPS: Record<string, { en: Chip[]; pcm?: Chip[]; yo?: Chip[] }> = {
  home: {
    en: [
      { text: "How did yesterday go?", send: "How did yesterday go?" },
      { text: "Who owes me money?", send: "Who owes me money?" },
      { text: "Will my rice last?", send: "Should I restock rice?" },
    ],
    pcm: [
      { text: "How yesterday go?", send: "How did yesterday go?" },
      { text: "Who dey owe me?", send: "Who owes me money?" },
      { text: "My rice go reach?", send: "Should I restock rice?" },
    ],
    yo: [
      { text: "Báwo ni lánàá ṣe lọ?", send: "How did yesterday go?" },
      { text: "Ta ni ń jẹ mí ní gbèsè?", send: "Who owes me money?" },
    ],
  },
  records: {
    en: [
      { text: "Open the first sale", send: "Open the first sale" },
      { text: "Scroll down", send: "Scroll down" },
      { text: "Remove my last expense", send: "Remove my last expense" },
      { text: "Today's summary", send: "Today's summary" },
    ],
    pcm: [
      { text: "Last 5 sales", send: "Show my last 5 sales" },
      { text: "Comot my last expense", send: "Remove my last expense" },
    ],
  },
  customers: {
    en: [
      { text: "Who owes me most?", send: "Who owes me the most?" },
      { text: "Search for Juwon", send: "Search for Juwon" },
      { text: "Check my stock", send: "Check my stock" },
      { text: "Remind my top debtor", send: "Help me remind my biggest debtor to pay" },
    ],
    pcm: [
      { text: "Who dey owe me pass?", send: "Who owes me the most?" },
      { text: "Check my stock", send: "Check my stock" },
    ],
  },
  summary: {
    en: [
      { text: "Better than last week?", send: "Is this week better than last week?" },
      { text: "What will I sell next week?", send: "What will I sell next week?" },
      { text: "Why did expenses change?", send: "Why did my expenses change?" },
    ],
  },
  analytics: {
    en: [
      { text: "Best-selling product", send: "Which product sells best?" },
      { text: "Who stopped buying?", send: "Who has stopped buying from me?" },
    ],
  },
  default: {
    en: [
      { text: "How much did I sell today?", send: "How much did I sell today?" },
      { text: "Who owes me money?", send: "Who owes me money?" },
      { text: "What's the weather today?", send: "What's the weather today?" },
    ],
    pcm: [
      { text: "How much I sell today?", send: "How much did I sell today?" },
      { text: "Who dey owe me?", send: "Who owes me money?" },
    ],
  },
};
function chipsFor(path: string, lang: "en" | "pcm" | "yo"): Chip[] {
  const key = path.startsWith("/home") ? "home" : path.startsWith("/records") ? "records" : path.startsWith("/customers") ? "customers" : path.startsWith("/summary") ? "summary" : path.startsWith("/analytics") ? "analytics" : "default";
  const set = CHIPS[key];
  return (lang === "yo" ? set.yo : lang === "pcm" ? set.pcm : undefined) ?? set.en;
}

export function MuyiwaOrb() {
  const m = useMuyiwa();
  const { prefs, update, t } = usePrefs();
  const pathname = usePathname();
  const router = useRouter();
  const textMode = prefs.interactionMode === "text";
  const liveOn = m.liveMode !== "off";
  const hidden = OWN_CONTROLS.some((p) => pathname === p || pathname.startsWith(`${p}/`)) && !liveOn;

  // ── Position (kept in refs: dragging never re-renders React) ───────────
  const wrapRef = useRef<HTMLDivElement>(null);
  const glowRef = useRef<HTMLDivElement>(null);
  const pos = useRef<Vec>({ x: -200, y: -200 });
  const side = useRef<Side>("r");
  const anim = useRef(0);
  const [ready, setReady] = useState(false);
  const [anchor, setAnchor] = useState<{ side: Side; below: boolean; x: number; y: number; vw: number; vh: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const apply = useCallback(() => {
    const el = wrapRef.current;
    if (el) el.style.transform = `translate3d(${pos.current.x}px, ${pos.current.y}px, 0)`;
  }, []);
  const publishAnchor = useCallback(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setAnchor({ side: pos.current.x + SIZE / 2 < vw / 2 ? "l" : "r", below: pos.current.y + SIZE / 2 < vh / 2, x: pos.current.x, y: pos.current.y, vw, vh });
  }, []);
  const save = useCallback(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(positionToPlace(pos.current, side.current, boundsNow())));
    } catch {
      /* private mode: the position just is not remembered */
    }
  }, []);

  useLayoutEffect(() => {
    let place = null as ReturnType<typeof parsePlace>;
    try {
      place = parsePlace(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null"));
    } catch {
      place = null;
    }
    place ??= { side: "r", y: 1 };
    side.current = place.side;
    pos.current = placeToPosition(place, boundsNow());
    apply();
    publishAnchor();
    setReady(true);
  }, [apply, publishAnchor]);

  useEffect(() => {
    const onResize = () => {
      const b = boundsNow();
      const p = positionToPlace(pos.current, side.current, b);
      pos.current = placeToPosition(p, b);
      apply();
      publishAnchor();
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [apply, publishAnchor]);

  const reduced = useRef(false);
  useEffect(() => {
    reduced.current = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  }, []);

  /** Spring to a target, starting from the CURRENT on-screen position and the release velocity (no seam, interruptible). */
  const flyTo = useCallback(
    (target: Vec, v: Vec) => {
      cancelAnimationFrame(anim.current);
      if (reduced.current) {
        pos.current = target;
        apply();
        publishAnchor();
        save();
        return;
      }
      let sx: Spring = { x: pos.current.x, v: v.x };
      let sy: Spring = { x: pos.current.y, v: v.y };
      let last = performance.now();
      const tick = (now: number) => {
        const dt = Math.min(0.032, (now - last) / 1000);
        last = now;
        sx = stepSpring(sx, target.x, dt, 0.4, 0.82);
        sy = stepSpring(sy, target.y, dt, 0.4, 0.82);
        pos.current = { x: sx.x, y: sy.x };
        apply();
        if (isSettled(sx, target.x) && isSettled(sy, target.y)) {
          pos.current = target;
          apply();
          publishAnchor();
          save();
          return;
        }
        anim.current = requestAnimationFrame(tick);
      };
      anim.current = requestAnimationFrame(tick);
    },
    [apply, publishAnchor, save],
  );
  useEffect(() => () => cancelAnimationFrame(anim.current), []);

  // ── Panel ───────────────────────────────────────────────────────────────
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const touched = useRef(Date.now());
  const poke = () => {
    touched.current = Date.now();
  };

  const lastAssistant = useMemo(() => [...m.messages].reverse().find((x) => x.role === "assistant"), [m.messages]);
  const lastUser = useMemo(() => [...m.messages].reverse().find((x) => x.role === "user"), [m.messages]);
  const card = lastAssistant?.structured_data?.card;
  const proposal = card?.type === "proposal" ? card : null;
  const proposalStatus = proposal ? m.statuses[proposal.operation_id] ?? "pending" : null;
  const waitingOnYou = proposal && proposalStatus === "pending";

  // A new reply, a question to answer or a task opens the panel; it tucks itself away again when nothing needs you.
  const lastReplyId = lastAssistant?.id ?? null;
  const seenReply = useRef<string | null>(lastReplyId);
  // While Muyiwa works the page himself, the panel steps aside so you can watch; a caption says what he's doing.
  const [actingText, setActingText] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ text: string; done: boolean }>).detail;
      setOpen(false);
      setActingText(d.text);
      if (timer) clearTimeout(timer);
      if (d.done) timer = setTimeout(() => setActingText(null), 2600);
    };
    window.addEventListener("muyiwa:acting", on);
    return () => {
      window.removeEventListener("muyiwa:acting", on);
      if (timer) clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    if (lastReplyId?.startsWith("local-screen")) {
      seenReply.current = lastReplyId;
      return;
    }
    if (lastReplyId && lastReplyId !== seenReply.current && !hidden) {
      setOpen(true);
      poke();
    }
    seenReply.current = lastReplyId;
  }, [lastReplyId, hidden]);
  useEffect(() => {
    if (m.voice.state === "recording" || m.activeTask || m.voice.state === "error") {
      setOpen(true);
      poke();
    }
  }, [m.voice.state, m.activeTask]);
  // Tap or touch anywhere outside the panel and the bubble → the panel retracts (unless recording or a card waits on you).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t || wrapRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      if (m.voice.state === "recording" || waitingOnYou) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, m.voice.state, waitingOnYou]);
  useEffect(() => {
    if (!open) return;
    const h = setInterval(() => {
      const idle = m.agent.stage === "idle" || m.agent.stage === "completed";
      if (idle && !waitingOnYou && !liveOn && !draft && document.activeElement !== inputRef.current && Date.now() - touched.current > AUTO_CLOSE_MS) setOpen(false);
    }, 1000);
    return () => clearInterval(h);
  }, [open, m.agent.stage, waitingOnYou, liveOn, draft]);

  // ── Live Mode housekeeping (moved here from the old full-width panel) ───
  useEffect(() => {
    if (!liveOn) return;
    const onHide = () => {
      if (document.visibilityState === "hidden") m.pauseLive(); // never listen in the background
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [liveOn, m]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (m.voice.state === "recording") m.cancelVoice();
      else if (liveOn) m.endLive();
      else setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [m, liveOn]);

  // ── Audio-reactive glow: real microphone / speech loudness, written straight to the DOM ──
  const levelsRef = useRef(m.audioLevels);
  levelsRef.current = m.audioLevels;
  const glowing = m.agent.stage === "listening" || m.agent.stage === "speaking";
  useEffect(() => {
    const el = glowRef.current;
    if (!el) return;
    if (!glowing || reduced.current) {
      el.style.setProperty("--g", "0");
      return;
    }
    let raf = 0;
    let cur = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const lv = levelsRef.current();
      let target = 0;
      if (lv) {
        const bars = lv.kind === "mic" ? barsFromBands(lv.bands, 8) : barsFromEnvelope(lv.envelope, lv.time, 8);
        target = bars.reduce((a, b) => a + b, 0) / bars.length;
      }
      cur += (target - cur) * (target > cur ? 0.5 : 0.14);
      el.style.setProperty("--g", cur.toFixed(3));
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [glowing]);

  // ── The orb's gestures ─────────────────────────────────────────────────
  const drag = useRef<{ id: number; sx: number; sy: number; ox: number; oy: number; moved: boolean; hist: Sample[]; long: boolean; timer: ReturnType<typeof setTimeout> | null } | null>(null);

  const speakingOrBusy = m.speaker.status === "playing" || m.speaker.status === "loading" || (m.agent.busy && m.voice.state !== "recording");
  const tap = () => {
    poke();
    if (textMode) {
      setOpen((o) => !o);
      if (!open) setTimeout(() => inputRef.current?.focus(), 60);
      return;
    }
    if (liveOn) {
      // In hands-free mode the bubble is a manual override: stop talking, or wake it up.
      if (m.liveMode === "sleeping") m.wakeLive();
      else if (speakingOrBusy) m.interrupt();
      else setOpen((o) => !o);
      return;
    }
    if (m.voice.state === "recording") {
      m.finishVoice();
      return;
    }
    // Anything in progress yields to the trader at once: his voice, a request in flight, a running analysis.
    // startVoice() also silences speech and aborts an in-flight request itself; interrupt() adds the analysis.
    if (speakingOrBusy && !m.busyOp) m.interrupt();
    setOpen(true);
    m.startVoice();
  };

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    cancelAnimationFrame(anim.current); // grab it mid-flight
    e.currentTarget.setPointerCapture(e.pointerId);
    const d = {
      id: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      ox: pos.current.x,
      oy: pos.current.y,
      moved: false,
      hist: [{ x: e.clientX, y: e.clientY, t: performance.now() }] as Sample[],
      long: false,
      timer: null as ReturnType<typeof setTimeout> | null,
    };
    d.timer = setTimeout(() => {
      if (drag.current === d && !d.moved) {
        d.long = true;
        navigator.vibrate?.(8);
        setOpen(true);
        poke();
        if (!textMode) return;
        setTimeout(() => inputRef.current?.focus(), 60);
      }
    }, LONG_PRESS_MS);
    drag.current = d;
  };
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) > TAP_SLOP) {
      d.moved = true;
      if (d.timer) clearTimeout(d.timer);
      setDragging(true);
      setOpen(false);
    }
    if (!d.moved) return;
    // 1:1 with the finger, respecting where it was grabbed (ox/oy are the offsets at grab time).
    pos.current = trackWithResistance({ x: d.ox + dx, y: d.oy + dy }, boundsNow());
    apply();
    d.hist.push({ x: e.clientX, y: e.clientY, t: performance.now() });
    if (d.hist.length > 12) d.hist.shift();
  };
  const finish = (e: React.PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.timer) clearTimeout(d.timer);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d.moved) {
      setDragging(false);
      const v = releaseVelocity(d.hist);
      const b = boundsNow();
      const r = restingPlace(pos.current, v, b);
      side.current = r.side;
      flyTo(r.target, v);
      return;
    }
    if (!d.long && !cancelled) tap();
  };

  // Keyboard: Enter/Space = tap (button default); arrows with Alt nudge it for people who cannot drag.
  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!e.altKey) return;
    const step = 48;
    const b = boundsNow();
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    const next = { x: clamp(pos.current.x + dx, b.minX, b.maxX), y: clamp(pos.current.y + dy, b.minY, b.maxY) };
    const r = restingPlace(next, { x: 0, y: 0 }, b);
    side.current = r.side;
    flyTo(r.target, { x: 0, y: 0 });
  };

  const send = async (text: string) => {
    const v = text.trim();
    if (!v) return;
    poke();
    setDraft("");
    await m.sendText(v);
  };

  if (hidden) return null;

  const phrase = m.wakeModel?.phrase ?? "";
  const recording = m.voice.state === "recording";
  const sleeping = m.liveMode === "sleeping";
  const on = m.liveMode === "listening" || m.liveMode === "waking";
  const idleLike = m.agent.stage === "idle" || m.agent.stage === "completed";
  const lang = m.replyLanguage ?? prefs.uiLanguage;
  const chips = chipsFor(pathname, lang === "pcm" || lang === "yo" ? lang : "en");
  const statusLine = recording ? (m.voice.speechDetected ? t("voice.listeningPause") : t("voice.listeningSpeak")) : m.agent.label;

  // Panel placement: beside the bubble, on the side with room, inside the safe area.
  const pw = anchor ? Math.min(360, anchor.vw - 20) : 340;
  const panelStyle: React.CSSProperties | undefined = anchor
    ? {
        width: pw,
        [anchor.side === "l" ? "left" : "right"]: anchor.side === "l" ? clamp(anchor.x, 10, anchor.vw - pw - 10) : clamp(anchor.vw - (anchor.x + SIZE), 10, anchor.vw - pw - 10),
        ...(anchor.below
          ? { top: anchor.y + SIZE + 12, maxHeight: Math.max(220, anchor.vh - (anchor.y + SIZE) - (anchor.vw >= 768 ? 34 : 118) - 12) }
          : { bottom: anchor.vh - anchor.y + 12, maxHeight: Math.max(220, anchor.y - (anchor.vw >= 768 ? 20 : 68) - 12) }),
      }
    : undefined;

  return (
    <>
      {open && panelStyle && !dragging && (
        <section
          ref={panelRef}
          role="dialog"
          aria-label={`${m.assistantName}`}
          style={panelStyle}
          onPointerDownCapture={poke}
          onKeyDownCapture={poke}
          className={cn(
            "orb-panel fixed z-[70] flex flex-col overflow-hidden rounded-[26px] border border-white/10 bg-[#06150f]/88 text-white shadow-[0_24px_70px_rgba(0,0,0,0.38)] backdrop-blur-xl backdrop-saturate-150",
            anchor?.side === "l" ? "origin-bottom-left" : "origin-bottom-right",
            anchor?.below && (anchor.side === "l" ? "origin-top-left" : "origin-top-right"),
          )}
        >
          <header className="flex items-center gap-2 px-4 pb-1 pt-3.5">
            <span className={cn("h-2 w-2 shrink-0 rounded-full", recording ? "bg-[#f97066] live-dot" : m.micUse === "conversation" ? "bg-[#2fd28f] live-dot" : "bg-white/35")} aria-hidden />
            <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-white/80" aria-live="polite">
              {sleeping ? (m.wakeModel ? t("live.sleeping", { phrase }) : t("live.sleepingNoWake")) : m.liveMode === "paused" ? t("live.paused") : statusLine}
            </p>
            <button type="button" onClick={() => setOpen(false)} aria-label="Minimise" className="flex h-8 w-8 items-center justify-center rounded-full text-white/70 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50">
              <ChevronDown className="h-[18px] w-[18px]" aria-hidden />
            </button>
          </header>

          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain px-4 pb-2 pt-1">
            {lastUser && (
              <p className="line-clamp-2 text-[12.5px] text-white/45">
                {t("live.youSaid")}: “{lastUser.content}”
              </p>
            )}
            {m.activeTask ? (
              <div className="rounded-2xl bg-white p-3 text-ink">
                <TaskActivity active={m.activeTask} compact />
              </div>
            ) : (
              lastAssistant && <p className="text-[15px] leading-snug text-white/95">{lastAssistant.content}</p>
            )}
            {!m.activeTask && m.peek && lastAssistant?.id === m.peek.messageId && (
              <PeekCard
                peek={m.peek}
                onOpen={(href) => {
                  setOpen(false);
                  m.closePeek();
                  router.push(href);
                }}
              />
            )}
            {!m.activeTask && lastAssistant?.structured_data?.autosaved && <p className="text-[12px] font-medium text-[#2fd28f]">✓ Saved</p>}
            {!m.activeTask && lastAssistant?.structured_data?.general && <p className="text-[11.5px] text-white/40">General answer · not from your records</p>}
            {!m.activeTask && proposal && proposalStatus === "pending" && (
              <div className="rounded-2xl bg-white text-ink">
                <ProposalCard
                  card={proposal}
                  status={proposalStatus}
                  busy={m.busyOp === proposal.operation_id}
                  onConfirm={() => m.decide(proposal.operation_id, "confirm")}
                  onCancel={() => m.decide(proposal.operation_id, "cancel")}
                />
              </div>
            )}
            {!m.activeTask && card && card.type !== "proposal" && (
              <div className="rounded-2xl bg-white text-ink">
                <MuyiwaCard card={card} />
              </div>
            )}
            {m.voice.state === "error" && m.voice.error && (
              <div className="space-y-2">
                <p className="text-sm text-[#fda29b]">{m.voice.error.message}</p>
                <div className="flex gap-2">
                  {m.voice.error.retryable && m.voice.hasRecording && (
                    <button type="button" onClick={m.retryVoice} className="h-9 rounded-xl bg-white px-3 text-[13px] font-medium text-[#111]">
                      {t("voice.retry")}
                    </button>
                  )}
                  <button type="button" onClick={m.resetVoice} className="h-9 rounded-xl bg-white/10 px-3 text-[13px] font-medium text-white">
                    {t("voice.dismiss")}
                  </button>
                </div>
              </div>
            )}
            {m.deviceNotice && <p className="text-[13px] text-[#fec84b]">{m.deviceNotice}</p>}
            {sleeping && m.wakeError && <p className="text-[13px] text-[#fda29b]">{m.wakeError}</p>}
            {!lastAssistant && !m.activeTask && <p className="text-[15px] leading-snug text-white/80">{m.liveGreeting ?? (textMode ? "Type what you need, or say “scroll down”, “open Juwon”, “where is Record sale?”." : "Talk to me. I can record, answer, and work this page for you.")}</p>}

            {idleLike && !waitingOnYou && !recording && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {chips.map((c) => (
                  <button
                    key={c.text}
                    type="button"
                    onClick={() => void send(c.send)}
                    className="rounded-full bg-white/[0.09] px-3 py-1.5 text-[12.5px] text-white/90 transition-colors hover:bg-white/[0.16] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                  >
                    {c.text}
                  </button>
                ))}
              </div>
            )}
          </div>

          {liveOn && (
            <div className="flex items-center justify-end gap-1 px-3 pb-1">
              {sleeping ? (
                <Pill onClick={m.wakeLive} icon={Sun} label={t("live.wake")} />
              ) : (
                <Pill onClick={on ? m.pauseLive : m.resumeLive} icon={on ? Pause : Play} label={on ? t("live.pause") : t("live.resume")} />
              )}
              {on && !m.agent.busy && m.agent.stage !== "awaiting_confirmation" && <Pill onClick={m.sleepLive} icon={Moon} label={t("live.sleep")} />}
              <Pill
                onClick={() => update({ bargeIn: !prefs.bargeIn, bargeInChosen: true })}
                icon={Ear}
                label="Talk over"
                pressed={prefs.bargeIn}
                title="Keep listening while Muyiwa speaks, so you can cut in. Works best with headphones."
              />
              <Pill onClick={m.endLive} icon={X} label={t("live.end")} />
            </div>
          )}

          <form
            className="flex items-center gap-1.5 border-t border-white/10 p-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              void send(draft);
            }}
          >
            <input
              ref={inputRef}
              id="muyiwa-orb-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={recording ? "Listening…" : `Ask ${m.assistantName} or tell him…`}
              disabled={!m.configured || recording}
              autoComplete="off"
              enterKeyHint="send"
              className="h-11 min-w-0 flex-1 rounded-full bg-white/[0.09] px-4 text-[14.5px] text-white placeholder:text-white/40 focus:bg-white/[0.14] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            />
            {draft.trim() ? (
              <RoundButton label="Send" type="submit" tone="light" icon={Send} />
            ) : speakingOrBusy && !recording ? (
              <RoundButton label="Stop" onClick={m.interrupt} tone="danger" icon={Square} fill />
            ) : recording ? (
              <RoundButton label="Finish" onClick={m.finishVoice} tone="danger" icon={Square} fill />
            ) : !textMode && !liveOn ? (
              <RoundButton label="Speak to Muyiwa" onClick={m.startVoice} tone="light" icon={Mic} />
            ) : null}
            {!textMode && !liveOn && !recording && (
              <RoundButton label="Hands-free mode" onClick={() => { m.startLive(); poke(); }} tone="ghost" icon={Radio} />
            )}
            {recording && <RoundButton label={t("voice.cancel")} onClick={m.cancelVoice} tone="ghost" icon={X} />}
            {textMode && (
              <RoundButton
                label="Type"
                onClick={() => {
                  router.push("/assistant");
                  setOpen(false);
                }}
                tone="ghost"
                icon={Keyboard}
              />
            )}
          </form>
        </section>
      )}

      <div
        ref={wrapRef}
        className={cn("orb fixed left-0 top-0 z-[71] touch-none select-none", !ready && "invisible")}
        style={{ width: SIZE, height: SIZE, willChange: "transform" }}
        data-dragging={dragging || undefined}
        data-stage={m.agent.stage}
      >
        {/* Audio-reactive glow behind the face (real mic / speech loudness). */}
        <div ref={glowRef} aria-hidden className="orb-glow pointer-events-none absolute -inset-5 rounded-full" />
        <button
          type="button"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => finish(e, false)}
          onPointerCancel={(e) => finish(e, true)}
          onKeyDown={onKeyDown}
          onContextMenu={(e) => e.preventDefault()}
          aria-label={`${m.assistantName}: ${m.agent.label}. ${textMode ? "Open" : recording ? "Finish speaking" : speakingOrBusy ? "Interrupt and speak" : "Speak"}. Drag to move, or hold Alt and use the arrow keys.`}
          className={cn(
            "orb-body relative flex h-full w-full cursor-grab items-center justify-center rounded-full bg-[#06150f] shadow-[0_10px_30px_rgba(6,21,15,0.45)] ring-1 ring-white/15 transition-[transform,box-shadow] duration-200 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-500/40 active:cursor-grabbing",
            dragging && "scale-[1.1] shadow-[0_18px_44px_rgba(6,21,15,0.55)]",
          )}
        >
          <AgentIdentity agent={m.agent} name={m.assistantName} size={SIZE} onDark />
        </button>
        {/* A caption that travels with the bubble while the panel is closed. */}
        {!open && !dragging && (actingText || !idleLike) && (
          <span
            aria-hidden
            className={cn(
              "orb-caption pointer-events-none absolute top-1/2 max-w-[11rem] -translate-y-1/2 truncate rounded-full bg-[#06150f]/92 px-3 py-1.5 text-[12px] font-medium text-white shadow-lg backdrop-blur",
              (anchor?.side ?? "r") === "r" ? "right-[calc(100%+10px)]" : "left-[calc(100%+10px)]",
            )}
          >
            {actingText ?? statusLine}
          </span>
        )}
      </div>
    </>
  );
}

/** Data pulled into the bubble: skeleton rows while the database answers, then rows that land one by one. */
function PeekCard({ peek, onOpen }: { peek: import("./muyiwa-provider").PeekState; onOpen(href: string): void }) {
  const rows = peek.data?.rows ?? [];
  return (
    <div className="peek rounded-2xl bg-white p-3 text-ink" data-status={peek.status}>
      <p className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-brand-700">From your records</p>
      {peek.status === "loading" && (
        <div className="space-y-2 py-1" aria-label="Loading">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="peek-skel h-9 rounded-xl" style={{ animationDelay: `${i * 120}ms` }} />
          ))}
        </div>
      )}
      {peek.status === "error" && <p className="text-sm text-ink-muted">Couldn’t load this right now.</p>}
      {peek.status === "ready" && rows.length === 0 && <p className="text-sm text-ink-muted">{peek.data?.empty}</p>}
      {peek.status === "ready" && rows.length > 0 && (
        <ul className="divide-y divide-[#ecede7]">
          {rows.map((r, i) => (
            <li key={r.id} className="peek-row flex items-center justify-between gap-3 py-2" style={{ animationDelay: `${i * 90}ms` }}>
              <div className="min-w-0">
                <p className={cn("truncate text-[13.5px] font-semibold", r.tone === "muted" && "text-ink-subtle line-through")}>{r.title}</p>
                <p className={cn("truncate text-[11.5px]", r.tone === "low" ? "font-medium text-[#b42318]" : "text-ink-muted")}>{r.sub}</p>
              </div>
              <p className={cn("shrink-0 text-[13.5px] font-semibold tabular-nums", r.tone === "owed" && "text-[#9a6a00]", r.tone === "low" && "text-[#b42318]")}>{r.value}</p>
            </li>
          ))}
        </ul>
      )}
      {peek.data?.total && <p className="peek-row mt-1 text-right text-[12px] font-medium text-ink-muted" style={{ animationDelay: `${rows.length * 90}ms` }}>{peek.data.total}</p>}
      {peek.status !== "loading" && (
        <button type="button" onClick={() => onOpen(peek.data?.href ?? "/records")} className="mt-2 h-9 w-full rounded-xl bg-[#06150f] text-[13px] font-medium text-white transition-transform active:scale-[0.98]">
          Open the full page
        </button>
      )}
    </div>
  );
}

function Pill({ onClick, icon: Icon, label, pressed, title }: { onClick(): void; icon: typeof Pause; label: string; pressed?: boolean; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      aria-label={label}
      title={title ?? label}
      className={cn(
        "flex h-8 w-8 items-center justify-center rounded-full transition-[background-color,transform] duration-150 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50",
        pressed ? "bg-white text-[#111]" : "bg-white/[0.09] text-white hover:bg-white/[0.16]",
      )}
    >
      <Icon className="h-4 w-4" aria-hidden />
    </button>
  );
}

function RoundButton({ label, onClick, icon: Icon, tone, fill, type = "button" }: { label: string; onClick?: () => void; icon: typeof Pause; tone: "light" | "danger" | "ghost"; fill?: boolean; type?: "button" | "submit" }) {
  return (
    <button
      type={type}
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        "flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-[background-color,transform] duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50",
        tone === "light" && "bg-white text-[#06150f] hover:bg-white/90",
        tone === "danger" && "bg-[#d92d20] text-white hover:bg-[#c1271b]",
        tone === "ghost" && "bg-white/[0.09] text-white hover:bg-white/[0.16]",
      )}
    >
      <Icon className={cn("h-[18px] w-[18px]", fill && "fill-current")} aria-hidden />
    </button>
  );
}
