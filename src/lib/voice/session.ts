// One voice interaction, from microphone permission to Muyiwa's answer.
//
//   idle → requesting_permission → recording → finalizing → processing → success
//                                                                    ↘ error (recording kept, explicit retry)
//
// Guarantees:
//  - Nothing leaves the device while recording: `submit` is called only after
//    the MediaRecorder has delivered its final data and the recording is closed.
//  - One completed recording = one submission. A turn id is generated once per
//    recording and reused for explicit retries, so the server can de-duplicate.
//  - Recordings with no detected speech are never submitted.
//  - Microphone tracks and the AudioContext are released on finish, cancel,
//    error and dispose.
// Browser APIs are injected so the whole lifecycle can be tested.

import { DEFAULT_VAD, rms, Vad, type VadConfig } from "./vad.ts";
import { bandsFromFrequencyData } from "./eq.ts";
import { cleanStream } from "./denoise.ts";

export type VoiceState = "idle" | "requesting_permission" | "recording" | "finalizing" | "processing" | "success" | "error";
export type VoiceErrorKind =
  | "unsupported"
  | "permission_denied"
  | "no_microphone"
  | "mic_error"
  | "mic_disconnected"
  | "no_speech"
  | "recorder_error"
  | "submit_failed";

export type VoiceTurn = {
  id: string;
  blob: Blob;
  mimeType: string;
  durationMs: number;
  /** Pauses between words inside this utterance (ms) — derived metadata for adaptive endpointing; never uploaded. */
  pauses?: number[];
};
export type SubmitResult = { ok: true } | { ok: false; message: string; retryable: boolean };

export type VoiceSnapshot = {
  state: VoiceState;
  elapsedMs: number;
  level: number; // 0..1 for a simple meter
  speechDetected: boolean;
  error: { kind: VoiceErrorKind; message: string; retryable: boolean } | null;
  hasRecording: boolean; // a finished recording is kept for retry
};

type Analyser = {
  fftSize: number;
  getFloatTimeDomainData(buf: Float32Array): void;
  frequencyBinCount?: number;
  getByteFrequencyData?(buf: Uint8Array): void;
};
type AudioCtx = {
  createMediaStreamSource(stream: MediaStream): { connect(node: unknown): void; disconnect(): void };
  createAnalyser(): Analyser;
  close(): Promise<void>;
  sampleRate?: number;
};
type RecorderCtor = {
  new (stream: MediaStream, options?: { mimeType?: string; audioBitsPerSecond?: number }): MediaRecorder;
  isTypeSupported?(type: string): boolean;
};

export type VoiceDeps = {
  getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
  MediaRecorder?: RecorderCtor;
  createAudioContext?: () => AudioCtx;
  /** Optional on-device noise filter; returns the cleaned stream to record and a node to analyse. */
  cleanStream?: (ctx: AudioCtx, raw: MediaStream) => Promise<{ stream: MediaStream; node: unknown; mode: string; dispose(): void }>;
  now: () => number;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (h: unknown) => void;
  randomUUID: () => string;
};

/** Speech-friendly formats, best first. Checked with isTypeSupported, never assumed. */
export const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm", "audio/mp4", "audio/aac"];
const MIN_BYTES = 512;
const TICK_MS = 50;

export const VOICE_MESSAGES: Record<VoiceErrorKind, string> = {
  unsupported: "This browser can't record audio. You can still type to Muyiwa.",
  permission_denied: "Microphone access is blocked. Allow it in your browser's site settings, or type instead.",
  no_microphone: "No microphone was found on this device.",
  mic_error: "The microphone couldn't start. Close other apps using it and try again.",
  mic_disconnected: "The microphone disconnected, so nothing was sent. Reconnect it and tap to try again.",
  no_speech: "I didn't hear any speech, so nothing was sent. Try again a little closer to the phone.",
  recorder_error: "The recording failed. Please try again.",
  submit_failed: "Muyiwa couldn't process that recording.",
};

