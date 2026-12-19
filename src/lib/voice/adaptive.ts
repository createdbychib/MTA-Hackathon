// Adaptive endpointing: how long to wait after the trader stops speaking before
// the recording is sent. Learns from ONE observable signal: the trader's own
// natural pauses between words inside utterances (measured on the device by the
// VAD; no audio leaves the phone for this). Controlled statistics, not a model:
//   - each utterance with ≥ 1 pause contributes its longest pause;
//   - an exponentially weighted average (α = 0.25) tracks the typical long pause;
//   - nothing changes until MIN_SAMPLES utterances were measured;
//   - the wait = typical long pause × 1.5 + 350 ms, clamped to [1.2 s, 3.5 s],
//     plus the trader's manual offset (−600…+1200 ms);
//   - one utterance can move the wait by at most ±250 ms.
// A trader who pauses mid-sentence gets a longer wait; a quick, crisp speaker a shorter one.

export const ADAPTIVE_BOUNDS = { minMs: 1200, maxMs: 3500, defaultMs: 1900, minOffset: -600, maxOffset: 1200, maxStepMs: 250 } as const;
export const MIN_SAMPLES = 5;
const ALPHA = 0.25;

export type VadProfile = {
  v: 1;
  /** Utterances that contributed a pause measurement. */
  samples: number;
  /** EWMA of the longest within-utterance pause (ms), or null before the first sample. */
  pauseEwmaMs: number | null;
  /** The adapted wait before the manual offset (ms). */
  learnedMs: number;
  /** The trader's own adjustment (ms). */
  offsetMs: number;
  /** How many times the learned wait actually changed (to show whether learning happened). */
  adjustments: number;
};

export const DEFAULT_PROFILE: VadProfile = { v: 1, samples: 0, pauseEwmaMs: null, learnedMs: ADAPTIVE_BOUNDS.defaultMs, offsetMs: 0, adjustments: 0 };

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Untrusted JSON (local storage / database) → a valid profile. */
export function parseProfile(raw: unknown): VadProfile {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_PROFILE };
  const o = raw as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : d);
  return {
    v: 1,
    samples: Math.round(num(o.samples, 0, 1e6, 0)),
    pauseEwmaMs: typeof o.pauseEwmaMs === "number" && Number.isFinite(o.pauseEwmaMs) ? clamp(o.pauseEwmaMs, 0, 10_000) : null,
    learnedMs: Math.round(num(o.learnedMs, ADAPTIVE_BOUNDS.minMs, ADAPTIVE_BOUNDS.maxMs, ADAPTIVE_BOUNDS.defaultMs)),
    offsetMs: Math.round(num(o.offsetMs, ADAPTIVE_BOUNDS.minOffset, ADAPTIVE_BOUNDS.maxOffset, 0)),
    adjustments: Math.round(num(o.adjustments, 0, 1e6, 0)),
  };
}

/** The silence (ms) the VAD should use now. */
export function silenceMs(p: VadProfile): number {
  return clamp(p.learnedMs + p.offsetMs, ADAPTIVE_BOUNDS.minMs, ADAPTIVE_BOUNDS.maxMs);
}

/** Fold one finished utterance's pauses into the profile. Pure. */
export function observeUtterance(p: VadProfile, pauses: readonly number[]): VadProfile {
  const valid = pauses.filter((x) => Number.isFinite(x) && x >= 250 && x <= 10_000);
  if (!valid.length) return p;
  const longest = Math.max(...valid);
  const ewma = p.pauseEwmaMs === null ? longest : p.pauseEwmaMs + ALPHA * (longest - p.pauseEwmaMs);
  const samples = p.samples + 1;
  let learned = p.learnedMs;
  if (samples >= MIN_SAMPLES) {
    const target = clamp(Math.round(ewma * 1.5 + 350), ADAPTIVE_BOUNDS.minMs, ADAPTIVE_BOUNDS.maxMs);
    learned = clamp(target, p.learnedMs - ADAPTIVE_BOUNDS.maxStepMs, p.learnedMs + ADAPTIVE_BOUNDS.maxStepMs);
  }
  return { ...p, samples, pauseEwmaMs: Math.round(ewma), learnedMs: learned, adjustments: p.adjustments + (learned !== p.learnedMs ? 1 : 0) };
}

export function withOffset(p: VadProfile, offsetMs: number): VadProfile {
  return { ...p, offsetMs: Math.round(clamp(offsetMs, ADAPTIVE_BOUNDS.minOffset, ADAPTIVE_BOUNDS.maxOffset)) };
}
