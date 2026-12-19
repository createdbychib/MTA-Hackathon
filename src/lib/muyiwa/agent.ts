// Muyiwa's agent lifecycle: the ONE state the whole interface reads (presence
// orb, mic button, dock, labels). It is DERIVED, never set directly, from the
// sources that already track reality:
//   - the voice session (mic permission, recording, finalizing, upload);
//   - the in-flight request and its backend progress events (Realtime / DB);
//   - the confirmation card status and an in-flight Confirm/Cancel;
//   - the voice output controller (fetching audio, playing);
//   - the last outcome (a reply arrived / a request failed).
// Because nothing is stored here, the orb cannot say "working" after the
// backend has finished or failed. No state is invented: there is no
// "verifying" or percentage, because the backend reports neither separately.

import type { VoiceState } from "../voice/session.ts";
import type { SpeakerStatus } from "../voice/speaker.ts";
import type { LiveMode } from "../voice/live.ts";
import { taskHeadline, type TaskState } from "./tasks.ts";

export type AgentStage =
  | "idle"
  | "listening"
  | "finalizing_input"
  | "transcribing" // a recording was sent; nothing heard back from the server yet
  | "modifying" // an urgent correction is waiting for the current request to finish
  | "cancelling" // an interrupt was sent; waiting for the request/task to stop
  | "paused" // an analysis task is paused (Resume continues it)
  | "queued" // instructions are waiting for their turn
  | "understanding"
  | "planning"
  | "retrieving_context"
  | "working"
  | "awaiting_confirmation"
  | "executing"
  | "responding"
  | "speaking"
  | "completed"
  | "interrupted"
  | "failed"
  | "sleeping" // Live Mode, idle: only the local wake phrase (or a tap) wakes it
  | "waking"; // the brief acknowledgement after waking

export type AgentInputs = {
  voice: { state: VoiceState; level: number; error: { message: string } | null };
  /** A typed message is in flight. */
  sending: boolean;
  /** A Confirm/Cancel tap is in flight. */
  busyOp: string | null;
  activeTask: { kind: TaskState["kind"]; task: TaskState | null } | null;
  speaker: { status: SpeakerStatus };
  /** The latest card is a proposal still waiting for Confirm/Cancel. */
  pendingProposal: boolean;
  /** The most recent finished request, for a brief completed/failed state. */
  lastOutcome: { kind: "completed" | "failed" | "interrupted"; at: number } | null;
  textError: string | null;
  /** The app's interface language (activity descriptions follow it). */
  lang: "en" | "pcm" | "yo" | "ig" | "ha";
  now: number;
  /** Live Mode state (absent = not in Live Mode). */
  live?: LiveMode;
  /** The trader interrupted and the request/task has not stopped yet. */
  interrupting?: boolean;
  /** Waiting instructions, and whether the next one is an urgent correction. */
  queue?: { length: number; urgentNext: boolean };
  /** The current analysis task's database status (paused tasks show as paused). */
  agentTaskStatus?: string | null;
};

export type AgentSnapshot = {
  stage: AgentStage;
  /** Short human label in the conversation language (backend wording when a task is running). */
  label: string;
  /** 0..1 microphone level while listening (real input), else 0. */
  level: number;
  /** Something is in progress (disable conflicting actions). */
  busy: boolean;
};

/** How long a finished request shows as completed/failed before returning to idle. */
export const OUTCOME_MS = 2500;

/** Backend progress stage → lifecycle stage. Unknown stages are "working", never "completed". */
export function stageFromTask(stage: string): AgentStage {
  switch (stage) {
    case "received":
    case "interpreting":
      return "understanding";
    case "understood":
    case "preparing_action":
      return "planning";
    case "resolving_entities":
    case "retrieving_data":
      return "retrieving_context";
    case "awaiting_confirmation":
      return "awaiting_confirmation";
    case "executing_action":
      return "executing";
    case "completed":
    case "cancelled":
      return "completed";
    case "failed":
      return "failed";
    default:
      return "working";
  }
}

