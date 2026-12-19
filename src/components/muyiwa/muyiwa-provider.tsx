"use client";

// App-wide Muyiwa controller, mounted once in the authenticated app shell so it
// survives route changes. It owns:
//  - the conversation (messages + live status of proposal cards),
//  - typed turns, spoken turns and Confirm/Cancel taps — one response contract,
//  - the voice session (recording happens only in the browser; one finished
//    recording = one request),
//  - live task progress (private Realtime topic `muyiwa:<user id>`, recovered
//    from assistant_turns after a reconnect or reload),
//  - Muyiwa's spoken replies (VoiceOutput: one audio element, priorities,
//    stop/replay), and
//  - executing server navigation results (only allow-listed app paths).
// The HTTP response stays authoritative: progress is display only, and a reply
// is spoken only after the server returned the stored message.

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { checkSupabaseEnv } from "@/lib/env";
import { browserVoiceDeps, VoiceSession, type SubmitResult, type VoiceSnapshot, type VoiceTurn } from "@/lib/voice/session";
import { VoiceOutput, type AudioLike, type FetchSpeech, type SpeakerSnapshot, type SpeakMode } from "@/lib/voice/speaker";
import { mergeTask, type TaskState } from "@/lib/muyiwa/tasks";
import { deriveAgent, OUTCOME_MS, type AgentSnapshot } from "@/lib/muyiwa/agent";
import { usePrefs } from "@/components/prefs/prefs-provider";
import { observeUtterance, silenceMs } from "@/lib/voice/adaptive";
import { loudnessEnvelope } from "@/lib/voice/eq";
import type { AudioLevels } from "@/components/muyiwa/agent-identity";
import { LIVE_OFF, liveReducer, micUse, type LiveMode, type MicUse } from "@/lib/voice/live";
import { encodeWav } from "@/lib/voice/preroll";
import { WAKE_RATE, type WakeModel } from "@/lib/voice/wake";
import { configureCues, playCue, setCueGate } from "@/lib/audio/cues";
import { parseScreenCommand, type ScreenCommand } from "@/lib/agent/screen-commands";
import { canHandle, runScreenCommand } from "@/lib/agent/screen-agent";
import { preloadDenoiser } from "@/lib/voice/denoise";
import { loadPeek, type Peek, type PeekTopic } from "@/lib/agent/peek";

export type PeekState = { messageId: string; topic: PeekTopic; status: "loading" | "ready" | "error"; data: Peek | null };
import { listAudioDevices, listenForWake, loadWakeModel, MicEndedError, playChime, type WakeCaptureResult, type WakeListener } from "@/lib/voice/wake-runtime";
import { isAllowedPath } from "../../../supabase/functions/_shared/muyiwa/navigation";
import { isOpenStatus, mergeAgentTask, parseAgentTask, type AgentTaskView } from "@/lib/muyiwa/agent-task";
import type { MuyiwaResponse, PendingStatus, StoredMessage } from "@/types/muyiwa";
import { classifyInterjection, dequeue, enqueue, removeQueued as dropQueued, type QueuedInstruction } from "@/lib/muyiwa/controller";

type CallResult = { ok: true; data: MuyiwaResponse } | { ok: false; message: string; status?: number; network: boolean; aborted?: boolean };

/**
 * One request to the Muyiwa function. `signal` lets the trader interrupt: aborting closes the
 * connection, the server stops its model call and stores nothing new (decisions are never aborted).
 */
export async function callMuyiwa(body: Record<string, unknown> | FormData, signal?: AbortSignal): Promise<CallResult> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { ok: false, message: "Supabase is not configured.", network: false };
  let data: MuyiwaResponse | null = null;
  let error: unknown = null;
  try {
    ({ data, error } = await supabase.functions.invoke<MuyiwaResponse>("muyiwa", { body, ...(signal ? { signal } : {}) }));
  } catch (e) {
    error = e;
  }
  if (signal?.aborted) return { ok: false, message: "Stopped.", network: false, aborted: true };
  if (!error && data) return { ok: true, data };
  let message = "Couldn't reach Muyiwa. Check your connection — nothing was lost, you can try again.";
  let status: number | undefined;
  if (error instanceof FunctionsHttpError) {
    status = error.context.status;
    try {
      const j = (await error.context.json()) as { error?: string };
      if (j.error) message = j.error;
    } catch {
      /* keep default */
    }
  }
  return { ok: false, message, status, network: status === undefined };
}

/** Audio for a stored reply. Sends only the message id; the server decides what is said. */
const fetchSpeech: FetchSpeech = async (messageId, pace) => {
  const supabase = getSupabaseBrowserClient();
  const env = checkSupabaseEnv();
  if (!supabase || !env.ok) return { ok: false, code: "not_configured", message: "Voice replies are not set up." };
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return { ok: false, code: "auth", message: "Please sign in again." };
  const res = await fetch(`${env.env.url}/functions/v1/muyiwa`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, apikey: env.env.key, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "speak", message_id: messageId, pace }),
  });
  if (res.ok && (res.headers.get("content-type") ?? "").startsWith("audio/")) return { ok: true, blob: await res.blob() };
  let message = "Muyiwa's voice isn't available right now. The reply is on screen.";
  let code = "unavailable";
  try {
    const j = (await res.json()) as { error?: string; code?: string };
    if (j.error) message = j.error;
    if (j.code) code = j.code;
  } catch {
    /* keep default */
  }
  return { ok: false, code, message };
};

/** Set by the provider: the words of a stored reply, for the device-voice fallback. */
let replyText: (id: string) => { text: string; lang: string | null } | null = () => null;

/**
 * The most natural device voice available. Neural "Natural"/"Online" voices (Edge ships Nigerian ones:
 * Abeo, Ezinne) sound human; the old system voices sound robotic, so they come last.
 */
function pickVoice(voices: SpeechSynthesisVoice[], lang: string | null): SpeechSynthesisVoice | null {
  const langs = lang === "yo" ? ["yo", "en-ng"] : ["en-ng", "en-gb", "en-us", "en"];
  const score = (v: SpeechSynthesisVoice) => {
    const l = v.lang.toLowerCase();
    const li = langs.findIndex((x) => l.startsWith(x));
    if (li < 0) return -1;
    const natural = /natural|neural|online|premium|enhanced/i.test(v.name) ? 40 : /google/i.test(v.name) ? 25 : 0;
    const male = /abeo|male|ryan|guy|thomas|daniel/i.test(v.name) ? 3 : 0;
    return natural + (langs.length - li) * 6 + male;
  };
  let best: SpeechSynthesisVoice | null = null;
  let top = -1;
  for (const v of voices) {
    const s = score(v);
    if (s > top) {
      top = s;
      best = v;
    }
  }
  return best;
}
if (typeof window !== "undefined" && window.speechSynthesis) {
  // Chrome loads its voice list late; asking once early makes the first reply use the good voice.
  window.speechSynthesis.getVoices();
  window.speechSynthesis.addEventListener?.("voiceschanged", () => window.speechSynthesis.getVoices());
}

