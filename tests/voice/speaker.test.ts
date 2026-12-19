// Voice output controller and task-progress view, with fake audio. No browser.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { VoiceOutput, type AudioLike, type SpeakableReply, type SpeakerSnapshot } from "../../src/lib/voice/speaker.ts";
import { mergeTask, stageLabel, taskHeadline, taskSteps, type TaskState } from "../../src/lib/muyiwa/tasks.ts";

class FakeAudio implements AudioLike {
  src = "";
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  played: string[] = [];
  paused = 0;
  refuse: string | null = null;
  async play() {
    if (this.refuse) {
      const e = new Error("blocked");
      e.name = this.refuse;
      throw e;
    }
    this.played.push(this.src);
  }
  pause() {
    this.paused++;
  }
  end() {
    this.onended?.();
  }
}

function rig(opts: { fail?: Record<string, { code: string; message: string }>; delay?: Record<string, Promise<void>> } = {}) {
  const audio = new FakeAudio();
  const fetched: string[] = [];
  const store = new Map<string, string>();
  const snaps: SpeakerSnapshot[] = [];
  const s = new VoiceOutput(
    {
      fetchSpeech: async (id, pace) => {
        fetched.push(`${id}:${pace}`);
        await opts.delay?.[id];
        const f = opts.fail?.[id];
        return f ? { ok: false, ...f } : { ok: true, blob: new Blob([id]) };
      },
      createAudio: () => audio,
      createUrl: (b) => `blob:${fetched[fetched.length - 1]}:${b.size}`,
      revokeUrl: () => {},
      storage: { get: (k) => store.get(k) ?? null, set: (k, v) => void store.set(k, v) },
    },
    (x) => snaps.push(x),
  );
  s.setConversation("c1");
  return { s, audio, fetched, store, snaps };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const reply = (id: string, type = "answer", extra: Partial<NonNullable<SpeakableReply["structured_data"]>> = {}): SpeakableReply => ({
  id, role: "assistant", structured_data: { type, ...extra },
});

describe("voice output controller", () => {
  test("auto mode: speaks after a spoken turn, not after a typed one", async () => {
    const { s, fetched } = rig();
    s.offer([reply("m1")], "c1", false);
    await tick();
    assert.deepEqual(fetched, []);
    s.offer([reply("m2")], "c1", true);
    await tick();
    assert.deepEqual(fetched, ["m2:normal"]);
  });

  test("once a conversation used voice, later replies there (e.g. after Confirm taps) are spoken", async () => {
    const { s, fetched } = rig();
    s.markVoiceConversation("c1");
    s.offer([reply("r1", "result")], "c1", false);
    await tick();
    assert.deepEqual(fetched, ["r1:normal"]);
  });

  test("each reply is spoken automatically once; replay is explicit and uses the cache", async () => {
    const { s, fetched, audio } = rig();
    s.offer([reply("m1")], "c1", true);
    await tick();
    audio.end();
    s.offer([reply("m1")], "c1", true);
    await tick();
    assert.equal(fetched.length, 1);
    await s.replay("m1");
    assert.equal(fetched.length, 1, "cached audio reused");
    assert.equal(audio.played.length, 2);
  });

  test("stale conversation and stopped playback are never spoken", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { s, audio } = rig({ delay: { slow: gate } });
    s.offer([reply("x")], "other-conversation", true);
    s.offer([reply("slow")], "c1", true);
    await tick();
    s.stop(); // trader tapped the mic while audio was loading
    release();
    await tick();
    await tick();
    assert.deepEqual(audio.played, [], "nothing plays after stop");
    assert.equal(s.snapshot.status, "idle");
  });

  test("priority: a saved result interrupts a normal reply; a normal reply waits behind a confirmation question", async () => {
    const { s, audio } = rig();
    s.offer([reply("a1")], "c1", true);
    await tick();
    s.offer([reply("r1", "result")], "c1", true);
    await tick();
    assert.ok(audio.paused >= 1, "lower-priority audio interrupted");
    assert.match(audio.played.at(-1)!, /r1/);
    // r1 (result) is playing: a confirmation question waits for it
    s.offer([reply("p1", "proposal")], "c1", true);
    await tick();
    assert.match(audio.played.at(-1)!, /r1/, "result is not interrupted by a question");
    // an ordinary reply arriving now does not displace the waiting question
    s.offer([reply("a2")], "c1", true);
    audio.end();
    await tick();
    await tick();
    assert.match(audio.played.at(-1)!, /p1/, "the question plays after the result");
    audio.end();
    await tick();
    assert.ok(!audio.played.some((x) => /a2/.test(x)), "the less important reply was not queued (it stays on screen with Play)");
  });

  test("silent replies and command replies are never fetched", async () => {
    const { s, fetched } = rig();
    s.offer([reply("q", "info", { speech: null })], "c1", true);
    s.offer([reply("cmd", "info", { speech: null, voice: { command: "stop" } })], "c1", true);
    await tick();
    assert.deepEqual(fetched, []);
  });

  test("commands: mute persists and stops; slower replays the target slowly; repeat replays", async () => {
    const { s, fetched, store } = rig();
    s.offer([reply("m1")], "c1", true);
    await tick();
    s.offer([reply("c1r", "info", { speech: null, voice: { command: "slower", target: "m1" } })], "c1", true);
    await tick();
    assert.equal(fetched.at(-1), "m1:slow");
    assert.equal(store.get("mta.muyiwa.voicePace"), "slow");
    s.offer([reply("c2r", "info", { speech: null, voice: { command: "mute" } })], "c1", true);
    assert.equal(s.snapshot.mode, "off");
    assert.equal(store.get("mta.muyiwa.voiceReplies"), "off");
    s.offer([reply("m2")], "c1", true);
    await tick();
    assert.ok(!fetched.includes("m2:slow"), "muted: nothing spoken automatically");
    s.offer([reply("c3r", "info", { speech: null, voice: { command: "repeat", target: "m1" } })], "c1", true);
    await tick();
    assert.equal(fetched.filter((f) => f === "m1:slow").length, 1, "repeat reuses cached slow audio");
  });

  test("preferences survive a reload", () => {
    const { store } = rig();
    store.set("mta.muyiwa.voiceReplies", "on");
    const s2 = new VoiceOutput(
      { fetchSpeech: async () => ({ ok: true, blob: new Blob([]) }), createAudio: () => new FakeAudio(), createUrl: () => "", revokeUrl: () => {},
        storage: { get: (k) => store.get(k) ?? null, set: () => {} } },
      () => {},
    );
    assert.equal(s2.snapshot.mode, "on");
  });

  test("autoplay refusal becomes 'blocked' (tap to hear), not an error loop", async () => {
    const { s, audio, fetched } = rig();
    audio.refuse = "NotAllowedError";
    s.offer([reply("m1")], "c1", true);
    await tick();
    await tick();
    assert.equal(s.snapshot.status, "blocked");
    assert.equal(s.snapshot.messageId, "m1");
    assert.equal(fetched.length, 1, "no automatic retries");
  });

  test("language not supported: notice shown, text untouched, nothing played", async () => {
    const { s, audio } = rig({ fail: { y1: { code: "language_unsupported", message: "Not in Yoruba yet." } } });
    s.offer([reply("y1")], "c1", true);
    await tick();
    assert.equal(s.snapshot.status, "unavailable");
    assert.deepEqual(s.snapshot.notice, { messageId: "y1", text: "Not in Yoruba yet." });
    assert.deepEqual(audio.played, []);
  });

  test("a new conversation stops playback", async () => {
    const { s, audio } = rig();
    s.offer([reply("m1")], "c1", true);
    await tick();
    s.setConversation(null);
    assert.ok(audio.paused >= 1);
    assert.equal(s.snapshot.status, "idle");
  });
});

