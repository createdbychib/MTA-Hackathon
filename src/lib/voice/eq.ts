// Muyiwa's signature waveform: turns REAL audio data into bar heights.
//  - Listening: frequency bands from the microphone analyser (the user's voice).
//  - Speaking:  the loudness envelope of the actual TTS audio, read at the
//               audio element's currentTime. Loudness ripples outward from the
//               centre (older samples further out), so the line "carries" the voice.
// Nothing here is random. No audio data → no bars (the caller draws a calm line).

export const ENVELOPE_FRAME_S = 0.04;

/** Bars for the speaking state from a loudness envelope (0..1 per 40 ms frame). */
export function barsFromEnvelope(env: Float32Array, t: number, n: number): number[] {
  const c = (n - 1) / 2;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = Math.abs(i - c);
    const frame = Math.floor((t - k * 0.035) / ENVELOPE_FRAME_S);
    const v = frame >= 0 && frame < env.length ? env[frame] : 0;
    const shape = 1 - 0.55 * (k / Math.max(1, c)) ** 2; // taller in the middle
    out.push(Math.max(0, Math.min(1, v * shape)));
  }
  return out;
}

/** Bars for the listening state from microphone bands (0..1, low → high frequency), mirrored around the centre. */
export function barsFromBands(bands: ArrayLike<number>, n: number): number[] {
  const half = Math.ceil(n / 2);
  const side: number[] = [];
  for (let j = 0; j < half; j++) {
    const b = bands[Math.min(bands.length - 1, Math.floor((j / half) * bands.length))] ?? 0;
    side.push(Math.max(0, Math.min(1, b)));
  }
  // low frequencies (where speech energy is) in the middle, higher ones outward
  const left = [...side].reverse();
  return n % 2 ? [...left, ...side.slice(1)] : [...left, ...side];
}

/** RMS loudness per 40 ms frame of decoded PCM, normalised to its 95th percentile (0..1). */
export function loudnessEnvelope(samples: Float32Array, sampleRate: number): Float32Array {
  const frame = Math.max(1, Math.round(sampleRate * ENVELOPE_FRAME_S));
  const n = Math.ceil(samples.length / frame);
  const env = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let sum = 0;
    const start = f * frame;
    const end = Math.min(samples.length, start + frame);
    for (let i = start; i < end; i++) sum += samples[i] * samples[i];
    env[f] = Math.sqrt(sum / Math.max(1, end - start));
  }
  const sorted = Array.from(env).sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || 1;
  for (let f = 0; f < n; f++) env[f] = Math.min(1, env[f] / p95);
  return env;
}

/** Log-spaced band energies (0..1) between `lo` and `hi` Hz from byte frequency data. */
export function bandsFromFrequencyData(data: Uint8Array, sampleRate: number, count: number, lo = 120, hi = 5000): Float32Array {
  const out = new Float32Array(count);
  const binHz = sampleRate / 2 / data.length;
  for (let b = 0; b < count; b++) {
    const f0 = lo * (hi / lo) ** (b / count);
    const f1 = lo * (hi / lo) ** ((b + 1) / count);
    const i0 = Math.max(0, Math.floor(f0 / binHz));
    const i1 = Math.min(data.length - 1, Math.max(i0, Math.ceil(f1 / binHz)));
    let m = 0;
    for (let i = i0; i <= i1; i++) m = Math.max(m, data[i]);
    out[b] = Math.max(0, (m - 60) / 170); // ignore the quiet floor; 0..1
  }
  return out;
}
