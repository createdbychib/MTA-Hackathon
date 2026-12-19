// Local, personal wake-phrase detection ("query by example" keyword spotting).
//
// The trader says their wake phrase ("Hey Muyiwa", or the name they gave the
// assistant) 3–5 times. Each recording is turned into a short sequence of speech
// embeddings (see wake-embed.ts) and the audio is discarded. While Muyiwa
// sleeps, local voice-activity detection cuts out each burst of speech, which is
// embedded the same way and compared with the enrolled sequences by dynamic time
// warping (DTW). The acceptance threshold comes from how consistently the trader
// said the phrase during enrollment.
//
// Why not a pretrained wake word: those need a model trained in advance for each
// word, so a trader-chosen name couldn't work offline. Why not browser speech
// recognition: it streams audio to a server. Everything here runs on the device;
// nothing is sent anywhere and nothing is stored except the numbers in WakeModel.
//
// Honest limits: tuned to the enrolled voice; very loud noise or several people
// talking at once can still cause misses; this is not a trained detector with a
// published false-alarm rate. See scripts/wake-eval.ts for what was measured.

import { EMBED_DIM, EMBED_STEP, EMBED_WINDOW, embed, type OnnxRun } from "./wake-embed.ts";

export const WAKE_RATE = 16_000;

/** Linear resampling to 16 kHz (adequate for the mel features used). */
export function resample(x: Float32Array, from: number, to = WAKE_RATE): Float32Array {
  if (from === to) return x;
  const n = Math.floor((x.length * to) / from);
  const out = new Float32Array(n);
  const r = from / to;
  for (let i = 0; i < n; i++) {
    const p = i * r;
    const j = Math.floor(p);
    const f = p - j;
    out[i] = (x[j] ?? 0) * (1 - f) + (x[j + 1] ?? x[j] ?? 0) * f;
  }
  return out;
}

/** Start/end (samples) of the loud part of a clip, from 10 ms frame energies. */
export function speechSpan(x: Float32Array): { start: number; end: number } | null {
  const hop = 160;
  const e: number[] = [];
  for (let s = 0; s + hop <= x.length; s += hop) {
    let v = 0;
    for (let i = 0; i < hop; i++) v += x[s + i] * x[s + i];
    e.push(v / hop);
  }
  if (!e.length) return null;
  const sorted = [...e].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const peak = sorted[sorted.length - 1];
  if (peak < 1e-7) return null; // below about −70 dBFS: nothing said
  const gate = Math.max(floor * 4, peak * 0.003);
  const a = e.findIndex((v) => v > gate);
  if (a < 0) return null;
  let b = e.length - 1;
  while (b > a && e[b] <= gate) b--;
  return { start: a * hop, end: (b + 1) * hop };
}

/** Pads the front so the first embedding window starts before the speech. */
function leadIn(x: Float32Array, startSample: number): Float32Array {
  const need = Math.round(EMBED_WINDOW * 160 * 0.9) - startSample;
  if (need <= 0) return x;
  const out = new Float32Array(x.length + need);
  let seed = 1;
  for (let i = 0; i < need; i++) out[i] = ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2e-4; // −80 dB hiss, not digital zero
  out.set(x, need);
  return out;
}

function cosine(a: Float32Array, b: Float32Array): number {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let k = 0; k < a.length; k++) {
    ab += a[k] * b[k];
    aa += a[k] * a[k];
    bb += b[k] * b[k];
  }
  return 1 - ab / Math.sqrt(aa * bb + 1e-12);
}

/**
 * Subsequence DTW: the best-matching stretch of `x` for the whole template `t`,
 * starting within the first `maxStart` steps of x (so the phrase has to open the
 * utterance, give or take — "…and Muyiwa said" late in a sentence doesn't count).
 * Cost per step is cosine distance, normalised by path length. Lower = closer.
 */
export function subsequenceDtw(t: Float32Array[], x: Float32Array[], maxStart = 20): number {
  const n = t.length;
  const m = x.length;
  if (!n || !m) return Infinity;
  const INF = Number.POSITIVE_INFINITY;
  let prev = new Float64Array(m).fill(INF);
  let prevLen = new Float64Array(m);
  let cur = new Float64Array(m);
  let curLen = new Float64Array(m);
  for (let i = 0; i < n; i++) {
    cur.fill(INF);
    for (let j = 0; j < m; j++) {
      let best = INF;
      let len = 0;
      const take = (cost: number, l: number) => {
        if (cost < best) {
          best = cost;
          len = l;
        }
      };
      if (i === 0 && j <= maxStart) take(0, 0); // free start near the beginning
      if (i > 0) {
        take(prev[j], prevLen[j]); // template advances, x waits
        if (j > 0) take(prev[j - 1], prevLen[j - 1]); // both advance
      }
      if (j > 0) take(cur[j - 1], curLen[j - 1]); // x advances, template waits
      if (best < INF) {
        cur[j] = best + cosine(t[i], x[j]);
        curLen[j] = len + 1;
      }
    }
    [prev, cur] = [cur, prev];
    [prevLen, curLen] = [curLen, prevLen];
  }
  let score = INF;
  for (let j = 0; j < m; j++) if (prev[j] < INF) score = Math.min(score, prev[j] / prevLen[j]); // free end
  return score;
}

export type WakeModel = {
  v: 2;
  /** The phrase the trader enrolled, for display ("Hey Muyiwa"). */
  phrase: string;
  /** Speech-embedding sequences (numbers only, no audio). */
  templates: number[][][];
  /** Accept when the match scores below this. */
  threshold: number;
  /** How consistent the enrollment was (mean template-to-template score). */
  spread: number;
};

