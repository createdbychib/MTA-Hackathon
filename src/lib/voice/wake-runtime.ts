// Browser side of the wake phrase: loads the ONNX runtime (same-origin, on
// demand), opens the microphone through an AudioWorklet, cuts speech bursts
// with SpeechSegmenter and scores them against the trader's wake model.
// Audio never leaves this device and is not kept: each burst is scored and
// dropped. Only the WakeModel (numbers, no audio) is stored, in this browser.

import { configureCues, playCue } from "../audio/cues.ts";
import type { OnnxRun } from "./wake-embed.ts";
import { SpeechSegmenter } from "./segmenter.ts";
import { expectedWakeMs, utteranceSegmenter, WakeCapture } from "./preroll.ts";
import { parseWakeModel, resample, scoreEmbedded, segmentEmbedding, WAKE_RATE, type WakeModel } from "./wake.ts";

// ── Runtime (onnxruntime-web, single-threaded wasm, served from /wake/ort) ──
type OrtModule = {
  env: { wasm: { wasmPaths?: string; numThreads?: number } };
  InferenceSession: { create(url: string, opts?: Record<string, unknown>): Promise<OrtSession> };
  Tensor: new (type: "float32", data: Float32Array, dims: number[]) => unknown;
};
type OrtSession = {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array; dims: readonly number[] }>>;
};

let runtime: Promise<OnnxRun> | null = null;

/** Loads the wake engine once (≈15 MB, cached by the browser after the first time). */
export function loadWakeEngine(): Promise<OnnxRun> {
  runtime ??= (async () => {
    // Timing for real-device measurement (DevTools → Performance → Timings, or performance.getEntriesByName).
    performance.mark("mta-wake-engine-start");
    // Built at runtime so no bundler (webpack, or esbuild in the OpenNext build)
    // tries to resolve it: it is a static file in /public, loaded only in the browser.
    const url = new URL("/wake/ort/ort.wasm.min.mjs", window.location.origin).href;
    const ort = (await import(/* webpackIgnore: true */ url)) as OrtModule;
    ort.env.wasm.wasmPaths = "/wake/ort/";
    ort.env.wasm.numThreads = 1; // no cross-origin isolation needed
    const opts = { executionProviders: ["wasm"] };
    const [mel, embed] = await Promise.all([
      ort.InferenceSession.create("/wake/melspectrogram.onnx", opts),
      ort.InferenceSession.create("/wake/embedding_model.onnx", opts),
    ]);
    const sessions = { mel, embed };
    let queue: Promise<unknown> = Promise.resolve();
    // One inference at a time (cheap, and keeps the main thread predictable).
    const run: OnnxRun = (model, data, dims) => {
      const p = queue.then(async () => {
        const s = sessions[model];
        const out = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", data, dims) });
        const o = out[s.outputNames[0]];
        return { data: o.data, dims: [...o.dims] };
      });
      queue = p.catch(() => {});
      return p;
    };
    performance.measure("mta-wake-engine-load", "mta-wake-engine-start");
    return run;
  })();
  runtime.catch(() => {
    runtime = null; // allow a retry after a failed load (offline, etc.)
  });
  return runtime;
}

// ── Microphone capture ──────────────────────────────────────────────────
export type MicCapture = { sampleRate: number; stop(): void; deviceFellBack: boolean };

/** Opens the microphone and streams ~100 ms Float32 chunks to `onChunk`. */
export class MicEndedError extends Error {
  constructor() {
    super("The microphone disconnected.");
    this.name = "MicEnded";
  }
}

/** `onEnded` fires if the device goes away while open (headset unplugged, access revoked). It does not fire for stop(). */
export async function openMic(deviceId: string | null, onChunk: (x: Float32Array) => void, onEnded?: () => void): Promise<MicCapture> {
  const base: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
  let stream: MediaStream;
  let deviceFellBack = false;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...base, deviceId: { exact: deviceId } } : base });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (!deviceId || (name !== "OverconstrainedError" && name !== "NotFoundError")) throw e;
    deviceFellBack = true;
    stream = await navigator.mediaDevices.getUserMedia({ audio: base });
  }
  const ctx = new AudioContext();
  try {
    await ctx.audioWorklet.addModule("/wake/capture-worklet.js");
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "mta-capture", { numberOfInputs: 1, numberOfOutputs: 0 });
    node.port.onmessage = (ev: MessageEvent<Float32Array>) => onChunk(ev.data);
    src.connect(node);
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
    throw e;
  }
  stream.getAudioTracks().forEach((track) => track.addEventListener("ended", () => onEnded?.()));
  return {
    sampleRate: ctx.sampleRate,
    deviceFellBack,
    stop() {
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => {});
    },
  };
}

// ── Sensitivity ─────────────────────────────────────────────────────────
export type WakeSensitivity = "strict" | "balanced" | "relaxed";
export const SENSITIVITY_FACTOR: Record<WakeSensitivity, number> = { strict: 0.85, balanced: 1, relaxed: 1.2 };

// ── Listening for the wake phrase while sleeping ────────────────────────
export type WakeListener = { stop(): void; /** Ignore what the mic hears for `ms` (the chime). */ mute(ms: number): void };

/** What came with the wake phrase: `request` resolves to the whole utterance (16 kHz) if a request followed it, else null. */
export type WakeCaptureResult = { request: Promise<Float32Array | null>; speaking: boolean };

