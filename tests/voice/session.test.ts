// Voice capture lifecycle with fake browser APIs and a manual clock.
// Proves: no submission while recording, end-of-speech detection, natural
// pauses survive, Finish/Cancel, no empty submissions, one submission per
// recording, retry keeps the recording and turn id, resources released.
import { test } from "node:test";
import assert from "node:assert/strict";
import { VoiceSession, type SubmitResult, type VoiceDeps, type VoiceSnapshot, type VoiceTurn } from "../../src/lib/voice/session.ts";
import { Vad } from "../../src/lib/voice/vad.ts";

// ── Fakes ────────────────────────────────────────────────────────────────
class FakeTrack {
  stopped = false;
  private listeners: (() => void)[] = [];
  stop() {
    this.stopped = true;
  }
  addEventListener(type: string, fn: () => void) {
    if (type === "ended") this.listeners.push(fn);
  }
  /** What the browser does when the device is unplugged or access is revoked. */
  end() {
    this.listeners.forEach((fn) => fn());
  }
}
class FakeStream {
  tracks = [new FakeTrack()];
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
}
class FakeRecorder {
  static supported = new Set(["audio/webm;codecs=opus", "audio/webm"]);
  static isTypeSupported(t: string) {
    return FakeRecorder.supported.has(t);
  }
  static last: FakeRecorder | null = null;
  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: ((e: Event) => void) | null = null;
  onerror: (() => void) | null = null;
  bytesPerFlush: number;
  constructor(_s: unknown, opts?: { mimeType?: string }) {
    this.mimeType = opts?.mimeType ?? "audio/webm";
    this.bytesPerFlush = FakeRecorder.nextBytes;
    FakeRecorder.last = this;
  }
  static nextBytes = 6000;
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    // Real browsers deliver the final chunk asynchronously, then 'stop'.
    setTimeout(() => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array(this.bytesPerFlush)], { type: this.mimeType }) });
      setTimeout(() => this.onstop?.(new Event("stop")), 0);
    }, 5);
  }
}

function harness(opts: { deny?: string; noRecorder?: boolean; submit?: (t: VoiceTurn) => Promise<SubmitResult> } = {}) {
  let now = 0;
  let tick: (() => void) | null = null;
  let level = 0.002; // quiet room
  let ctxClosed = false;
  const streams: FakeStream[] = [];
  const submits: { turn: VoiceTurn; at: number; stateAtCall: string }[] = [];
  const states: string[] = [];
  let ids = 0;
  const deps: VoiceDeps = {
    getUserMedia: async () => {
      if (opts.deny) throw Object.assign(new Error("denied"), { name: opts.deny });
      const s = new FakeStream();
      streams.push(s);
      return s as unknown as MediaStream;
    },
    MediaRecorder: opts.noRecorder ? undefined : (FakeRecorder as unknown as VoiceDeps["MediaRecorder"]),
    createAudioContext: () => ({
      createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
      createAnalyser: () => ({ fftSize: 2048, getFloatTimeDomainData: (b: Float32Array) => b.fill(level) }),
      close: async () => {
        ctxClosed = true;
      },
    }),
    now: () => now,
    setInterval: (fn) => {
      tick = fn;
      return 1;
    },
    clearInterval: () => {
      tick = null;
    },
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
  };
  const submit = opts.submit ?? (async (): Promise<SubmitResult> => ({ ok: true }));
  const session: VoiceSession = new VoiceSession(
    deps,
    async (turn) => {
      submits.push({ turn, at: now, stateAtCall: session.snapshot.state });
      return submit(turn);
    },
    (s: VoiceSnapshot) => {
      if (states[states.length - 1] !== s.state) states.push(s.state);
    },
  );
  /** Advance the clock in 50 ms ticks at a given input level. */
  const run = (ms: number, lvl: number) => {
    level = lvl;
    for (let t = 0; t < ms; t += 50) {
      now += 50;
      tick?.();
    }
  };
  const settle = () => new Promise((r) => setTimeout(r, 40));
  return { session, run, settle, submits, states, streams, get ctxClosed() { return ctxClosed; }, get ticking() { return tick !== null; } };
}
const SPEECH = 0.08;
const QUIET = 0.002;

