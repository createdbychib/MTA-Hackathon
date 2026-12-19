// Local voice-activity detection: decides, on the device, when the trader has
// finished speaking. Pure (no browser APIs) so it can be tested with synthetic
// levels. Nothing here talks to the network.

export type VadConfig = {
  /** Silence after speech that ends the turn. */
  silenceMs: number;
  /** Voiced time (within `speechWindowMs`) needed before we believe someone is speaking. Filters clicks and bumps. */
  minSpeechMs: number;
  /** Speech is syllabic: voiced frames are counted over this window, so short gaps between syllables don't reset it. */
  speechWindowMs: number;
  /** Initial window used to measure the room's noise floor. */
  calibrationMs: number;
  /** Lowest RMS that can count as speech, whatever the noise floor. */
  minThreshold: number;
  /** Speech must be this many times louder than the noise floor. */
  ratio: number;
  /** Hard cap on recording length. */
  maxMs: number;
  /** Give up (without submitting) if no speech is heard for this long. */
  noSpeechTimeoutMs: number;
  /** Never auto-finish before this much recording time. */
  minRecordingMs: number;
};

export const DEFAULT_VAD: VadConfig = {
  silenceMs: 1900,
  minSpeechMs: 300,
  speechWindowMs: 1000,
  calibrationMs: 350,
  minThreshold: 0.012,
  ratio: 2.8,
  maxMs: 60_000,
  noSpeechTimeoutMs: 15_000,
  minRecordingMs: 1_000,
};

export type VadSignal = "continue" | "end_of_speech" | "max_duration" | "no_speech_timeout";

export class Vad {
  readonly config: VadConfig;
  speechDetected = false;
  /** Gaps between words after speech began that did NOT end the utterance (ms): the speaker's natural pauses. */
  readonly pauses: number[] = [];
  private floor = 0;
  private floorSamples = 0;
  private voiced: { t: number; dt: number }[] = []; // recent voiced frames
  private lastVoiceAt = 0;
  private lastT: number | null = null;

  constructor(config: Partial<VadConfig> = {}) {
    this.config = { ...DEFAULT_VAD, ...config };
  }

  get threshold(): number {
    return Math.max(this.config.minThreshold, this.floor * this.config.ratio);
  }

  /** Feed one RMS level (0..1) measured at `t` ms since recording started. */
  feed(rms: number, t: number): VadSignal {
    const dt = this.lastT === null ? 0 : Math.max(0, t - this.lastT);
    this.lastT = t;
    const c = this.config;

    if (t < c.calibrationMs) {
      this.floor = (this.floor * this.floorSamples + rms) / (this.floorSamples + 1);
      this.floorSamples++;
      return "continue";
    }

    // Once speech has started, softer trailing syllables still count (hysteresis).
    const voiced = rms >= (this.speechDetected ? this.threshold * 0.6 : this.threshold);
    if (voiced) {
      if (!this.speechDetected) {
        this.voiced.push({ t, dt });
        while (this.voiced.length && this.voiced[0].t <= t - c.speechWindowMs) this.voiced.shift();
        const total = this.voiced.reduce((a, v) => a + v.dt, 0);
        if (total >= c.minSpeechMs) this.speechDetected = true;
      }
      if (this.speechDetected) {
        const gap = t - this.lastVoiceAt;
        if (this.lastVoiceAt > 0 && gap >= 250 && this.pauses.length < 64) this.pauses.push(gap);
        this.lastVoiceAt = t;
      }
    } else if (!this.speechDetected) {
      // Let the floor follow slow changes in background noise while nobody speaks.
      this.floor = this.floor * 0.97 + rms * 0.03;
    }

    if (t >= c.maxMs) return "max_duration";
    if (!this.speechDetected) return t >= c.noSpeechTimeoutMs ? "no_speech_timeout" : "continue";
    if (t >= c.minRecordingMs && t - this.lastVoiceAt >= c.silenceMs) return "end_of_speech";
    return "continue";
  }
}

/** Root-mean-square of a block of samples in [-1, 1]. */
export function rms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}