type LabelKey = "sleeping" | "waking" | "idle" | "listening" | "finalizing_input" | "sending" | "saving" | "responding" | "speaking" | "awaiting_confirmation" | "completed" | "interrupted" | "failed" | "transcribing" | "cancelling" | "modifying" | "paused" | "queued";
// Igbo/Hausa: beta, unreviewed; any missing entry shows English.
const LABELS: Record<LabelKey, { en: string } & Partial<Record<Exclude<AgentInputs["lang"], "en">, string>>> = {
  sleeping: { en: "Sleeping", pcm: "I dey sleep", yo: "Mo n sun", ig: "Ana m ehi ụra", ha: "Ina barci" },
  waking: { en: "I'm here", pcm: "I dey here", yo: "Mo wa nibi", ig: "Anọ m ebe a", ha: "Ina nan" },
  idle: { en: "Tap to speak", pcm: "Tap make you talk", yo: "Te ki e soro", ig: "Pịa ka ị kwuo okwu", ha: "Taɓa don yin magana" },
  listening: { en: "Listening…", pcm: "I dey listen…", yo: "Mo n gbo…", ig: "Ana m ege ntị…", ha: "Ina saurare…" },
  finalizing_input: { en: "Finishing your recording…", pcm: "I dey finish your recording…", yo: "Mo n pari gbigbasile…", ig: "Ana m emecha ndekọ…", ha: "Ina kammala nadi…" },
  sending: { en: "Sending…", pcm: "I dey send am…", yo: "Mo n fi ranse…", ig: "Ana m ezipu…", ha: "Ina aikawa…" },
  saving: { en: "Working on it…", pcm: "I dey do am…", yo: "Mo n se e…", ig: "Ana m arụ ya…", ha: "Ina aiki a kai…" },
  responding: { en: "Getting my voice ready…", pcm: "I dey ready my voice…", yo: "Mo n pese ohun mi…" },
  speaking: { en: "Speaking", pcm: "I dey talk", yo: "Mo n soro", ig: "Ana m ekwu okwu", ha: "Ina magana" },
  awaiting_confirmation: { en: "Waiting for your confirmation", pcm: "I dey wait make you confirm", yo: "Mo n duro de ijerisi yin", ig: "Ana m eche nkwenye gị", ha: "Ina jiran tabbacinka" },
  completed: { en: "Done", pcm: "E don finish", yo: "O ti pari", ig: "Emechara", ha: "An gama" },
  interrupted: { en: "Stopped", pcm: "I don stop", yo: "Mo ti duro", ig: "Akwụsịla", ha: "An tsaya" },
  failed: { en: "That didn't work", pcm: "E no work", yo: "Ko sise", ig: "Ọ rụghị ọrụ", ha: "Bai yi aiki ba" },
  transcribing: { en: "Hearing what you said…", pcm: "I dey hear wetin you talk…", yo: "Mo n gbo ohun ti e so…" },
  cancelling: { en: "Stopping…", pcm: "I dey stop…", yo: "Mo n duro…" },
  modifying: { en: "Got your correction — applying it next", pcm: "I don hear your correction — I go apply am next", yo: "Mo ti gbo atunse yin — maa lo o leyin eyi" },
  paused: { en: "Paused — tap Resume to continue", pcm: "I don pause — tap Resume make I continue", yo: "Mo ti da duro — e te Resume" },
  queued: { en: "Next up", pcm: "Next one dey wait", yo: "Eyi to kan n duro" },
};

export function deriveAgent(i: AgentInputs): AgentSnapshot {
  const L = (k: LabelKey) => LABELS[k][i.lang] ?? LABELS[k].en;
  const taskLangFor = i.lang === "pcm" || i.lang === "yo" ? i.lang : "en";
  const v = i.voice.state;

  // 0. Live Mode sleep / wake (the Live controller only sleeps when nothing is pending).
  if (i.live === "waking") return { stage: "waking", label: L("waking"), level: 0, busy: false };
  if (i.live === "sleeping" && v !== "recording" && v !== "processing" && !i.sending && i.busyOp === null && i.activeTask === null) {
    return { stage: "sleeping", label: L("sleeping"), level: 0, busy: false };
  }

  // 1. The microphone is open: listening (level is the real input level).
  if (v === "requesting_permission" || v === "recording") {
    return { stage: "listening", label: L("listening"), level: v === "recording" ? Math.max(0, Math.min(1, i.voice.level)) : 0, busy: true };
  }
  if (v === "finalizing") return { stage: "finalizing_input", label: L("finalizing_input"), level: 0, busy: true };

  // 2. A request is in flight: follow the backend's own progress events.
  const inFlight = i.activeTask !== null || v === "processing" || i.sending || i.busyOp !== null;
  if (inFlight && i.interrupting) return { stage: "cancelling", label: L("cancelling"), level: 0, busy: true };
  if (inFlight && i.queue?.urgentNext) return { stage: "modifying", label: L("modifying"), level: 0, busy: true };
  if (inFlight) {
    const t = i.activeTask?.task ?? null;
    if (t && t.events.length) {
      const last = t.events[t.events.length - 1];
      return { stage: stageFromTask(last.stage), label: taskHeadline(t, taskLangFor), level: 0, busy: true };
    }
    // No event yet (or live updates disconnected): say only what is certain.
    if (i.busyOp !== null) return { stage: "executing", label: L("saving"), level: 0, busy: true };
    if (v === "processing") return { stage: "transcribing", label: L("transcribing"), level: 0, busy: true };
    return { stage: "understanding", label: L("sending"), level: 0, busy: true };
  }

  // 3. A recording failed (with its own recovery: Retry / re-record).
  if (v === "error") return { stage: "failed", label: i.voice.error?.message ?? L("failed"), level: 0, busy: false };

  // 4. Speaking a stored reply.
  if (i.speaker.status === "playing") return { stage: "speaking", label: L("speaking"), level: 0, busy: false };
  if (i.speaker.status === "loading") return { stage: "responding", label: L("responding"), level: 0, busy: false };

  // 4b. Work the trader parked or lined up.
  if (i.agentTaskStatus === "paused") return { stage: "paused", label: L("paused"), level: 0, busy: false };
  if (i.queue && i.queue.length > 0) return { stage: "queued", label: L("queued"), level: 0, busy: true };

  // 5. A real card is waiting for the trader.
  if (i.pendingProposal) return { stage: "awaiting_confirmation", label: L("awaiting_confirmation"), level: 0, busy: false };

  // 6. Brief completion / failure, then idle.
  if (i.lastOutcome && i.now - i.lastOutcome.at < OUTCOME_MS) {
    if (i.lastOutcome.kind === "interrupted") return { stage: "interrupted", label: L("interrupted"), level: 0, busy: false };
    return i.lastOutcome.kind === "completed"
      ? { stage: "completed", label: L("completed"), level: 0, busy: false }
      : { stage: "failed", label: i.textError ?? L("failed"), level: 0, busy: false };
  }
  if (i.textError) return { stage: "failed", label: i.textError, level: 0, busy: false };
  return { stage: "idle", label: L("idle"), level: 0, busy: false };
}