const task = (seq: number, events: [string, string?][], status: TaskState["status"] = "processing"): TaskState => ({
  client_turn_id: "11111111-1111-4111-8111-111111111111", conversation_id: "c", kind: "voice", status,
  stage: events.at(-1)![0], seq, updated_at: `2026-12-17T00:00:0${seq}Z`,
  events: events.map(([stage, detail], i) => ({ seq: i + 1, stage, detail })),
});

describe("task progress view", () => {
  test("newer seq wins; duplicates and late (older) deliveries are ignored", () => {
    let m = mergeTask({}, task(3, [["received"], ["interpreting"], ["understood", "record_sale"]]));
    const same = mergeTask(m, task(3, [["received"], ["interpreting"], ["understood", "record_sale"]]));
    assert.equal(same, m);
    const older = mergeTask(m, task(2, [["received"], ["interpreting"]]));
    assert.equal(older, m);
    m = mergeTask(m, task(4, [["received"], ["interpreting"], ["understood"], ["resolving_entities", "customer"]]));
    assert.equal(Object.values(m)[0].seq, 4);
    assert.deepEqual(mergeTask(m, { client_turn_id: "not-a-uuid", seq: 9, stage: "x", events: [] }), m, "malformed payload ignored");
  });

  test("steps collapse a stage's start and result into one line; the current step is marked", () => {
    const t = task(6, [["received"], ["interpreting"], ["understood", "record_sale"], ["resolving_entities", "customer"], ["resolving_entities", "matched"], ["preparing_action", "sale"]]);
    const steps = taskSteps(t, "en");
    assert.deepEqual(steps.map((s) => s.label), ["Got your recording", "Listening to your recording", "Customer found", "Preparing the sale"]);
    assert.deepEqual(steps.map((s) => s.state), ["done", "done", "done", "current"]);
    assert.equal(taskHeadline(t, "en"), "Preparing the sale…");
    const found = task(5, [["received"], ["interpreting"], ["understood"], ["resolving_entities", "customer"], ["resolving_entities", "matched"]]);
    assert.equal(taskHeadline(found, "en"), "Customer found", "a finished result is not shown as in progress");
    assert.equal(taskSteps(found, "en").at(-1)!.state, "done");
  });

  test("finished tasks: success only when saved; failure is marked", () => {
    const ok = task(7, [["received"], ["executing_action", "sale"], ["completed", "saved"]], "completed");
    assert.equal(taskHeadline(ok, "en"), "Saved");
    assert.ok(taskSteps(ok, "en").every((s) => s.state === "done"));
    const bad = task(4, [["received"], ["executing_action", "sale"], ["failed", "not_saved"]], "completed");
    assert.equal(taskSteps(bad, "en").at(-1)!.state, "failed");
    assert.equal(taskHeadline(bad, "en"), "Not saved");
  });

  test("labels exist in all three languages", () => {
    for (const lang of ["en", "pcm", "yo"] as const) {
      assert.notEqual(stageLabel({ stage: "retrieving_data", detail: "summary" }, lang), "retrieving_data");
      assert.notEqual(stageLabel({ stage: "awaiting_confirmation" }, lang), "awaiting_confirmation");
    }
    assert.equal(stageLabel({ stage: "retrieving_data", detail: "unknown_code" }, "en"), "Checking your records", "unknown detail falls back to the stage");
  });
});