export async function listenForWake(opts: {
  model: WakeModel;
  sensitivity: WakeSensitivity;
  deviceId: string | null;
  onWake: (score: number, capture: WakeCaptureResult) => void;
  onError?: (e: unknown) => void;
}): Promise<WakeListener> {
  const run = await loadWakeEngine();
  const threshold = opts.model.threshold * SENSITIVITY_FACTOR[opts.sensitivity];
  let seg: SpeechSegmenter | null = null;
  let mutedUntil = 0;
  let busy = false;
  let stopped = false;
  let utt: ReturnType<typeof utteranceSegmenter> | null = null;
  let capture: WakeCapture | null = null;
  let micRef: MicCapture | null = null;
  let pendingRequests = 0; // wake events whose utterance is still being captured: the mic stays open until they finish
  const releaseIfDone = () => {
    if (stopped && pendingRequests === 0) micRef?.stop();
  };
  const mic = await openMic(opts.deviceId, (chunk) => {
    if (!seg || !utt || !capture) return;
    if (stopped && pendingRequests === 0) return;
    if (performance.now() < mutedUntil) {
      seg.reset();
      utt.reset();
      return;
    }
    // The whole utterance (bounded, kept only while it is in progress; see preroll.ts).
    for (const u of utt.push(chunk)) capture.utterance(resample(u, mic.sampleRate, WAKE_RATE));
    if (stopped) return; // finishing a request after wake: no more wake checks
    for (const s of seg.push(chunk)) {
      if (busy) continue; // still scoring the previous burst: drop this one
      busy = true;
      const x16 = resample(s, mic.sampleRate, WAKE_RATE);
      segmentEmbedding(run, x16)
        .then((emb) => {
          if (stopped) return;
          const score = scoreEmbedded(opts.model, emb);
          if (score < threshold && capture) {
            pendingRequests++;
            const request = capture.wake(utt?.inSpeech === true).finally(() => {
              pendingRequests--;
              releaseIfDone();
            });
            opts.onWake(score, { request, speaking: utt?.inSpeech === true });
          }
        })
        .catch((e) => opts.onError?.(e))
        .finally(() => {
          busy = false;
        });
    }
  }, () => {
    // Headset unplugged or access revoked while listening for the wake phrase: say so instead of going quietly deaf.
    if (stopped) return;
    stopped = true;
    pendingRequests = 0;
    capture?.clear();
    micRef?.stop();
    opts.onError?.(new MicEndedError());
  });
  micRef = mic;
  seg = new SpeechSegmenter({ sampleRate: mic.sampleRate });
  utt = utteranceSegmenter(mic.sampleRate);
  capture = new WakeCapture(expectedWakeMs(opts.model), WAKE_RATE);
  return {
    stop() {
      // The microphone is released at once, unless the wake phrase has just matched in the middle of a spoken
      // request: then only until that one utterance ends (at most 20 s), so it is not cut off.
      stopped = true;
      if (pendingRequests === 0) {
        capture?.clear();
        mic.stop();
      }
    },
    mute(ms) {
      mutedUntil = performance.now() + ms;
    },
  };
}

// ── Enrollment: capture one spoken sample ───────────────────────────────
export type SampleRecorder = { next(timeoutMs?: number): Promise<Float32Array | null>; stop(): void; level(): number };

/** Opens the mic once; each next() resolves with the next spoken burst (16 kHz) or null on timeout. */
export async function openSampleRecorder(deviceId: string | null): Promise<SampleRecorder> {
  let waiter: ((x: Float32Array | null) => void) | null = null;
  let seg: SpeechSegmenter | null = null;
  let lvl = 0;
  const mic = await openMic(deviceId, (chunk) => {
    let e = 0;
    for (const v of chunk) e += v * v;
    lvl = Math.min(1, Math.sqrt(e / chunk.length) * 8);
    if (!seg) return;
    for (const s of seg.push(chunk)) {
      if (waiter) {
        const w = waiter;
        waiter = null;
        w(resample(s, mic.sampleRate, WAKE_RATE));
      }
    }
  });
  seg = new SpeechSegmenter({ sampleRate: mic.sampleRate, maxMs: 3000 });
  return {
    next(timeoutMs = 8000) {
      seg?.reset();
      return new Promise((resolve) => {
        const t = setTimeout(() => {
          waiter = null;
          resolve(null);
        }, timeoutMs);
        waiter = (x) => {
          clearTimeout(t);
          resolve(x);
        };
      });
    },
    stop() {
      waiter?.(null);
      waiter = null;
      mic.stop();
    },
    level: () => lvl,
  };
}

// ── Local storage (this device only, per account) ───────────────────────
// Signed out / no Supabase (local preview): one device-level slot.
const key = (userId: string | null) => `mta.wake.v2.${userId ?? "device"}`;
export function loadWakeModel(userId: string | null): WakeModel | null {
  try {
    const raw = localStorage.getItem(key(userId));
    return raw ? parseWakeModel(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
export function saveWakeModel(userId: string | null, model: WakeModel): boolean {
  try {
    localStorage.setItem(key(userId), JSON.stringify(model));
    return true;
  } catch {
    return false;
  }
}
export function deleteWakeModel(userId: string | null): void {
  try {
    localStorage.removeItem(key(userId));
  } catch {
    /* storage unavailable: nothing stored */
  }
}

// ── Acknowledgement cue ─────────────────────────────────────────────────
// The soft "ready" cue lives in src/lib/audio/cues.ts (volume, mute and haptics are configured there).
export function playChime(sinkId: string | null): void {
  configureCues({ sinkId });
  playCue("ready");
}

// ── Devices ─────────────────────────────────────────────────────────────
export type AudioDevice = { id: string; label: string; kind: "audioinput" | "audiooutput" };
/** Lists microphones and speakers. Labels are only available after mic permission was granted. */
export async function listAudioDevices(): Promise<AudioDevice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all
    .filter((d) => (d.kind === "audioinput" || d.kind === "audiooutput") && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications")
    .map((d) => ({ id: d.deviceId, label: d.label, kind: d.kind as AudioDevice["kind"] }));
}
export const canChooseOutput = (): boolean => typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;
