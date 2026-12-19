// "Hey Muyiwa, how much did I sell today?" in one breath.
//
// While Muyiwa sleeps, a SECOND SpeechSegmenter runs next to the wake-phrase one. It follows the whole utterance
// (not only the first 2.5 s the wake check looks at) and keeps it in memory ONLY while that utterance is in progress:
//   - bounded: at most MAX_UTTERANCE_MS (plus a 300 ms lead-in) of audio, nothing older;
//   - temporary: dropped at the end of the utterance unless the wake phrase was recognised in it;
//   - local: nothing is stored or sent unless the wake phrase matched, and then only that one utterance is sent,
//     as the trader's next voice request.
// If the utterance is just the wake phrase, nothing is sent and Muyiwa wakes normally.
// Pure functions and one small class; no browser APIs, so they are unit-tested.

import { SpeechSegmenter } from "./segmenter.ts";
import { WAKE_RATE, type WakeModel } from "./wake.ts";
import { EMBED_STEP } from "./wake-embed.ts";

export const MAX_UTTERANCE_MS = 20_000;
/** Silence that ends a spoken request (longer than the wake check's 450 ms: people pause between phrase and request). */
export const UTTERANCE_END_SILENCE_MS = 800;
/** More speech than the wake phrase needs by at least this much means a request came with it. */
export const REQUEST_MARGIN_MS = 900;
/** The wake decision can finish a little after the utterance does; an utterance this recent still belongs to it. */
export const UTTERANCE_GRACE_MS = 2_500;

export function utteranceSegmenter(sampleRate: number): SpeechSegmenter {
  return new SpeechSegmenter({ sampleRate, maxMs: MAX_UTTERANCE_MS, endSilenceMs: UTTERANCE_END_SILENCE_MS, minMs: 300 });
}

/** Approximate length of the enrolled phrase: embedding steps (80 ms) × the median template length. */
export function expectedWakeMs(model: Pick<WakeModel, "templates">): number {
  const lens = model.templates.map((t) => t.length).sort((a, b) => a - b);
  if (!lens.length) return 0;
  return lens[Math.floor(lens.length / 2)] * EMBED_STEP * 10;
}

/** Whether an utterance holds more than the wake phrase. (Segments include ~300 ms lead-in and trailing silence.) */
export function requestFollows(utteranceMs: number, wakeMs: number): boolean {
  return utteranceMs > wakeMs + REQUEST_MARGIN_MS;
}

export const msOf = (samples: Float32Array, rate: number) => (samples.length / rate) * 1000;

/** 16-bit mono PCM WAV (the server accepts audio/wav; 20 s at 16 kHz is about 640 KB). */
export function encodeWav(samples: Float32Array, rate = WAKE_RATE): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const tag = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  tag(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  return out;
}

/**
 * Connects "the wake phrase matched" to "the utterance it was part of". Feed it finished utterances and wake events,
 * in any order: it resolves the request for a wake with the utterance that contains it, or null if there is none.
 */
export class WakeCapture {
  private last: { audio: Float32Array; at: number } | null = null;
  private waiting: { resolve: (a: Float32Array | null) => void; timer: ReturnType<typeof setTimeout> } | null = null;

  private readonly wakeMs: number;
  private readonly rate: number;
  private readonly now: () => number;
  private readonly setTimer: (f: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (t: ReturnType<typeof setTimeout>) => void;

  constructor(
    wakeMs: number,
    rate: number,
    now: () => number = () => Date.now(),
    setTimer: (f: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout,
    clearTimer: (t: ReturnType<typeof setTimeout>) => void = clearTimeout,
  ) {
    this.wakeMs = wakeMs;
    this.rate = rate;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
  }

  /** A finished utterance (already at the wake sample rate). */
  utterance(audio: Float32Array): void {
    if (this.waiting) return this.deliver(audio);
    this.last = { audio, at: this.now() }; // kept only briefly: replaced by the next one, expired by `wake`
  }

  /** The wake phrase matched. `speaking` = an utterance is still in progress. */
  wake(speaking: boolean): Promise<Float32Array | null> {
    if (this.last && this.now() - this.last.at <= UTTERANCE_GRACE_MS) {
      const a = this.last.audio;
      this.last = null;
      return Promise.resolve(requestFollows(msOf(a, this.rate), this.wakeMs) ? a : null);
    }
    this.last = null;
    if (!speaking) return Promise.resolve(null);
    return new Promise((resolve) => {
      // The utterance cannot run longer than MAX_UTTERANCE_MS; the timer only guards against a lost end.
      const timer = this.setTimer(() => this.deliver(null), MAX_UTTERANCE_MS + 2_000);
      this.waiting = { resolve, timer };
    });
  }

  /** Drops anything held (listener stopped). */
  clear(): void {
    this.last = null;
    this.deliver(null);
  }

  private deliver(audio: Float32Array | null): void {
    const w = this.waiting;
    if (!w) return;
    this.waiting = null;
    this.clearTimer(w.timer);
    w.resolve(audio && requestFollows(msOf(audio, this.rate), this.wakeMs) ? audio : null);
  }
}