// ── VAD ──────────────────────────────────────────────────────────────────
test("VAD: speech then 1.9 s of silence ends the turn; shorter pauses do not", () => {
  const v = new Vad();
  let t = 0;
  const feed = (ms: number, l: number) => {
    let last = "continue";
    for (let i = 0; i < ms; i += 50) last = v.feed(l, (t += 50));
    return last;
  };
  feed(400, QUIET);
  assert.equal(feed(1500, SPEECH), "continue");
  assert.equal(v.speechDetected, true);
  assert.equal(feed(1200, QUIET), "continue", "a 1.2 s pause keeps listening");
  assert.equal(feed(800, SPEECH), "continue");
  assert.equal(feed(1800, QUIET), "continue");
  assert.equal(feed(200, QUIET), "end_of_speech");
});

test("VAD: syllabic speech (on/off every 150 ms) is detected; gaps between syllables don't reset it", () => {
  const v = new Vad();
  let t = 0;
  for (let i = 0; i < 8; i++) v.feed(QUIET, (t += 50));
  for (let i = 0; i < 24; i++) v.feed(Math.floor(i / 3) % 2 === 0 ? SPEECH : QUIET, (t += 50));
  assert.equal(v.speechDetected, true);
});

test("VAD: steady background noise and short clicks are not speech", () => {
  const v = new Vad();
  let t = 0;
  for (let i = 0; i < 40; i++) v.feed(0.03, (t += 50)); // noisy market: floor adapts
  for (let i = 0; i < 100; i++) v.feed(0.035, (t += 50));
  assert.equal(v.speechDetected, false, "noise a little above the floor is not speech");
  v.feed(0.5, (t += 50));
  v.feed(0.5, (t += 50)); // 100 ms bang
  for (let i = 0; i < 10; i++) v.feed(0.03, (t += 50));
  assert.equal(v.speechDetected, false, "a short bang is not speech");
});

// ── Session lifecycle ────────────────────────────────────────────────────
test("permission granted → recording; nothing is submitted while recording", async () => {
  const h = harness();
  await h.session.start();
  assert.equal(h.session.snapshot.state, "recording");
  h.run(400, QUIET);
  h.run(3000, SPEECH);
  h.run(1200, QUIET); // a natural pause
  h.run(2000, SPEECH);
  assert.equal(h.submits.length, 0, "no request during recording, even across pauses");
  assert.equal(h.session.snapshot.state, "recording");
});

test("end-of-speech detected locally → finalizes, waits for the last data, submits exactly once", async () => {
  const h = harness();
  await h.session.start();
  h.run(400, QUIET);
  h.run(2500, SPEECH);
  h.run(2000, QUIET);
  assert.equal(h.session.snapshot.state, "finalizing");
  h.run(3000, QUIET); // more ticks after finishing must not resubmit
  await h.settle();
  assert.equal(h.submits.length, 1);
  assert.equal(h.submits[0].stateAtCall, "processing");
  assert.equal(h.submits[0].turn.blob.size, 6000, "the final chunk was included");
  assert.equal(h.submits[0].turn.mimeType, "audio/webm");
  assert.ok(h.submits[0].turn.durationMs >= 4750 && h.submits[0].turn.durationMs <= 4950, `ended ~1.9 s after speech: ${h.submits[0].turn.durationMs}`);
  assert.equal(h.session.snapshot.state, "success");
  assert.deepEqual(h.states, ["requesting_permission", "recording", "finalizing", "processing", "success"]);
});

test("manual Finish works and rapid double-clicks produce one submission", async () => {
  const h = harness();
  await h.session.start();
  h.run(400, QUIET);
  h.run(1000, SPEECH);
  await Promise.all([h.session.finish(), h.session.finish(), h.session.finish()]);
  await h.settle();
  assert.equal(h.submits.length, 1);
});

