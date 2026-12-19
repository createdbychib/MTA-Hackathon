// Speech embeddings for wake-phrase matching.
//
// Uses two small ONNX models from the openWakeWord project (Apache-2.0):
//   melspectrogram.onnx  — 16 kHz audio → 32-band log-mel frames (10 ms hop)
//   embedding_model.onnx — 76 mel frames (~0.76 s) → 96-number speech embedding
// The embedding model is a re-implementation of Google's speech_embedding model,
// trained on a large amount of speech to describe *what sounds were said* while
// being fairly insensitive to noise and to who said them. That is what makes
// few-shot matching ("say it 3 times") work far better than raw MFCCs.
//
// Runtime-agnostic: the caller injects `run` (onnxruntime-web in the browser,
// onnxruntime-node in scripts/tests). Nothing here touches the network.

export type OnnxRun = (model: "mel" | "embed", data: Float32Array, dims: number[]) => Promise<{ data: Float32Array; dims: number[] }>;

export const MEL_BANDS = 32;
export const EMBED_WINDOW = 76; // mel frames per embedding
export const EMBED_STEP = 8; // mel frames (80 ms) between embeddings
export const EMBED_DIM = 96;

/** 16 kHz float audio (−1..1) → mel frames (already scaled as openWakeWord does). */
export async function melFrames(run: OnnxRun, audio: Float32Array): Promise<Float32Array[]> {
  if (audio.length < 400) return [];
  const pcm = new Float32Array(audio.length);
  for (let i = 0; i < audio.length; i++) pcm[i] = Math.max(-1, Math.min(1, audio[i])) * 32767;
  const out = await run("mel", pcm, [1, pcm.length]);
  const frames = out.data.length / MEL_BANDS;
  const res: Float32Array[] = [];
  for (let f = 0; f < frames; f++) res.push(out.data.subarray(f * MEL_BANDS, (f + 1) * MEL_BANDS).map((v) => v / 10 + 2));
  return res;
}

/** Mel frames → one embedding every 80 ms (each looks back ~0.76 s). */
export async function embeddings(run: OnnxRun, mel: Float32Array[]): Promise<Float32Array[]> {
  if (mel.length < EMBED_WINDOW) return [];
  const ends: number[] = [];
  for (let e = EMBED_WINDOW; e <= mel.length; e += EMBED_STEP) ends.push(e);
  const batch = new Float32Array(ends.length * EMBED_WINDOW * MEL_BANDS);
  ends.forEach((e, b) => {
    for (let f = 0; f < EMBED_WINDOW; f++) batch.set(mel[e - EMBED_WINDOW + f], (b * EMBED_WINDOW + f) * MEL_BANDS);
  });
  const out = await run("embed", batch, [ends.length, EMBED_WINDOW, MEL_BANDS, 1]);
  return ends.map((_, b) => out.data.slice(b * EMBED_DIM, (b + 1) * EMBED_DIM));
}

export async function embed(run: OnnxRun, audio16k: Float32Array): Promise<Float32Array[]> {
  return embeddings(run, await melFrames(run, audio16k));
}