/** Speak with the browser's built-in voice (used only when Muyiwa's server voice is unavailable). */
function speakDevice(messageId: string, pace: "normal" | "slow", onEnd: () => void): boolean {
  const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
  const r = replyText(messageId);
  if (!synth || !r || !r.text.trim()) return false;
  try {
    synth.cancel();
    const u = new SpeechSynthesisUtterance(r.text.replace(/₦/g, "naira ").slice(0, 600));
    u.voice = pickVoice(synth.getVoices(), r.lang);
    u.lang = u.voice?.lang ?? "en-NG";
    u.rate = pace === "slow" ? 0.88 : 1.0;
    u.pitch = 1;
    u.onend = onEnd;
    u.onerror = onEnd;
    synth.speak(u);
    return true;
  } catch {
    return false;
  }
}

function browserSpeakerDeps() {
  return {
    fetchSpeech,
    speakDevice,
    createAudio: () => new Audio() as unknown as AudioLike,
    createUrl: (b: Blob) => URL.createObjectURL(b),
    // Decode once for the waveform (playback itself stays on the <audio> element).
    analyse: async (b: Blob) => {
      const OAC = (window as unknown as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
      if (!OAC) return null;
      const buf = await new OAC(1, 1, 44_100).decodeAudioData(await b.arrayBuffer());
      return loudnessEnvelope(buf.getChannelData(0), buf.sampleRate);
    },
    revokeUrl: (u: string) => URL.revokeObjectURL(u),
    storage: (() => {
      try {
        const ls = window.localStorage;
        return { get: (k: string) => ls.getItem(k), set: (k: string, v: string) => ls.setItem(k, v) };
      } catch {
        return null;
      }
    })(),
  };
}

const IDLE: VoiceSnapshot = { state: "idle", elapsedMs: 0, level: 0, speechDetected: false, error: null, hasRecording: false };
const SPEAKER_IDLE: SpeakerSnapshot = { status: "idle", messageId: null, notice: null, mode: "auto", pace: "normal" };

export type ActiveTask = { turnId: string; kind: TaskState["kind"]; task: TaskState | null };

export type MuyiwaContextValue = {
  /**
   * Muyiwa's lifecycle state, derived from everything below. The single source of
   * truth for the interface: presence, mic, dock and labels read only this.
   */
  agent: AgentSnapshot;
  /** The conversation's reply language, as decided by the backend (last reply). */
  replyLanguage: "en" | "pcm" | "yo" | null;
  /** The trader's name for the assistant (display only). */
  assistantName: string;
  /** Real audio for the waveform right now (mic bands while recording, TTS loudness while speaking). */
  audioLevels(): AudioLevels;
  /**
   * Live Mode: "listening" = the mic re-opens by itself after each reply;
   * "sleeping" = idle for the chosen time, only the local wake phrase (or a tap) wakes it;
   * "waking" = the brief acknowledgement; "paused" = microphone released.
   */
  liveMode: LiveMode;
  /** What the microphone is doing right now in Live Mode (the honest status line). */
  micUse: MicUse;
  liveGreeting: string | null;
  startLive(): void;
  pauseLive(): void;
  resumeLive(): void;
  endLive(): void;
  /** Sleep now (refused while a request or confirmation is pending). */
  sleepLive(): void;
  /** Wake by tap (the wake phrase does the same, on this device). */
  wakeLive(): void;
  /** The trader's wake phrase model on this browser (null = not set up). */
  wakeModel: WakeModel | null;
  setWakeModel(m: WakeModel | null): void;
  /** Why the wake phrase isn't being listened for, if it should be (engine failed to load, mic busy…). */
  wakeError: string | null;
  /** A short notice about audio devices (e.g. the chosen microphone was unplugged). */
  deviceNotice: string | null;
  /** Typed messages waiting for the current request to finish (sent in order). */
  queued: string[];
  /** The same queue with ids and priority (urgent corrections run first). */
  queue: QueuedInstruction[];
  removeQueued(id: string): void;
  clearQueue(): void;
  /**
   * Stop whatever Muyiwa is doing right now: its voice, the request being worked on (aborted:
   * nothing new is saved) and a running analysis (cancelled at its next step). Confirm/Cancel
   * taps are never interrupted. Work already saved stays saved.
   */
  interrupt(): void;
  /** Services currently answering through a backup (from the server; names only). */
  degraded: string[];
  configured: boolean;
  conversationId: string | null;
  messages: StoredMessage[];
  statuses: Record<string, PendingStatus>;
  sending: boolean;
  busyOp: string | null;
  textError: string | null;
  /** The messages produced by the most recent spoken turn (shown by the voice dock off the chat page). */
  lastVoiceMessages: StoredMessage[];
  /** Data Muyiwa pulled into his bubble ("open records", "show my stock"). */
  peek: PeekState | null;
  closePeek(): void;
  voice: VoiceSnapshot;
  /** The task Muyiwa is working on right now (one at a time), with its live progress if received. */
  activeTask: ActiveTask | null;
  /** Finished task behind a reply (for "how I did this"). */
  taskFor(messageId: string): TaskState | null;
  /** Whether live progress is connected. */
  live: boolean;
  speaker: SpeakerSnapshot;
  setVoiceReplies(mode: SpeakMode): void;
  replay(messageId: string): void;
  stopSpeaking(): void;
  /** The agent task that is running, waiting or paused (from the database, live over Realtime), or null. */
  agentTask: AgentTaskView | null;
  /** Pause or cancel at the next step (a task that is not running changes at once). Records are never rolled back. */
  controlAgentTask(action: "pause" | "cancel"): Promise<void>;
  resumeAgentTask(): Promise<void>;
  agentTaskError: string | null;
  hydrate(init: { conversationId: string | null; messages: StoredMessage[]; statuses: Record<string, PendingStatus>; explicit?: boolean }): void;
  sendText(text: string): Promise<boolean>;
  decide(operationId: string, action: "confirm" | "cancel"): Promise<void>;
  newChat(): void;
  startVoice(): void;
  finishVoice(): void;
  cancelVoice(): void;
  retryVoice(): void;
  resetVoice(): void;
};

const Ctx = createContext<MuyiwaContextValue | null>(null);

export function useMuyiwa(): MuyiwaContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useMuyiwa must be used inside MuyiwaProvider");
  return v;
}