test("Cancel discards the recording: no submission, microphone released", async () => {
  const h = harness();
  await h.session.start();
  h.run(400, QUIET);
  h.run(1500, SPEECH);
  h.session.cancel();
  await h.settle();
  assert.equal(h.submits.length, 0);
  assert.equal(h.session.snapshot.state, "idle");
  assert.equal(h.streams[0].tracks[0].stopped, true);
  assert.equal(h.ctxClosed, true);
  assert.equal(h.ticking, false);
});

test("Finish with no speech (silence or noise only) sends nothing", async () => {
  const h = harness();
  await h.session.start();
  h.run(3000, QUIET);
  await h.session.finish();
  await h.settle();
  assert.equal(h.submits.length, 0);
  assert.equal(h.session.snapshot.error?.kind, "no_speech");
});

test("no speech for 15 s → stops on its own, sends nothing", async () => {
  const h = harness();
  await h.session.start();
  h.run(15_100, QUIET);
  await h.settle();
  assert.equal(h.submits.length, 0);
  assert.equal(h.session.snapshot.error?.kind, "no_speech");
  assert.equal(h.streams[0].tracks[0].stopped, true);
});

test("60 s maximum: a non-stop speaker is cut off and submitted once", async () => {
  const h = harness();
  await h.session.start();
  h.run(400, QUIET);
  h.run(61_000, SPEECH);
  await h.settle();
  assert.equal(h.submits.length, 1);
  assert.ok(h.submits[0].turn.durationMs <= 60_050);
});

test("empty recorder output is never submitted", async () => {
  FakeRecorder.nextBytes = 0;
  try {
    const h = harness();
    await h.session.start();
    h.run(400, QUIET);
    h.run(1000, SPEECH);
    await h.session.finish();
    await h.settle();
    assert.equal(h.submits.length, 0);
  } finally {
    FakeRecorder.nextBytes = 6000;
  }
});

test("permission denied → clear error, nothing recorded", async () => {
  const h = harness({ deny: "NotAllowedError" });
  await h.session.start();
  assert.equal(h.session.snapshot.state, "error");
  assert.equal(h.session.snapshot.error?.kind, "permission_denied");
  assert.equal(h.submits.length, 0);
});

test("no microphone hardware → specific error", async () => {
  const h = harness({ deny: "NotFoundError" });
  await h.session.start();
  assert.equal(h.session.snapshot.error?.kind, "no_microphone");
});

test("unsupported MediaRecorder → error, never asks for the microphone", async () => {
  const h = harness({ noRecorder: true });
  await h.session.start();
  assert.equal(h.session.snapshot.error?.kind, "unsupported");
  assert.equal(h.streams.length, 0);
});

test("no supported audio format → unsupported", async () => {
  const saved = FakeRecorder.supported;
  FakeRecorder.supported = new Set();
  try {
    const h = harness();
    await h.session.start();
    assert.equal(h.session.snapshot.error?.kind, "unsupported");
  } finally {
    FakeRecorder.supported = saved;
  }
});

test("network error keeps the recording; Retry resends the SAME turn id; then succeeds", async () => {
  let calls = 0;
  const h = harness({
    submit: async () => (++calls === 1 ? { ok: false, message: "offline", retryable: true } : { ok: true }),
  });
  await h.session.start();
  h.run(400, QUIET);
  h.run(1500, SPEECH);
  await h.session.finish();
  await h.settle();
  assert.equal(h.session.snapshot.state, "error");
  assert.equal(h.session.snapshot.hasRecording, true);
  await h.session.retry();
  assert.equal(h.submits.length, 2);
  assert.equal(h.submits[1].turn.id, h.submits[0].turn.id, "same client_turn_id for the retry");
  assert.equal(h.submits[1].turn.blob, h.submits[0].turn.blob);
  assert.equal(h.session.snapshot.state, "success");
});

