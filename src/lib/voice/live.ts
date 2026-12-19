// Live Mode lifecycle: a pure state machine (no timers, no browser APIs), so the
// rules can be tested exactly. The provider feeds it events and a tick (~1 s);
// it never decides anything about money, it only decides what the microphone does.
//
//   off ──start──▶ listening ──(idle for the chosen time)──▶ sleeping
//                    ▲   │                                    │
//                    │   └──pause──▶ paused ◀──pause──────────┤
//                    │                 │                      │ wake phrase / tap
//                    └──── resume ─────┘          waking ◀────┘
//                    └──────────── (acknowledged) ─────┘
//
// Muyiwa never falls asleep while a request is running, a confirmation card is
// waiting, it is speaking, or the trader is talking: the idle clock restarts
// whenever any of those ends.

export type LiveMode = "off" | "listening" | "sleeping" | "waking" | "paused";
export type SleepAfter = 2 | 5 | 10 | 15 | "never";
export const SLEEP_OPTIONS: SleepAfter[] = [2, 5, 10, 15, "never"];
export const DEFAULT_SLEEP_AFTER: SleepAfter = 5;
/** How long the wake acknowledgement (chime + glow) lasts before listening. */
export const WAKE_ACK_MS = 700;

export type LiveState = {
  mode: LiveMode;
  /** When Muyiwa last had something to do (ms). */
  idleSince: number;
  /** When the current wake began (mode "waking"). */
  wakeAt: number | null;
  /** How the last wake happened, for the visual acknowledgement. */
  wokeBy: "wake_phrase" | "tap" | null;
};

export type LiveActivity = {
  /** A request is in flight (typed, spoken, or Confirm/Cancel). */
  busy: boolean;
  /** A confirmation card is waiting for the trader. */
  awaitingConfirmation: boolean;
  /** Muyiwa is fetching or playing a spoken reply. */
  speaking: boolean;
  /** The microphone currently hears speech. */
  userSpeaking: boolean;
};

export type LiveEvent =
  | { type: "start"; now: number }
  | { type: "pause" }
  | { type: "resume"; now: number }
  | { type: "end" }
  /** The trader asked Muyiwa to sleep now ("go to sleep", the Sleep button). */
  | { type: "sleep"; activity: LiveActivity }
  /** Something happened that counts as use (a message was sent, a reply arrived). */
  | { type: "activity"; now: number }
  | { type: "wake"; now: number; by: "wake_phrase" | "tap" }
  | { type: "tick"; now: number; activity: LiveActivity; sleepAfter: SleepAfter };

export const LIVE_OFF: LiveState = { mode: "off", idleSince: 0, wakeAt: null, wokeBy: null };

export function sleepAfterMs(s: SleepAfter): number | null {
  return s === "never" ? null : s * 60_000;
}

const engaged = (a: LiveActivity) => a.busy || a.awaitingConfirmation || a.speaking || a.userSpeaking;

export function liveReducer(s: LiveState, e: LiveEvent): LiveState {
  switch (e.type) {
    case "start":
      return { mode: "listening", idleSince: e.now, wakeAt: null, wokeBy: null };
    case "end":
      return LIVE_OFF;
    case "pause":
      return s.mode === "off" ? s : { ...s, mode: "paused", wakeAt: null };
    case "resume":
      return s.mode === "paused" ? { mode: "listening", idleSince: e.now, wakeAt: null, wokeBy: null } : s;
    case "sleep":
      // Never mid-task: a request, a waiting card or a reply keeps Muyiwa awake.
      return s.mode === "listening" && !e.activity.busy && !e.activity.awaitingConfirmation ? { ...s, mode: "sleeping", wakeAt: null } : s;
    case "activity":
      return s.mode === "listening" ? { ...s, idleSince: e.now } : s;
    case "wake":
      return s.mode === "sleeping" ? { mode: "waking", idleSince: e.now, wakeAt: e.now, wokeBy: e.by } : s;
    case "tick": {
      if (s.mode === "waking") return s.wakeAt !== null && e.now - s.wakeAt >= WAKE_ACK_MS ? { ...s, mode: "listening", idleSince: e.now, wakeAt: null } : s;
      if (s.mode !== "listening") return s;
      if (engaged(e.activity)) return s.idleSince === e.now ? s : { ...s, idleSince: e.now };
      const limit = sleepAfterMs(e.sleepAfter);
      return limit !== null && e.now - s.idleSince >= limit ? { ...s, mode: "sleeping", wakeAt: null } : s;
    }
  }
}

/**
 * What the microphone is doing in each mode — the single source for the honest
 * status line. "wake_only": audio is analysed on this device for the wake phrase
 * and discarded; nothing is recorded or sent.
 */
export type MicUse = "conversation" | "wake_only" | "off";
export function micUse(mode: LiveMode, wakeEnrolled: boolean): MicUse {
  if (mode === "listening") return "conversation";
  if (mode === "sleeping") return wakeEnrolled ? "wake_only" : "off";
  return "off";
}