export function browserVoiceDeps(): VoiceDeps {
  const w = typeof window !== "undefined" ? window : undefined;
  const AC = w && ((w as unknown as { AudioContext?: new () => AudioCtx }).AudioContext ??
    (w as unknown as { webkitAudioContext?: new () => AudioCtx }).webkitAudioContext);
  return {
    getUserMedia: w?.navigator?.mediaDevices?.getUserMedia ? (c) => w.navigator.mediaDevices.getUserMedia(c) : undefined,
    MediaRecorder: w && "MediaRecorder" in w ? (w.MediaRecorder as unknown as RecorderCtor) : undefined,
    createAudioContext: AC ? () => new AC() : undefined,
    cleanStream: (ctx, raw) => cleanStream(ctx as unknown as AudioContext, raw),
    now: () => performance.now(),
    setInterval: (fn, ms) => window.setInterval(fn, ms),
    clearInterval: (h) => window.clearInterval(h as number),
    randomUUID: () => crypto.randomUUID(),
  };
}

export class VoiceSession {
  private snap: VoiceSnapshot = { state: "idle", elapsedMs: 0, level: 0, speechDetected: false, error: null, hasRecording: false };
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private ctx: AudioCtx | null = null;
  private source: { disconnect(): void } | null = null;
  private chain: { dispose(): void } | null = null;
  private timer: unknown = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private vad: Vad;
  private turn: VoiceTurn | null = null;
  private generation = 0; // invalidates async work from an abandoned attempt
  private disposed = false;

  private readonly deps: VoiceDeps;
  private readonly submit: (turn: VoiceTurn) => Promise<SubmitResult>;
  private readonly onChange: (s: VoiceSnapshot) => void;
  private vadConfig: Partial<VadConfig>;
  /** Latest microphone bands (0..1) while recording — read by the waveform, not pushed through React. */
  private bands: Float32Array | null = null;

  constructor(
    deps: VoiceDeps,
    submit: (turn: VoiceTurn) => Promise<SubmitResult>,
    onChange: (s: VoiceSnapshot) => void,
    vadConfig: Partial<VadConfig> = {},
  ) {
    this.deps = deps;
    this.submit = submit;
    this.onChange = onChange;
    this.vadConfig = vadConfig;
    this.vad = new Vad(vadConfig);
  }

  get snapshot(): VoiceSnapshot {
    return this.snap;
  }

  /** Real microphone frequency bands while recording, else null. */
  levels(): Float32Array | null {
    return this.snap.state === "recording" ? this.bands : null;
  }

  /**
   * Microphone to use for the NEXT recording (a headset, a USB mic…); null = the
   * system default. If the chosen one is gone, the default is used instead.
   */
  setInputDevice(deviceId: string | null): void {
    this.inputDevice = deviceId;
  }
  private inputDevice: string | null = null;
  /** True when the last recording fell back to the default microphone. */
  inputFellBack = false;

  /** Endpointing for the NEXT recording (adaptive / Live mode). Validated by the caller. */
  configure(patch: Partial<VadConfig>): void {
    this.vadConfig = { ...this.vadConfig, ...patch };
  }

  get maxMs(): number {
    return this.vadConfig.maxMs ?? DEFAULT_VAD.maxMs;
  }

  private set(patch: Partial<VoiceSnapshot>) {
    if (this.disposed) return;
    this.snap = { ...this.snap, ...patch, hasRecording: this.turn !== null };
    this.onChange(this.snap);
  }

  private fail(kind: VoiceErrorKind, message = VOICE_MESSAGES[kind], retryable = false) {
    this.set({ state: "error", level: 0, error: { kind, message, retryable } });
  }