test("a thrown network error is retryable too; a non-retryable failure drops the recording", async () => {
  const h = harness({ submit: async () => { throw new TypeError("Failed to fetch"); } });
  await h.session.start();
  h.run(400, QUIET);
  h.run(1500, SPEECH);
  await h.session.finish();
  await h.settle();
  assert.equal(h.session.snapshot.error?.retryable, true);
  assert.equal(h.session.snapshot.hasRecording, true);

  const h2 = harness({ submit: async () => ({ ok: false, message: "no speech", retryable: false }) });
  await h2.session.start();
  h2.run(400, QUIET);
  h2.run(1500, SPEECH);
  await h2.session.finish();
  await h2.settle();
  assert.equal(h2.session.snapshot.hasRecording, false);
  await h2.session.retry();
  assert.equal(h2.submits.length, 1, "nothing to retry");
});

test("start is ignored while recording or processing (no overlapping sessions)", async () => {
  let release!: () => void;
  const h = harness({ submit: () => new Promise((r) => (release = () => r({ ok: true }))) });
  await h.session.start();
  await h.session.start();
  assert.equal(h.streams.length, 1);
  h.run(400, QUIET);
  h.run(1500, SPEECH);
  const f = h.session.finish();
  await h.settle();
  assert.equal(h.session.snapshot.state, "processing");
  await h.session.start();
  h.session.cancel(); // cannot un-send an in-flight request
  assert.equal(h.session.snapshot.state, "processing");
  release();
  await f;
  assert.equal(h.streams.length, 1);
  assert.equal(h.submits.length, 1);
});

test("resources are released after a successful turn and on dispose", async () => {
  const h = harness();
  await h.session.start();
  h.run(400, QUIET);
  h.run(1500, SPEECH);
  await h.session.finish();
  await h.settle();
  assert.equal(h.streams[0].tracks[0].stopped, true);
  assert.equal(h.ctxClosed, true);
  assert.equal(h.ticking, false);

  const h2 = harness();
  await h2.session.start();
  h2.session.dispose(); // component unmount
  assert.equal(h2.streams[0].tracks[0].stopped, true);
  assert.equal(h2.ticking, false);
});

test("cancel while the permission prompt is open: the late stream is stopped immediately", async () => {
  let grant!: () => void;
  const track = new FakeTrack();
  const h = harness();
  const deps = (h.session as unknown as { deps: VoiceDeps }).deps;
  deps.getUserMedia = () => new Promise((r) => (grant = () => r({ getTracks: () => [track] } as unknown as MediaStream)));
  const p = h.session.start();
  assert.equal(h.session.snapshot.state, "requesting_permission");
  h.session.cancel();
  grant();
  await p;
  assert.equal(track.stopped, true);
  assert.equal(h.session.snapshot.state, "idle");
});

test("microphone disconnects mid-recording: stops listening, sends nothing, releases everything, says why and allows retry", async () => {
  const h = harness();
  await h.session.start();
  h.run(2000, SPEECH);
  assert.equal(h.session.snapshot.state, "recording");
  h.streams[0].tracks[0].end(); // headset unplugged
  await h.settle();
  const snap = h.session.snapshot;
  assert.equal(snap.state, "error", "no longer 'recording'");
  assert.equal(snap.error?.kind, "mic_disconnected");
  assert.equal(snap.error?.retryable, true);
  assert.match(snap.error!.message, /nothing was sent/i);
  assert.equal(h.submits.length, 0, "a half recording is never submitted");
  assert.equal(h.streams[0].tracks[0].stopped, true, "stream released");
  assert.equal(h.ctxClosed, true, "audio context closed");
  assert.equal(h.ticking, false, "level timer stopped");
  h.run(3000, SPEECH); // late ticks change nothing
  assert.equal(h.session.snapshot.state, "error");
  await h.session.start(); // the user can try again with the microphone back
  assert.equal(h.session.snapshot.state, "recording");
});

test("a track ending after Finish (normal teardown) is not reported as a disconnect", async () => {
  const h = harness();
  await h.session.start();
  h.run(400, QUIET);
  h.run(2500, SPEECH);
  h.run(2000, QUIET); // end of speech
  await h.settle();
  assert.equal(h.submits.length, 1);
  h.streams[0].tracks[0].end();
  await h.settle();
  assert.notEqual(h.session.snapshot.error?.kind, "mic_disconnected");
});
