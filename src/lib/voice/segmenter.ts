// Cuts a continuous microphone stream into short bursts of speech, on the device.
// Used while Muyiwa sleeps (each burst is checked for the wake phrase, then
// dropped) and during wake-phrase enrollment. Pure: fed sample chunks, returns
// finished segments; no timers, no browser APIs.
//
// Energy-based with an adaptive noise floor: a burst starts after ~60 ms clearly
// above the floor, keeps ~300 ms before that (so the first syllable isn't lost),
// and ends after ~450 ms of quiet or at `maxMs` (a wake phrase is short; anything
// longer is cut and the rest of that utterance is ignored until a pause).

export type SegmenterConfig = {
  sampleRate: number;
  frameMs: number;
  preRollMs: number;
  startFrames: number;
  endSilenceMs: number;
  minMs: number;
  maxMs: number;
  /** Speech must be this many times louder (RMS) than the noise floor… */
  floorRatio: number;
  /** …and at least this loud (RMS, full scale = 1). */
  minRms: number;
};

export const WAKE_SEGMENTER: Omit<SegmenterConfig, "sampleRate"> = {
  frameMs: 20,
  preRollMs: 300,
  startFrames: 3,
  endSilenceMs: 450,
  minMs: 300,
  maxMs: 2500,
  floorRatio: 3,
  minRms: 0.004,
};

export class SpeechSegmenter {
  private readonly c: SegmenterConfig;
  private readonly frameLen: number;
  private pending = new Float32Array(0);
  private preRoll: Float32Array[] = [];
  private current: Float32Array[] | null = null;
  private loudRun = 0;
  private quietRun = 0;
  private skipping = false; // after a cut at maxMs, until the speaker pauses
  /** Slow-moving estimate of the background level (RMS). */
  floor = 0.002;

  constructor(cfg: Partial<SegmenterConfig> & { sampleRate: number }) {
    this.c = { ...WAKE_SEGMENTER, ...cfg };
    this.frameLen = Math.round((this.c.sampleRate * this.c.frameMs) / 1000);
  }

  /** Whether a burst of speech is being captured right now. */
  get inSpeech(): boolean {
    return this.current !== null;
  }

  /** Feed audio; returns any segments that finished inside this chunk. */
  push(chunk: Float32Array): Float32Array[] {
    const buf = new Float32Array(this.pending.length + chunk.length);
    buf.set(this.pending);
    buf.set(chunk, this.pending.length);
    const out: Float32Array[] = [];
    let i = 0;
    for (; i + this.frameLen <= buf.length; i += this.frameLen) {
      const seg = this.frame(buf.slice(i, i + this.frameLen));
      if (seg) out.push(seg);
    }
    this.pending = buf.slice(i);
    return out;
  }

  /** Drops everything (e.g. while the chime or a reply plays, so Muyiwa can't hear itself). */
  reset(): void {
    this.pending = new Float32Array(0);
    this.preRoll = [];
    this.current = null;
    this.loudRun = 0;
    this.quietRun = 0;
    this.skipping = false;
  }

  private frame(f: Float32Array): Float32Array | null {
    let e = 0;
    for (const v of f) e += v * v;
    const rms = Math.sqrt(e / f.length);
    const loud = rms > Math.max(this.floor * this.c.floorRatio, this.c.minRms);
    // Floor follows quiet frames quickly downwards, slowly upwards (never learns speech as noise).
    if (!loud) this.floor = rms < this.floor ? this.floor * 0.9 + rms * 0.1 : this.floor * 0.995 + rms * 0.005;
    const fps = 1000 / this.c.frameMs;

    if (this.skipping) {
      // Loud for longer than any wake phrase: probably a new steady noise (a
      // generator, music). Learn it quickly so detection doesn't stay stuck.
      if (loud) this.floor = this.floor * 0.97 + rms * 0.03;
      this.quietRun = loud ? 0 : this.quietRun + 1;
      if (this.quietRun * this.c.frameMs >= this.c.endSilenceMs) {
        this.skipping = false;
        this.quietRun = 0;
      }
      return null;
    }

    if (!this.current) {
      this.preRoll.push(f);
      const keep = Math.ceil((this.c.preRollMs * fps) / 1000) + this.c.startFrames;
      if (this.preRoll.length > keep) this.preRoll.shift();
      this.loudRun = loud ? this.loudRun + 1 : 0;
      if (this.loudRun >= this.c.startFrames) {
        this.current = [...this.preRoll];
        this.preRoll = [];
        this.quietRun = 0;
      }
      return null;
    }

    this.current.push(f);
    this.quietRun = loud ? 0 : this.quietRun + 1;
    const ms = this.current.length * this.c.frameMs;
    const ended = this.quietRun * this.c.frameMs >= this.c.endSilenceMs;
    if (!ended && ms < this.c.maxMs) return null;
    const frames = this.current;
    this.current = null;
    this.loudRun = 0;
    if (!ended) this.skipping = true; // cut mid-speech: ignore the rest of this utterance
    this.quietRun = 0;
    const speechMs = ms - (ended ? this.c.endSilenceMs : 0) - this.c.preRollMs;
    if (speechMs < this.c.minMs) return null; // a click or a cough
    const out = new Float32Array(frames.length * this.frameLen);
    frames.forEach((fr, k) => out.set(fr, k * this.frameLen));
    return out;
  }
}