  /** Starts a new recording. Ignored while a recording or request is in progress. */
  async start(): Promise<void> {
    const s = this.snap.state;
    if (s !== "idle" && s !== "success" && s !== "error") return;
    this.turn = null; // a new recording replaces any kept one
    const gen = ++this.generation;
    if (!this.deps.getUserMedia || !this.deps.MediaRecorder || !this.deps.createAudioContext) return this.fail("unsupported");
    const mimeType = MIME_CANDIDATES.find((m) => this.deps.MediaRecorder!.isTypeSupported?.(m)) ?? "";
    if (this.deps.MediaRecorder.isTypeSupported && !mimeType) return this.fail("unsupported");

    this.set({ state: "requesting_permission", error: null, elapsedMs: 0, level: 0, speechDetected: false });
    let stream: MediaStream;
    const audio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
    this.inputFellBack = false;
    try {
      try {
        stream = await this.deps.getUserMedia({ audio: this.inputDevice ? { ...audio, deviceId: { exact: this.inputDevice } } : audio });
      } catch (e) {
        const name = (e as { name?: string })?.name;
        // The chosen microphone was unplugged: use the default rather than failing.
        if (!this.inputDevice || (name !== "OverconstrainedError" && name !== "NotFoundError")) throw e;
        this.inputFellBack = true;
        stream = await this.deps.getUserMedia({ audio });
      }
    } catch (e) {
      if (gen !== this.generation) return;
      const name = (e as { name?: string })?.name;
      return this.fail(name === "NotAllowedError" || name === "SecurityError" ? "permission_denied" : name === "NotFoundError" ? "no_microphone" : "mic_error");
    }
    if (gen !== this.generation || this.disposed) {
      stream.getTracks().forEach((t) => t.stop()); // cancelled while the permission prompt was open
      return;
    }
    this.stream = stream;

    try {
      this.ctx = this.deps.createAudioContext();
      // Market-noise filter (on device): record and detect speech on the cleaned sound when the browser can.
      let recordStream = stream;
      let tap: { connect(node: unknown): void; disconnect(): void } | null = null;
      if (this.deps.cleanStream) {
        try {
          const chain = await this.deps.cleanStream(this.ctx, stream);
          if (gen !== this.generation || this.disposed) {
            chain.dispose();
            return;
          }
          this.chain = chain;
          recordStream = chain.stream;
          tap = chain.node as unknown as { connect(node: unknown): void; disconnect(): void };
        } catch {
          this.chain = null;
        }
      }
      this.recorder = new this.deps.MediaRecorder(recordStream, mimeType ? { mimeType, audioBitsPerSecond: 32_000 } : { audioBitsPerSecond: 32_000 });
      const source = tap ?? this.ctx.createMediaStreamSource(stream);
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      this.source = source;
      const buf = new Float32Array(analyser.fftSize);
      const freq = analyser.getByteFrequencyData && analyser.frequencyBinCount ? new Uint8Array(analyser.frequencyBinCount) : null;
      const sampleRate = this.ctx.sampleRate ?? 48_000;
      this.chunks = [];
      this.vad = new Vad(this.vadConfig);
      this.recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
      };
      this.recorder.onerror = () => {
        if (gen === this.generation) {
          this.release();
          this.fail("recorder_error");
        }
      };
      this.recorder.start(1000);
      // A headset unplugged, or microphone access revoked mid-recording, ends the track. Without this the UI would keep
      // saying "Listening" while nothing is captured. Nothing is sent; everything is released.
      (stream.getAudioTracks?.() ?? stream.getTracks()).forEach((track) => {
        track.addEventListener?.("ended", () => {
          if (gen !== this.generation || this.snap.state !== "recording") return;
          this.generation++; // invalidate any in-flight finish for this recording
          try { if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop(); } catch { /* ignore */ }
          this.chunks = [];
          this.release();
          this.fail("mic_disconnected", VOICE_MESSAGES.mic_disconnected, true);
        });
      });
      this.startedAt = this.deps.now();
      this.set({ state: "recording" });
      this.timer = this.deps.setInterval(() => {
        if (gen !== this.generation || this.snap.state !== "recording") return;
        analyser.getFloatTimeDomainData(buf);
        const level = rms(buf);
        const t = this.deps.now() - this.startedAt;
        const signal = this.vad.feed(level, t);
        if (freq && analyser.getByteFrequencyData) {
          analyser.getByteFrequencyData(freq);
          this.bands = bandsFromFrequencyData(freq, sampleRate, 12);
        }
        this.set({ elapsedMs: t, level: Math.min(1, level * 6), speechDetected: this.vad.speechDetected });
        if (signal === "end_of_speech") void this.finish();
        else if (signal === "max_duration") void this.finish();
        else if (signal === "no_speech_timeout") void this.finish();
      }, TICK_MS);
    } catch {
      this.release();
      this.fail("mic_error");
    }
  }

  /** Ends the recording (manual Finish, or end-of-speech/max detected locally) and submits it once. */
  async finish(): Promise<void> {
    if (this.snap.state !== "recording") return; // double-taps and repeated auto-signals are ignored here
    const gen = this.generation;
    const recorder = this.recorder!;
    const heardSpeech = this.vad.speechDetected;
    const durationMs = Math.round(this.deps.now() - this.startedAt);
    this.set({ state: "finalizing", level: 0 });
    if (this.timer !== null) this.deps.clearInterval(this.timer);
    this.timer = null;

    // Wait for the recorder's final data: 'stop' fires after the last 'dataavailable'.
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    try {
      if (recorder.state !== "inactive") recorder.stop();
      else recorder.onstop?.(new Event("stop"));
    } catch {
      /* already stopped */
    }
    await stopped;
    const mimeType = (recorder.mimeType || this.chunks[0]?.type || "audio/webm").split(";")[0];
    const blob = new Blob(this.chunks, { type: mimeType });
    this.release();
    if (gen !== this.generation) return; // cancelled while finalizing

    if (!heardSpeech || blob.size < MIN_BYTES) {
      this.chunks = [];
      return this.fail("no_speech");
    }
    this.turn = { id: this.deps.randomUUID(), blob, mimeType, durationMs, pauses: [...this.vad.pauses] };
    this.chunks = [];
    await this.send(gen);
  }

  /** Explicit retry of the kept recording, with the same turn id (the server replays if it already finished). */
  async retry(): Promise<void> {
    if (this.snap.state !== "error" || !this.turn) return;
    await this.send(this.generation);
  }

  private async send(gen: number): Promise<void> {
    const turn = this.turn;
    if (!turn || this.snap.state === "processing") return;
    this.set({ state: "processing", error: null });
    let res: SubmitResult;
    try {
      res = await this.submit(turn);
    } catch {
      res = { ok: false, message: "Couldn't reach Muyiwa. Check your connection.", retryable: true };
    }
    if (gen !== this.generation) return;
    if (res.ok) {
      this.turn = null;
      this.set({ state: "success", error: null });
    } else {
      if (!res.retryable) this.turn = null;
      this.fail("submit_failed", res.message, res.retryable);
    }
  }

  /** Discards the current recording (or the kept one after an error). Nothing is sent. */
  cancel(): void {
    const s = this.snap.state;
    if (s === "processing") return; // a request already in flight cannot be un-sent
    this.generation++;
    if (this.recorder && this.recorder.state !== "inactive") {
      this.recorder.onstop = null;
      try {
        this.recorder.stop();
      } catch {
        /* ignore */
      }
    }
    this.release();
    this.chunks = [];
    this.turn = null;
    this.set({ state: "idle", level: 0, elapsedMs: 0, speechDetected: false, error: null });
  }

  /** Back to idle after a success message has been seen. */
  reset(): void {
    if (this.snap.state === "success" || (this.snap.state === "error" && !this.turn)) {
      this.set({ state: "idle", error: null, elapsedMs: 0 });
    }
  }

  dispose(): void {
    this.cancel();
    this.disposed = true;
  }

  private release(): void {
    if (this.timer !== null) this.deps.clearInterval(this.timer);
    this.timer = null;
    try {
      this.source?.disconnect();
    } catch {
      /* ignore */
    }
    this.source = null;
    try {
      this.chain?.dispose();
    } catch {
      /* ignore */
    }
    this.chain = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.bands = null;
    if (this.ctx) void this.ctx.close().catch(() => {});
    this.ctx = null;
    this.recorder = null;
  }
}