export function MuyiwaProvider({ configured, children }: { configured: boolean; children: React.ReactNode }) {
  const router = useRouter();
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  useEffect(() => preloadDenoiser(), []);
  const messagesForVoice = useRef<StoredMessage[]>([]);
  messagesForVoice.current = messages;
  useEffect(() => {
    replyText = (id) => {
      const m = messagesForVoice.current.find((x) => x.id === id);
      if (!m) return null;
      const sd = m.structured_data as { speech?: string | null; language?: string } | null | undefined;
      return { text: (sd?.speech || m.content || "").toString(), lang: sd?.language ?? null };
    };
  }, []);
  const [statuses, setStatuses] = useState<Record<string, PendingStatus>>({});
  const [sending, setSending] = useState(false);
  const [busyOp, setBusyOp] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const [lastVoiceMessages, setLastVoiceMessages] = useState<StoredMessage[]>([]);
  const [voice, setVoice] = useState<VoiceSnapshot>(IDLE);
  const [tasks, setTasks] = useState<Record<string, TaskState>>({});
  const [active, setActive] = useState<{ turnId: string; kind: TaskState["kind"] } | null>(null);
  const [taskByMessage, setTaskByMessage] = useState<Record<string, string>>({});
  const [live, setLive] = useState(false);
  const [speaker, setSpeaker] = useState<SpeakerSnapshot>(SPEAKER_IDLE);
  const { prefs, update: updatePrefs, t } = usePrefs();
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [liveState, dispatchLive] = useReducer(liveReducer, LIVE_OFF);
  const liveMode = liveState.mode;
  const { userId } = usePrefs();
  const [wakeModel, setWakeModelState] = useState<WakeModel | null>(null);
  const [wakeError, setWakeError] = useState<string | null>(null);
  const [deviceNotice, setDeviceNotice] = useState<string | null>(null);
  const [queue, setQueue] = useState<QueuedInstruction[]>([]);
  const queued = useMemo(() => queue.map((q) => q.text), [queue]);
  const [interrupting, setInterrupting] = useState(false);
  const [degraded, setDegraded] = useState<string[]>([]);
  /** The in-flight typed or spoken request (aborted by interrupt). */
  const abortRef = useRef<AbortController | null>(null);
  const [liveGreeting, setLiveGreeting] = useState<string | null>(null);
  const [lastOutcome, setLastOutcome] = useState<{ kind: "completed" | "failed" | "interrupted"; at: number } | null>(null);
  const [outcomeTick, setOutcomeTick] = useState(0);
  const finished = useCallback((kind: "completed" | "failed" | "interrupted") => setLastOutcome({ kind, at: Date.now() }), []);
  useEffect(() => {
    // Re-derive once the brief completed/failed state has run its course.
    if (!lastOutcome) return;
    const t = setTimeout(() => setOutcomeTick((n) => n + 1), OUTCOME_MS + 50);
    return () => clearTimeout(t);
  }, [lastOutcome]);

  const convRef = useRef<string | null>(null);
  const hydrated = useRef(false);
  const lastCued = useRef<string | null>(null);
  const textTurn = useRef<{ text: string; id: string } | null>(null);
  const decisionTurns = useRef<Record<string, string>>({});
  /** Turns this tab sent and will apply from the HTTP response. */
  const inflight = useRef(new Set<string>());
  /** Every turn this tab sent (its result is applied from the HTTP response, never reloaded). */
  const sentHere = useRef(new Set<string>());
  const activeRef = useRef<typeof active>(null);
  const busyOpRef = useRef<string | null>(null);
  const queuedRef = useRef<QueuedInstruction[]>([]);
  const retries409 = useRef<Record<string, number>>({});
  busyOpRef.current = busyOp;
  const speakerRef = useRef<VoiceOutput | null>(null);
  convRef.current = conversationId;
  activeRef.current = active;

  useEffect(() => {
    const s = new VoiceOutput(browserSpeakerDeps(), setSpeaker);
    speakerRef.current = s;
    setSpeaker(s.snapshot);
    return () => {
      s.dispose();
      speakerRef.current = null;
    };
  }, []);

  const setConversation = useCallback((id: string | null) => {
    setConversationId(id);
    convRef.current = id;
    speakerRef.current?.setConversation(id);
  }, []);

  const refreshStatus = useCallback(async (operationId: string) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const { data } = await supabase.from("assistant_pending_operations").select("id, status").eq("id", operationId).maybeSingle();
    if (data) setStatuses((s) => ({ ...s, [data.id]: data.status }));
  }, []);

  /** Applies any successful response: messages, card statuses, navigation, data refresh, speech. */
  // Screen actions (scroll, tap, point, type) run on the page itself, with Muyiwa's own cursor.
  const haltRef = useRef<() => void>(() => {});
  const [peek, setPeek] = useState<PeekState | null>(null);
  const doScreen = useCallback((cmd: ScreenCommand, said: string | null) => {
    const now = new Date().toISOString();
    const local = (role: "user" | "assistant", content: string): StoredMessage => ({ id: `local-screen-${role}-${now}-${Math.random()}`, role, content, structured_data: null, created_at: now });
    if (said) setMessages((m) => [...m, local("user", said)]);
    if (cmd.kind === "peek") {
      // Data comes to you: pulled into the bubble on this page, row by row, straight from the database.
      const id = `local-peek-${now}-${Math.random()}`;
      const msg: StoredMessage = { id, role: "assistant", content: "Pulling that up…", structured_data: null, created_at: now };
      setMessages((m) => [...m, msg]);
      setPeek({ messageId: id, topic: cmd.topic, status: "loading", data: null });
      playCue("action");
      void loadPeek(cmd.topic).then(
        (data) => {
          setPeek((p) => (p?.messageId === id ? { ...p, status: "ready", data } : p));
          setMessages((m) => m.map((x) => (x.id === id ? { ...x, content: data.rows.length ? `${data.title}.` : data.empty } : x)));
        },
        () => {
          setPeek((p) => (p?.messageId === id ? { ...p, status: "error" } : p));
          setMessages((m) => m.map((x) => (x.id === id ? { ...x, content: "I couldn't load that just now. Try again in a moment." } : x)));
          playCue("problem");
        },
      );
      return;
    }
    playCue("action");
    const tell = (text: string, done: boolean) => window.dispatchEvent(new CustomEvent("muyiwa:acting", { detail: { text, done } }));
    tell(cmd.kind === "scroll" ? "Scrolling…" : cmd.kind === "type" ? "Typing…" : cmd.kind === "point" ? "Looking…" : "On it…", false);
    void runScreenCommand(cmd, () => haltRef.current()).then((r) => {
      tell(r.say, true);
      setMessages((m) => [...m, local("assistant", r.say)]);
      if (!r.ok) playCue("problem");
    });
  }, []);
  const screenCommandFor = (text: string | null | undefined): ScreenCommand | null => {
    if (!text) return null;
    const cmd = parseScreenCommand(text);
    return cmd && canHandle(cmd) ? cmd : null;
  };

  const apply = useCallback(
    (res: MuyiwaResponse, turnId: string | null, viaVoice: boolean) => {
      setConversation(res.conversation_id);
      // A spoken screen command ("scroll down", "open Juwon's sale") is done on the page, not answered.
      const spokenCmd = viaVoice ? screenCommandFor(res.messages.find((x) => x.role === "user")?.content) : null;
      if (spokenCmd) {
        const userMsg = res.messages.find((x) => x.role === "user");
        if (userMsg) setMessages((m) => [...m.filter((x) => !x.id.startsWith("local-") || x.id.startsWith("local-screen")), userMsg]);
        doScreen(spokenCmd, null);
        return;
      }
      if (res.messages.length) {
        setMessages((m) => {
          const known = new Set(m.map((x) => x.id));
          return [...m.filter((x) => !x.id.startsWith("local-")), ...res.messages.filter((x) => !known.has(x.id))];
        });
      }
      const replies = res.messages.filter((x) => x.role === "assistant");
      if (turnId && replies.length) {
        setTaskByMessage((t) => ({ ...t, ...Object.fromEntries(replies.map((r) => [r.id, turnId])) }));
      }
      let savedSomething = false;
      for (const msg of res.messages) {
        const d = msg.structured_data;
        if (d?.type === "proposal" && d.operation_id) {
          const op = d.operation_id;
          setStatuses((s) => {
            const next = { ...s };
            // A new card supersedes older pending cards (the database cancels them).
            for (const k of Object.keys(next)) if (next[k] === "pending") next[k] = "cancelled";
            next[op] = "pending";
            return next;
          });
        } else if (d?.operation_id) {
          void refreshStatus(d.operation_id);
          if (d.type === "result") savedSomething = true;
        }
      }
      // Speak only what the server stored and returned (a saved result is never announced before this point).
      if (viaVoice) speakerRef.current?.markVoiceConversation(res.conversation_id);
      if (!res.replayed) speakerRef.current?.offer(replies, res.conversation_id, viaVoice);
      const path = res.navigate?.path;
      if (path && isAllowedPath(path)) router.push(path);
      else if (savedSomething) router.refresh(); // Records/Summary pick up the new data
    },
    [refreshStatus, router, setConversation, doScreen],
  );

  const begin = (turnId: string, kind: TaskState["kind"]) => {
    inflight.current.add(turnId);
    sentHere.current.add(turnId);
    setActive({ turnId, kind });
  };
  const end = (turnId: string) => {
    inflight.current.delete(turnId);
    setActive((a) => (a?.turnId === turnId ? null : a));
  };

  const hydrate = useCallback<MuyiwaContextValue["hydrate"]>(
    (init) => {
      // The provider outlives pages: only take the server's copy the first time.
      // A conversation the trader picked from History (explicit) always replaces the current one.
      if (hydrated.current && !(init.explicit && init.conversationId && init.conversationId !== convRef.current)) return;
      hydrated.current = true;
      if (convRef.current && !init.explicit) return;
      lastCued.current = init.messages[init.messages.length - 1]?.id ?? null; // no sound for old messages
      setConversation(init.conversationId);
      setMessages(init.messages);
      setStatuses(init.statuses);
    },
    [setConversation],
  );

  /** Reload the conversation (a task finished that this tab did not send, e.g. after a reload). */
  const reloadConversation = useCallback(async (id: string) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || convRef.current !== id) return;
    const { data } = await supabase
      .from("assistant_messages")
      .select("id, role, content, structured_data, created_at")
      .eq("conversation_id", id)
      .order("created_at", { ascending: false })
      .limit(60);
    if (data && convRef.current === id) setMessages((data as unknown as StoredMessage[]).reverse());
  }, []);
  const reloadRef = useRef(reloadConversation);
  reloadRef.current = reloadConversation;

  // ── Live progress ──────────────────────────────────────────────────────
  const [agentTask, setAgentTask] = useState<AgentTaskView | null>(null);
  const [agentTaskError, setAgentTaskError] = useState<string | null>(null);
  const onAgentTask = useCallback((payload: unknown) => {
    const incoming = parseAgentTask(payload);
    if (!incoming) return;
    setAgentTask((have) => {
      const next = mergeAgentTask(have, incoming);
      // Finished tasks leave the panel; their answer is the message that follows.
      return next && !isOpenStatus(next.status) ? null : next;
    });
    if (!isOpenStatus(incoming.status) && incoming.conversationId) void reloadConversation(incoming.conversationId);
  }, [reloadConversation]);
  const tasksRef = useRef<Record<string, TaskState>>({});
  const onTask = useCallback(
    (payload: unknown) => {
      // Ordered, de-duplicated: older or repeated deliveries are ignored by seq.
      const next = mergeTask(tasksRef.current, payload);
      if (next === tasksRef.current) return;
      tasksRef.current = next;
      setTasks(next);
      const p = payload as { client_turn_id?: string; status?: string; conversation_id?: string; kind?: TaskState["kind"] };
      const id = String(p.client_turn_id ?? "").toLowerCase();
      if (sentHere.current.has(id)) return; // this tab applies the HTTP response itself
      if (p.status === "processing") {
        // A task started before a reload or in another tab: show it.
        setActive((a) => a ?? { turnId: id, kind: p.kind ?? "text" });
      } else {
        setActive((a) => (a?.turnId === id ? null : a));
        if (p.conversation_id) void reloadConversation(p.conversation_id);
      }
    },
    [reloadConversation],
  );

  useEffect(() => {
    if (!configured) return;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    let stopped = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    const recover = async () => {
      // Durable state: the latest tasks from the database (RLS: own rows only).
      const { data } = await supabase
        .from("assistant_turns")
        .select("client_turn_id, conversation_id, kind, status, stage, seq, events, updated_at")
        .gte("updated_at", new Date(Date.now() - 120_000).toISOString())
        .order("updated_at", { ascending: false })
        .limit(3);
      for (const row of data ?? []) if (!stopped) onTask(row);
      // An analysis that was running, queued or paused before a reload or reconnect.
      const { data: open } = await supabase
        .from("agent_tasks")
        .select("id, kind, status, control, current_step, plan, steps_done, seq, conversation_id, updated_at")
        .not("status", "in", "(completed,failed,cancelled)")
        .order("updated_at", { ascending: false })
        .limit(1);
      for (const row of open ?? []) if (!stopped) onAgentTask(row);
    };

    void (async () => {
      const { data } = await supabase.auth.getUser();
      const uid = data.user?.id;
      if (!uid || stopped) return;
      await supabase.realtime.setAuth(); // private channel: authorised by the policy on realtime.messages
      if (stopped) return;
      channel = supabase
        .channel(`muyiwa:${uid}`, { config: { private: true } })
        .on("broadcast", { event: "turn" }, (msg) => onTask(msg.payload))
        .on("broadcast", { event: "task" }, (msg) => onAgentTask(msg.payload))
        .subscribe((status) => {
          if (stopped) return;
          setLive(status === "SUBSCRIBED");
          if (status === "SUBSCRIBED") void recover(); // first join and every reconnect
        });
    })();
    return () => {
      stopped = true;
      setLive(false);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [configured, onTask, onAgentTask]);

  // ── Interrupt: stop speech, abort the in-flight request, cancel a running analysis ──
  const agentTaskRef = useRef<AgentTaskView | null>(null);
  agentTaskRef.current = agentTask;
  const interrupt = useCallback(() => {
    speakerRef.current?.stop();
    const v = sessionRef.current;
    if (v && (v.snapshot.state === "recording" || v.snapshot.state === "requesting_permission")) v.cancel();
    let stopped = false;
    if (abortRef.current && !abortRef.current.signal.aborted) {
      setInterrupting(true);
      abortRef.current.abort();
      stopped = true;
    }
    const task = agentTaskRef.current;
    if (task && isOpenStatus(task.status) && task.status !== "paused") {
      const supabase = getSupabaseBrowserClient();
      // Cancel at the next step (fenced by the database: a late worker cannot mark it completed).
      void supabase?.rpc("agent_task_control", { p_task_id: task.id, p_action: "cancel" });
      stopped = true;
    }
    finished(stopped ? "interrupted" : "completed");
  }, [finished]);
  haltRef.current = () => interrupt();

  const removeQueued = useCallback((id: string) => {
    queuedRef.current = dropQueued(queuedRef.current, id);
    setQueue(queuedRef.current);
  }, []);
  const clearQueue = useCallback(() => {
    queuedRef.current = [];
    setQueue([]);
  }, []);

  // ── Typed turns ─────────────────────────────────────────────────────────
  const sendText = useCallback(
    async (text: string): Promise<boolean> => {
      const content = text.trim();
      if (!content || !configured) return false;
      const typedCmd = screenCommandFor(content);
      if (typedCmd) {
        doScreen(typedCmd, content);
        return true;
      }
      if (sending || activeRef.current || busyOpRef.current) {
        // Muyiwa is busy. "Stop" interrupts now; a correction runs next; anything else waits its turn.
        const kind = classifyInterjection(content);
        if (kind.kind === "stop") {
          // A Confirm/Cancel tap is never interrupted; anything else is.
          if (!busyOpRef.current) interrupt();
          if (!kind.rest) return true;
        }
        if (kind.kind === "correction" && !busyOpRef.current) {
          // Correcting a running analysis: stop waiting for it (the server PAUSES the task, it does not
          // cancel it), so the correction can redirect it right away and keep the steps already done.
          const task = agentTaskRef.current;
          if (task && isOpenStatus(task.status) && task.status !== "paused" && abortRef.current && !abortRef.current.signal.aborted) {
            setInterrupting(true);
            abortRef.current.abort();
          }
        }
        const next = enqueue(queuedRef.current, {
          id: crypto.randomUUID(),
          text: kind.kind === "stop" ? kind.rest : content,
          urgent: kind.kind === "correction",
          at: Date.now(),
        });
        if (!next) return false; // queue full: the input keeps the text
        queuedRef.current = next;
        setQueue(next);
        return true;
      }
      speakerRef.current?.unlock();
      speakerRef.current?.stop();
      setSending(true);
      setTextError(null);
      // Reuse the turn id when the trader resends the same text after a failure.
      if (textTurn.current?.text !== content) textTurn.current = { text: content, id: crypto.randomUUID() };
      const turnId = textTurn.current.id;
      const tempId = `local-${Date.now()}`;
      setMessages((m) => [...m, { id: tempId, role: "user", content, structured_data: null, created_at: new Date().toISOString() }]);
      begin(turnId, "text");
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const res = await callMuyiwa({ action: "message", conversation_id: convRef.current, text: content, client_turn_id: turnId }, ctrl.signal);
      if (abortRef.current === ctrl) abortRef.current = null;
      end(turnId);
      setSending(false);
      if (!res.ok) {
        setMessages((m) => m.filter((x) => x.id !== tempId));
        if (res.aborted) {
          // Interrupted: the server may still have stored the message with an "I stopped" note — show what it kept.
          textTurn.current = null;
          setInterrupting(false);
          const conv = convRef.current;
          if (conv) setTimeout(() => void reloadRef.current(conv), 1200);
          return true;
        }
        if (res.status === 409) {
          // The previous request is still finishing on the server (e.g. a task being parked). Try again shortly,
          // first in line, with the same turn id (the server de-duplicates), up to 5 times.
          const tries = (retries409.current[content] ?? 0) + 1;
          retries409.current[content] = tries;
          if (tries <= 5) {
            setTimeout(() => {
              const next = enqueue(queuedRef.current, { id: crypto.randomUUID(), text: content, urgent: true, at: Date.now() });
              if (next) {
                queuedRef.current = next;
                setQueue(next);
              }
            }, 800 * tries);
            return true;
          }
        }
        delete retries409.current[content];
        setTextError(res.status === 401 ? "Your session has ended. Please sign in again." : res.message);
        finished("failed");
        return false;
      }
      delete retries409.current[content];
      textTurn.current = null;
      setMessages((m) => m.filter((x) => x.id !== tempId));
      apply(res.data, turnId, false);
      finished("completed");
      return true;
    },
    [apply, configured, doScreen, finished, interrupt, sending],
  );

  const decide = useCallback(
    async (operationId: string, action: "confirm" | "cancel") => {
      const conv = convRef.current;
      if (!conv || busyOp || activeRef.current) return;
      speakerRef.current?.unlock();
      speakerRef.current?.stop();
      setBusyOp(operationId);
      setTextError(null);
      // Same id if the trader taps again after a failed attempt: the server replays instead of saving twice.
      const key = `${operationId}:${action}`;
      const turnId = (decisionTurns.current[key] ??= crypto.randomUUID());
      begin(turnId, "decision");
      const res = await callMuyiwa({ action, conversation_id: conv, operation_id: operationId, client_turn_id: turnId });
      end(turnId);
      if (!res.ok) {
        setTextError(`${res.message} Nothing was saved; you can tap ${action === "confirm" ? "Confirm" : "Cancel"} again safely.`);
        finished("failed");
      } else {
        delete decisionTurns.current[key];
        apply(res.data, turnId, false);
        finished("completed");
        setLastVoiceMessages((m) => (m.length ? [...m, ...res.data.messages] : m));
      }
      await refreshStatus(operationId);
      setBusyOp(null);
    },
    [apply, busyOp, finished, refreshStatus],
  );

  const controlAgentTask = useCallback(async (action: "pause" | "cancel") => {
    const supabase = getSupabaseBrowserClient();
    const task = agentTask;
    if (!supabase || !task) return;
    setAgentTaskError(null);
    const { error } = await supabase.rpc("agent_task_control", { p_task_id: task.id, p_action: action });
    if (error) setAgentTaskError("Couldn't send that. Nothing was changed in your records; try again.");
    // The new state arrives over Realtime (and is re-read on reconnect); the UI never assumes it.
  }, [agentTask]);

  const resumeAgentTask = useCallback(async () => {
    const task = agentTask;
    const conv = convRef.current ?? task?.conversationId ?? null;
    if (!task || !conv || activeRef.current) return;
    setAgentTaskError(null);
    const turnId = crypto.randomUUID();
    begin(turnId, "decision");
    const res = await callMuyiwa({ action: "resume_task", conversation_id: conv, task_id: task.id, client_turn_id: turnId });
    end(turnId);
    if (!res.ok) setAgentTaskError(`${res.message} Nothing was changed in your records.`);
    else apply(res.data, turnId, false);
  }, [agentTask, apply]);

  const newChat = useCallback(() => {
    if (sending || busyOp || voice.state === "processing" || activeRef.current) return;
    setConversation(null);
    setMessages([]);
    setLastVoiceMessages([]);
    setTextError(null);
    setLastOutcome(null); // the agent starts fresh with the new conversation
  }, [busyOp, sending, setConversation, voice.state]);

  // ── Spoken turns ────────────────────────────────────────────────────────
  const submitVoice = useCallback(
    async (turn: VoiceTurn): Promise<SubmitResult> => {
      if (!configured) return { ok: false, message: "Muyiwa needs Supabase to be configured.", retryable: false };
      // Adaptive endpointing learns from this utterance's natural pauses (measured on the device).
      if (turn.pauses?.length) {
        const next = observeUtterance(prefsRef.current.vadProfile, turn.pauses);
        if (next !== prefsRef.current.vadProfile) updatePrefs({ vadProfile: next });
      }
      const form = new FormData();
      form.set("action", "voice");
      if (convRef.current) form.set("conversation_id", convRef.current);
      form.set("client_turn_id", turn.id);
      form.set("duration_ms", String(turn.durationMs));
      form.set("audio", new File([turn.blob], `turn.${turn.mimeType.includes("mp4") ? "m4a" : turn.mimeType.split("/")[1] ?? "webm"}`, { type: turn.mimeType }));
      begin(turn.id, "voice");
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const res = await callMuyiwa(form, ctrl.signal);
      if (abortRef.current === ctrl) abortRef.current = null;
      end(turn.id);
      if (!res.ok) {
        if (res.aborted) {
          // Interrupted while Muyiwa was hearing it: nothing was stored. Clear the dock quietly.
          setInterrupting(false);
          setTimeout(() => sessionRef.current?.reset(), 0);
          return { ok: false, message: "Stopped.", retryable: false };
        }
        if (res.status === 409) return { ok: false, message: res.message || "Muyiwa is still working on your last request. Try again in a moment.", retryable: true };
        if (res.status === 401) return { ok: false, message: "Your session has ended. Please sign in again.", retryable: false };
        // 4xx = the recording itself was refused (format/size/length): re-recording is the fix.
        return { ok: false, message: res.message, retryable: res.network || (res.status ?? 500) >= 500 };
      }
      if (res.data.failure) {
        // Keep the conversation the server used, so a retry continues it.
        setConversation(res.data.conversation_id);
        return { ok: false, message: res.data.failure.message, retryable: res.data.failure.retryable };
      }
      apply(res.data, turn.id, true);
      setLastVoiceMessages(res.data.messages);
      finished("completed");
      return { ok: true };
    },
    [apply, configured, finished, setConversation, updatePrefs],
  );

  const sessionRef = useRef<VoiceSession | null>(null);
  const submitRef = useRef(submitVoice);
  submitRef.current = submitVoice;

  useEffect(() => {
    const session = new VoiceSession(browserVoiceDeps(), (t) => submitRef.current(t), setVoice);
    sessionRef.current = session;
    return () => {
      session.dispose(); // releases the microphone if the app shell unmounts (e.g. sign-out)
      sessionRef.current = null;
    };
  }, []);

  // The endpointing in use = the trader's learned + adjusted wait (bounded); longer no-speech window in Live mode.
  useEffect(() => {
    sessionRef.current?.configure({ silenceMs: silenceMs(prefs.vadProfile), noSpeechTimeoutMs: liveMode === "listening" ? 25_000 : 15_000 });
  }, [prefs.vadProfile, liveMode]);
  // Sound cues (soft, optional): configured from this device's preferences, never over Muyiwa's voice.
  const speakerStatusRef = useRef(speaker.status);
  // Chime once when Muyiwa finishes speaking a reply (playing → idle), so the trader knows it's their turn.
  const prevSpeaker = useRef(speaker.status);
  useEffect(() => {
    if (prevSpeaker.current === "playing" && speaker.status !== "playing" && speaker.status !== "loading") playCue("done");
    prevSpeaker.current = speaker.status;
  }, [speaker.status]);
  speakerStatusRef.current = speaker.status;
  useEffect(() => {
    configureCues({ enabled: prefs.cuesEnabled, volume: prefs.cueVolume, haptics: prefs.haptics, sinkId: prefs.speakerDeviceId });
  }, [prefs.cuesEnabled, prefs.cueVolume, prefs.haptics, prefs.speakerDeviceId]);
  useEffect(() => {
    setCueGate(() => speakerStatusRef.current === "playing" || speakerStatusRef.current === "loading");
  }, []);
  // "Saved" is heard only once the database confirmed (autosave result or a confirmed card); a failed save sounds different.
  useEffect(() => {
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant" || lastCued.current === last.id) return;
    lastCued.current = last.id;
    const d = last.structured_data;
    if (d?.save_failed) playCue("problem");
    else if (d?.autosaved || d?.card?.type === "result") playCue("saved");
  }, [messages]);

  // Spoken-reply mode is a preference (synced to the account); the speaker applies it.
  useEffect(() => {
    if (speakerRef.current && speakerRef.current.snapshot.mode !== prefs.voiceReplies) speakerRef.current.setMode(prefs.voiceReplies);
  }, [prefs.voiceReplies]);

  // ── Live Agent mode ────────────────────────────────────────────────────
  // Re-open the microphone by itself only when nothing is happening: no request in
  // flight, Muyiwa not speaking or fetching speech. A silent stretch just listens
  // again; any other error stops the loop (shown to the trader, never retried blindly).
  useEffect(() => {
    if (liveMode !== "listening") return;
    const busy = activeRef.current !== null || sending || busyOp !== null || speaker.status === "loading" || speaker.status === "playing";
    if (busy) return;
    if (voice.state === "error") {
      if (voice.error?.kind !== "no_speech") {
        dispatchLive({ type: "pause" });
        return;
      }
    } else if (voice.state !== "idle" && voice.state !== "success") return;
    const tm = setTimeout(() => {
      if (voice.state === "error" || voice.state === "success") sessionRef.current?.reset();
      void sessionRef.current?.start();
    }, voice.state === "error" ? 150 : 450);
    return () => clearTimeout(tm);
  }, [liveMode, voice.state, voice.error, sending, busyOp, speaker.status, active]);

  // ── Live Mode sleep / wake ─────────────────────────────────────────────
  // What counts as "something going on" (Muyiwa never sleeps through it).
  const engagedRef = useRef({ busy: false, awaitingConfirmation: false, speaking: false, userSpeaking: false });
  const sleepAfter = prefs.sleepAfter;
  useEffect(() => {
    if (liveMode !== "listening" && liveMode !== "waking") return;
    const h = setInterval(() => dispatchLive({ type: "tick", now: Date.now(), activity: engagedRef.current, sleepAfter }), 250);
    return () => clearInterval(h);
  }, [liveMode, sleepAfter]);

  // Entering sleep releases the conversation microphone (nothing is being recorded or sent).
  useEffect(() => {
    if (liveMode === "sleeping") sessionRef.current?.cancel();
  }, [liveMode]);

  // While sleeping (and only then), listen on this device for the wake phrase.
  const wakeRef = useRef<WakeListener | null>(null);
  const onWakeRef = useRef<(capture: WakeCaptureResult) => void>(() => {});
  onWakeRef.current = (capture) => {
    // Spoken straight into a request ("Hey Muyiwa, how much did I sell today?"): no chime, so it is not
    // recorded into the request; the screen still shows that Muyiwa woke.
    if (!capture.speaking) playChime(prefsRef.current.speakerDeviceId);
    dispatchLive({ type: "wake", now: Date.now(), by: "wake_phrase" });
    void capture.request.then((audio) => {
      if (!audio || activeRef.current) return; // wake phrase alone, or Muyiwa is already busy: nothing is sent
      const blob = new Blob([encodeWav(audio) as BlobPart], { type: "audio/wav" });
      void submitRef.current({ id: crypto.randomUUID(), blob, mimeType: "audio/wav", durationMs: Math.round((audio.length / WAKE_RATE) * 1000) });
    });
  };
  useEffect(() => {
    if (liveMode !== "sleeping" || !wakeModel) return;
    let cancelled = false;
    setWakeError(null);
    void listenForWake({
      model: wakeModel,
      sensitivity: prefs.wakeSensitivity,
      deviceId: prefs.micDeviceId,
      onWake: (_score, capture) => {
        if (!cancelled) onWakeRef.current(capture);
      },
      onError: (e) => {
        if (!cancelled) setWakeError(e instanceof MicEndedError ? t("wake.micDisconnected") : t("wake.engineError"));
      },
    })
      .then((l) => {
        if (cancelled) l.stop();
        else wakeRef.current = l;
      })
      .catch(() => {
        if (!cancelled) setWakeError(t("wake.engineError"));
      });
    return () => {
      cancelled = true;
      wakeRef.current?.stop(); // the microphone is released the moment Muyiwa leaves sleep
      wakeRef.current = null;
    };
  }, [liveMode, wakeModel, prefs.wakeSensitivity, prefs.micDeviceId, t]);

  // The wake phrase model lives in this browser only, per account.
  useEffect(() => {
    setWakeModelState(loadWakeModel(userId));
  }, [userId]);

  // ── Audio devices ──────────────────────────────────────────────────────
  useEffect(() => {
    sessionRef.current?.setInputDevice(prefs.micDeviceId);
  }, [prefs.micDeviceId]);
  useEffect(() => {
    speakerRef.current?.setOutputDevice(prefs.speakerDeviceId);
  }, [prefs.speakerDeviceId]);
  // A headset plugged in or out: if the chosen device is gone, say so (the default is used meanwhile).
  useEffect(() => {
    const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!md?.addEventListener) return;
    const check = async () => {
      const p = prefsRef.current;
      if (!p.micDeviceId && !p.speakerDeviceId) return setDeviceNotice(null);
      const list = await listAudioDevices().catch(() => []);
      const has = (id: string | null) => !id || list.some((d) => d.id === id);
      setDeviceNotice(!has(p.micDeviceId) ? t("devices.micGone") : !has(p.speakerDeviceId) ? t("devices.speakerGone") : null);
    };
    void check();
    md.addEventListener("devicechange", check);
    return () => md.removeEventListener("devicechange", check);
  }, [prefs.micDeviceId, prefs.speakerDeviceId, t]);

  // ── Typed messages sent while Muyiwa was busy: one at a time, in order ──
  useEffect(() => {
    if (!queue.length || sending || busyOp || active) return;
    const [next, rest] = dequeue(queue);
    queuedRef.current = rest;
    setQueue(rest);
    if (next?.text) void sendText(next.text);
  }, [queue, sending, busyOp, active, sendText]);

  // ── Barge-in (Live Mode, opt-in): talk over Muyiwa to interrupt it ──────
  // With "Talk over Muyiwa" on, the microphone stays open while Muyiwa speaks (echo cancellation on).
  // The moment the trader's own speech is detected, playback stops and the recording carries on.
  useEffect(() => {
    if (!prefs.bargeIn || liveMode !== "listening") return;
    if (speaker.status !== "playing" || voice.state !== "idle") return;
    if (activeRef.current || sending || busyOp) return;
    const tm = setTimeout(() => void sessionRef.current?.start(), 300);
    return () => clearTimeout(tm);
  }, [prefs.bargeIn, liveMode, speaker.status, voice.state, sending, busyOp]);
  useEffect(() => {
    if (voice.state === "recording" && voice.speechDetected && (speaker.status === "playing" || speaker.status === "loading")) {
      speakerRef.current?.stop();
    }
  }, [voice.state, voice.speechDetected, speaker.status]);

  // ── Which AI services are on a backup right now (server-side health; names only) ──
  useEffect(() => {
    if (!configured) return;
    let stop = false;
    const poll = async () => {
      const supabase = getSupabaseBrowserClient();
      const { data, error } = (await supabase?.rpc("provider_status")) ?? { data: null, error: true };
      if (stop) return;
      // Migration 16 not applied, or offline: say nothing rather than guess.
      setDegraded(!error && Array.isArray(data) ? (data as { provider: string }[]).map((d) => d.provider) : []);
    };
    void poll();
    const h = setInterval(poll, 60_000);
    return () => {
      stop = true;
      clearInterval(h);
    };
  }, [configured]);

  const audioLevels = useCallback((): AudioLevels => {
    const bands = sessionRef.current?.levels();
    if (bands) return { kind: "mic", bands };
    const pb = speakerRef.current?.playback();
    return pb ? { kind: "speech", envelope: pb.envelope, time: pb.time } : null;
  }, []);

  const activeTask = useMemo<ActiveTask | null>(
    () => (active ? { ...active, task: tasks[active.turnId] ?? null } : null),
    [active, tasks],
  );
  // A soft tick each time Muyiwa starts a new real step (looking up, preparing, saving) — follows the server's events.
  const lastStage = useRef<string | null>(null);
  useEffect(() => {
    const st = activeTask?.task?.stage ?? null;
    if (st && st !== lastStage.current && /retriev|plan|execut|prepar|sav|work/.test(st)) playCue("action");
    lastStage.current = st;
  }, [activeTask?.task?.stage]);
  const taskFor = useCallback((messageId: string) => {
    const id = taskByMessage[messageId];
    return id ? tasks[id] ?? null : null;
  }, [taskByMessage, tasks]);

  const replyLanguage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const l = messages[i].role === "assistant" ? messages[i].structured_data?.language : undefined;
      if (l === "en" || l === "pcm" || l === "yo") return l;
    }
    return null;
  }, [messages]);
  const agent = useMemo<AgentSnapshot>(() => {
    const lastAssistant = [...messages].reverse().find((x) => x.role === "assistant");
    const op = lastAssistant?.structured_data?.type === "proposal" ? lastAssistant.structured_data.operation_id : undefined;
    return deriveAgent({
      // In Live Mode a quiet stretch just listens again: not a failure worth a red ring.
      voice:
        liveMode === "listening" && voice.state === "error" && voice.error?.kind === "no_speech"
          ? { state: "idle", level: 0, error: null }
          : { state: voice.state, level: voice.level, error: voice.error },
      sending,
      busyOp,
      activeTask,
      speaker: { status: speaker.status },
      pendingProposal: !!op && statuses[op] === "pending",
      lastOutcome,
      textError,
      lang: prefs.uiLanguage,
      now: Date.now(),
      live: liveMode === "off" ? undefined : liveMode,
      interrupting,
      queue: { length: queue.length, urgentNext: queue[0]?.urgent === true },
      agentTaskStatus: agentTask?.status ?? null,
    });
    // outcomeTick re-derives when the completed/failed moment ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTask, agentTask, busyOp, interrupting, lastOutcome, liveMode, messages, outcomeTick, prefs.uiLanguage, queue, sending, speaker.status, statuses, textError, voice]);
  {
    const lastA = [...messages].reverse().find((x) => x.role === "assistant");
    const op = lastA?.structured_data?.type === "proposal" ? lastA.structured_data.operation_id : undefined;
    engagedRef.current = {
      busy: active !== null || sending || busyOp !== null || voice.state === "processing" || voice.state === "finalizing",
      awaitingConfirmation: !!op && statuses[op] === "pending",
      speaking: speaker.status === "loading" || speaker.status === "playing",
      userSpeaking: voice.state === "recording" && voice.speechDetected,
    };
  }
  const value = useMemo<MuyiwaContextValue>(
    () => ({
      agent,
      replyLanguage,
      assistantName: prefs.assistantName,
      audioLevels,
      liveMode,
      micUse: micUse(liveMode, wakeModel !== null),
      liveGreeting,
      sleepLive: () => dispatchLive({ type: "sleep", activity: engagedRef.current }),
      wakeLive: () => {
        speakerRef.current?.unlock();
        playChime(prefsRef.current.speakerDeviceId);
        dispatchLive({ type: "wake", now: Date.now(), by: "tap" });
      },
      wakeModel,
      setWakeModel: (m) => {
        setWakeModelState(m);
      },
      wakeError,
      deviceNotice,
      queued,
      queue,
      removeQueued,
      clearQueue,
      interrupt,
      degraded,
      startLive: () => {
        // Opened by a tap: unlock audio for spoken replies, greet locally (no model call), start listening.
        speakerRef.current?.unlock();
        speakerRef.current?.stop();
        const h = new Date().getHours();
        setLiveGreeting(t(h < 12 ? "live.greet.morning" : h < 17 ? "live.greet.afternoon" : "live.greet.evening"));
        dispatchLive({ type: "start", now: Date.now() });
      },
      pauseLive: () => {
        dispatchLive({ type: "pause" });
        sessionRef.current?.cancel(); // nothing is sent; the microphone is released
      },
      resumeLive: () => {
        speakerRef.current?.unlock();
        dispatchLive({ type: "resume", now: Date.now() });
      },
      endLive: () => {
        dispatchLive({ type: "end" });
        setLiveGreeting(null);
        sessionRef.current?.cancel();
      },
      configured,
      conversationId,
      messages,
      statuses,
      sending,
      busyOp,
      textError,
      lastVoiceMessages,
      peek,
      closePeek: () => setPeek(null),
      voice,
      activeTask,
      taskFor,
      live,
      speaker,
      setVoiceReplies: (mode) => {
        speakerRef.current?.setMode(mode);
        updatePrefs({ voiceReplies: mode });
      },
      replay: (id) => {
        speakerRef.current?.unlock();
        void speakerRef.current?.replay(id);
      },
      stopSpeaking: () => {
        const st = speakerRef.current?.snapshot.status;
        speakerRef.current?.stop(); // audio only — never touches a saved record
        if (st === "playing" || st === "loading") finished("interrupted");
      },
      hydrate,
      sendText,
      decide,
      agentTask,
      controlAgentTask,
      resumeAgentTask,
      agentTaskError,
      newChat,
      startVoice: () => {
        // A new recording silences Muyiwa immediately (it never cancels a database task).
        // Tapping the mic while a request is still being understood interrupts it first.
        if (abortRef.current && !abortRef.current.signal.aborted) {
          setInterrupting(true);
          abortRef.current.abort();
        }
        speakerRef.current?.stop();
        speakerRef.current?.unlock();
        setLastVoiceMessages([]);
        void sessionRef.current?.start();
      },
      finishVoice: () => void sessionRef.current?.finish(),
      cancelVoice: () => sessionRef.current?.cancel(),
      retryVoice: () => void sessionRef.current?.retry(),
      resetVoice: () => {
        sessionRef.current?.reset();
        setLastVoiceMessages([]);
      },
    }),
    [activeTask, agent, audioLevels, busyOp, configured, conversationId, finished, liveMode, liveGreeting, wakeModel, wakeError, deviceNotice, queued, queue, removeQueued, clearQueue, interrupt, degraded, prefs.assistantName, t, updatePrefs, decide, agentTask, controlAgentTask, resumeAgentTask, agentTaskError, hydrate, lastVoiceMessages, peek, live, messages, newChat, replyLanguage, sendText, sending, speaker, statuses, taskFor, textError, voice],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