export const MIN_SAMPLES = 3;
export const MAX_SAMPLES = 5;

/**
 * threshold = clamp(spread × factor, floor, ceil). Tuned on synthetic speech
 * (scripts/wake-eval.ts); the floor stops an unusually consistent enrollment from
 * making the detector too strict, the ceiling stops a sloppy one making it lax.
 */
export const WAKE_THRESHOLD = { factor: 2.5, floor: 0.1, ceil: 0.2 };

/** The embedding sequence covering the spoken phrase in an enrollment clip. */
export async function templateOf(run: OnnxRun, clip16k: Float32Array): Promise<Float32Array[] | null> {
  const span = speechSpan(clip16k);
  if (!span) return null;
  if (span.end - span.start < 0.3 * WAKE_RATE) return null; // too short to be a phrase
  if (span.end - span.start > 3 * WAKE_RATE) return null; // a sentence, not a wake phrase
  const padded = leadIn(clip16k, span.start);
  const shift = padded.length - clip16k.length;
  const all = await embed(run, padded);
  // embedding b covers mel frames [8b, 8b+76) → ends at (76+8b)·160 samples
  const endOf = (b: number) => (EMBED_WINDOW + EMBED_STEP * b) * 160;
  const from = span.start + shift + 0.25 * WAKE_RATE; // windows that already hear part of the phrase
  const to = span.end + shift + 0.2 * WAKE_RATE;
  const t = all.filter((_, b) => endOf(b) >= from && endOf(b) <= to);
  return t.length >= 2 ? t : null;
}

export type EnrollResult = { ok: true; model: WakeModel } | { ok: false; error: "too_few" | "no_speech" | "inconsistent"; sample?: number };

/** Builds a model from 3–5 recordings of the phrase (16 kHz). */
export async function enroll(run: OnnxRun, phrase: string, samples16k: Float32Array[]): Promise<EnrollResult> {
  if (samples16k.length < MIN_SAMPLES) return { ok: false, error: "too_few" };
  const templates: Float32Array[][] = [];
  for (const [i, s] of samples16k.slice(0, MAX_SAMPLES).entries()) {
    const t = await templateOf(run, s);
    if (!t) return { ok: false, error: "no_speech", sample: i };
    templates.push(t);
  }
  const d = templates.map((a, i) => templates.map((b, j) => (i === j ? 0 : subsequenceDtw(a, b))));
  // A recording whose closest sibling is still far away (a cough, another word)
  // is an outlier: say which one, so only that one is recorded again.
  const nearest = d.map((row, i) => Math.min(...row.filter((_, j) => j !== i)));
  const worst = nearest.indexOf(Math.max(...nearest));
  if (!(nearest[worst] <= WAKE_THRESHOLD.ceil)) return { ok: false, error: "inconsistent", sample: worst };
  const pairs = d.flatMap((row, i) => row.filter((_, j) => j !== i));
  const spread = pairs.reduce((s, v) => s + v, 0) / pairs.length;
  if (!(spread <= WAKE_THRESHOLD.ceil)) return { ok: false, error: "inconsistent", sample: worst };
  const threshold = Math.min(WAKE_THRESHOLD.ceil, Math.max(WAKE_THRESHOLD.floor, spread * WAKE_THRESHOLD.factor));
  return {
    ok: true,
    model: { v: 2, phrase: phrase.trim().slice(0, 40), templates: templates.map((t) => t.map((f) => Array.from(f, (n) => Math.round(n * 1e4) / 1e4))), threshold, spread },
  };
}

/** Embeds a speech segment once, so it can be checked against the model cheaply. */
export async function segmentEmbedding(run: OnnxRun, segment16k: Float32Array): Promise<Float32Array[]> {
  const span = speechSpan(segment16k);
  if (!span) return [];
  return embed(run, leadIn(segment16k, span.start));
}

/** Best match of an embedded segment against the model (lower = closer). */
export function scoreEmbedded(model: WakeModel, x: Float32Array[]): number {
  if (x.length < 2) return Infinity;
  const scores = model.templates.map((t) => subsequenceDtw(t.map((f) => Float32Array.from(f)), x)).sort((a, b) => a - b);
  // mean of the two best templates: steadier than the single best
  return scores.length > 1 ? (scores[0] + scores[1]) / 2 : scores[0];
}

export async function score(run: OnnxRun, model: WakeModel, segment16k: Float32Array): Promise<number> {
  return scoreEmbedded(model, await segmentEmbedding(run, segment16k));
}

/** Untrusted JSON (local storage) → a model, or null. */
export function parseWakeModel(raw: unknown): WakeModel | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Partial<WakeModel>;
  if (o.v !== 2 || typeof o.phrase !== "string" || o.phrase.length > 40 || !Array.isArray(o.templates)) return null;
  if (typeof o.threshold !== "number" || !Number.isFinite(o.threshold) || o.threshold <= 0 || o.threshold > 1) return null;
  if (o.templates.length < MIN_SAMPLES || o.templates.length > MAX_SAMPLES) return null;
  const ok = o.templates.every((t) => Array.isArray(t) && t.length >= 2 && t.length <= 60 && t.every((f) => Array.isArray(f) && f.length === EMBED_DIM && f.every((n) => typeof n === "number" && Number.isFinite(n))));
  return ok ? { v: 2, phrase: o.phrase, templates: o.templates, threshold: o.threshold, spread: typeof o.spread === "number" && Number.isFinite(o.spread) ? o.spread : o.threshold } : null;
}
