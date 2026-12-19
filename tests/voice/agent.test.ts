// Agent lifecycle: one derived state for the whole interface. No browser.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { deriveAgent, OUTCOME_MS, stageFromTask, type AgentInputs } from "../../src/lib/muyiwa/agent.ts";
import type { TaskState } from "../../src/lib/muyiwa/tasks.ts";

const base: AgentInputs = {
  voice: { state: "idle", level: 0, error: null },
  sending: false,
  busyOp: null,
  activeTask: null,
  speaker: { status: "idle" },
  pendingProposal: false,
  lastOutcome: null,
  textError: null,
  lang: "en",
  now: 100_000,
};
const at = (o: Partial<AgentInputs>) => deriveAgent({ ...base, ...o });
const task = (stages: [string, string?][], status: TaskState["status"] = "processing"): TaskState => ({
  client_turn_id: "00000000-0000-4000-8000-000000000001", conversation_id: "c", kind: "voice", status,
  stage: stages[stages.length - 1][0], seq: stages.length, updated_at: "",
  events: stages.map(([stage, detail], i) => ({ seq: i + 1, stage, detail: detail ?? null, lang: "en" })),
});

describe("agent lifecycle", () => {
  test("1–2: mic opens → listening, with the REAL input level (clamped)", () => {
    assert.deepEqual([at({ voice: { state: "recording", level: 0.42, error: null } }).stage, at({ voice: { state: "recording", level: 0.42, error: null } }).level], ["listening", 0.42]);
    assert.equal(at({ voice: { state: "recording", level: 7, error: null } }).level, 1);
    assert.equal(at({ voice: { state: "requesting_permission", level: 0.9, error: null } }).level, 0); // not recording yet
  });
  test("3: finishing the recording → finalizing, then processing follows the request", () => {
    assert.equal(at({ voice: { state: "finalizing", level: 0, error: null } }).stage, "finalizing_input");
    const s = at({ voice: { state: "processing", level: 0, error: null }, activeTask: { kind: "voice", task: null } });
    // Prototype 1.3: a recording that was sent, with no server event yet, is "transcribing" (still nothing invented).
    assert.deepEqual([s.stage, s.label, s.busy], ["transcribing", "Hearing what you said…", true]);
  });
  test("4–6: backend events drive the stage and the label", () => {
    const go = (stages: [string, string?][]) => at({ activeTask: { kind: "voice", task: task(stages) } });
    assert.equal(go([["received"], ["interpreting", "language"]]).stage, "understanding");
    assert.equal(go([["received"], ["interpreting", "language"]]).label, "Listening and identifying the language…");
    assert.equal(at({ lang: "pcm", activeTask: { kind: "voice", task: task([["received"], ["retrieving_data", "summary"]]) } }).label, "I dey check your sales and expenses…");
    assert.equal(go([["received"], ["understood", "summary"]]).stage, "planning");
    assert.equal(go([["received"], ["retrieving_data", "summary"]]).stage, "retrieving_context");
    assert.equal(go([["received"], ["retrieving_data", "summary"]]).label, "Checking your sales and expenses…");
    assert.equal(go([["received"], ["preparing_action", "sale"]]).stage, "planning");
    assert.equal(go([["received"], ["executing_action", "sale"]]).stage, "executing");
  });
  test("7: a real pending card → awaiting confirmation (only when nothing else runs)", () => {
    assert.equal(at({ pendingProposal: true }).stage, "awaiting_confirmation");
    assert.equal(at({ pendingProposal: true, voice: { state: "recording", level: 0.1, error: null } }).stage, "listening");
  });
  test("8: completed only after the response arrived; it fades back to idle", () => {
    // While in flight, even a 'completed' progress event is shown as completed only because the backend sent it.
    assert.equal(at({ activeTask: { kind: "decision", task: task([["received"], ["executing_action", "sale"], ["completed", "saved"]], "completed") } }).stage, "completed");
    assert.equal(at({ lastOutcome: { kind: "completed", at: base.now - 100 } }).stage, "completed");
    assert.equal(at({ lastOutcome: { kind: "completed", at: base.now - OUTCOME_MS - 1 } }).stage, "idle");
  });
  test("9–10: playback → speaking; stopping returns to whatever is true (card waiting, or idle)", () => {
    assert.equal(at({ speaker: { status: "loading" } }).stage, "responding");
    assert.equal(at({ speaker: { status: "playing" } }).stage, "speaking");
    assert.equal(at({ speaker: { status: "idle" }, pendingProposal: true }).stage, "awaiting_confirmation");
    assert.equal(at({ speaker: { status: "idle" } }).stage, "idle");
  });
  test("11: a TTS failure never turns a finished save into a failure", () => {
    const s = at({ speaker: { status: "unavailable" }, lastOutcome: { kind: "completed", at: base.now - 10 } });
    assert.equal(s.stage, "completed");
  });
  test("12: nothing carried over: a fresh conversation with no inputs is idle", () => {
    assert.deepEqual(at({}), { stage: "idle", label: "Tap to speak", level: 0, busy: false });
  });
  test("a confirm tap with no events yet is 'executing', never 'completed'", () => {
    assert.equal(at({ busyOp: "op", activeTask: { kind: "decision", task: null } }).stage, "executing");
  });
  test("failures: recording errors and request errors show the real message", () => {
    assert.deepEqual([at({ voice: { state: "error", level: 0, error: { message: "Microphone blocked" } } }).stage, at({ voice: { state: "error", level: 0, error: { message: "Microphone blocked" } } }).label], ["failed", "Microphone blocked"]);
    assert.equal(at({ textError: "Couldn't reach Muyiwa." }).label, "Couldn't reach Muyiwa.");
  });
  test("labels follow the conversation language", () => {
    assert.equal(at({ lang: "pcm", voice: { state: "recording", level: 0, error: null } }).label, "I dey listen…");
    assert.equal(at({ lang: "yo" }).label, "Te ki e soro");
  });
  test("stopping playback shows 'interrupted' briefly, then idle; labels follow the interface language (ig/ha fall back)", () => {
    assert.deepEqual([at({ lastOutcome: { kind: "interrupted", at: base.now - 10 } }).stage, at({ lastOutcome: { kind: "interrupted", at: base.now - 10 } }).label], ["interrupted", "Stopped"]);
    assert.equal(at({ lang: "ha", voice: { state: "recording", level: 0, error: null } }).label, "Ina saurare…");
    assert.equal(at({ lang: "ig", speaker: { status: "loading" } }).label, "Getting my voice ready…");
  });
  test("unknown backend stages are 'working', never a success", () => {
    assert.equal(stageFromTask("something_new"), "working");
  });
});

describe("Live Mode sleep / wake in the lifecycle", () => {
  test("sleeping and waking show as their own states", () => {
    assert.deepEqual([at({ live: "sleeping" }).stage, at({ live: "sleeping" }).label], ["sleeping", "Sleeping"]);
    assert.equal(at({ live: "sleeping", lang: "yo" }).label, "Mo n sun");
    assert.equal(at({ live: "waking" }).stage, "waking");
    assert.equal(at({ live: "listening" }).stage, "idle", "listening mode with the mic between turns is idle");
  });
  test("work in flight is never shown as sleeping", () => {
    assert.notEqual(at({ live: "sleeping", sending: true }).stage, "sleeping");
    assert.notEqual(at({ live: "sleeping", busyOp: "op" }).stage, "sleeping");
    assert.notEqual(at({ live: "sleeping", activeTask: { kind: "voice", task: null } }).stage, "sleeping");
  });
});
