// On-device noise filtering for noisy places (a market, a busy road). Nothing leaves the phone.
// Chain: microphone → high-pass 110 Hz (generator hum, traffic rumble) → RNNoise neural denoiser
// (WebAssembly, MIT, from @sapphi-red/web-noise-suppressor; only at 48 kHz, which it needs) →
// low-pass 7.6 kHz (hiss above speech) → gentle compressor (evens out loud and soft voices).
// The recording AND the end-of-speech detector both hear the cleaned sound. If any part is
// unavailable the chain falls back step by step, down to the raw microphone: recording never fails
// because of the filter.

export type CleanChain = { stream: MediaStream; node: AudioNode; mode: "rnnoise" | "filters" | "raw"; dispose(): void };

const BASE = "/noise";
let wasm: Promise<ArrayBuffer | null> | null = null;

/** Fetch the denoiser once (≈150 KB, cached by the browser); call early so the first recording is not delayed. */
export function preloadDenoiser(): void {
  if (wasm || typeof window === "undefined") return;
  wasm = (async () => {
    try {
      const { loadRnnoise } = await import("@sapphi-red/web-noise-suppressor");
      return await loadRnnoise({ url: `${BASE}/rnnoise.wasm`, simdUrl: `${BASE}/rnnoise_simd.wasm` });
    } catch {
      return null;
    }
  })();
}

let enabled = true;
/** Settings switch (default on). */
export function setNoiseFilter(on: boolean) {
  enabled = on;
}

export async function cleanStream(ctx: AudioContext, raw: MediaStream): Promise<CleanChain> {
  const src = ctx.createMediaStreamSource(raw);
  const canFilter = enabled && typeof ctx.createBiquadFilter === "function" && typeof ctx.createMediaStreamDestination === "function";
  if (!canFilter) return { stream: raw, node: src, mode: "raw", dispose: () => src.disconnect() };
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 110;
  hp.Q.value = 0.7;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 7600;
  lp.Q.value = 0.7;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -28;
  comp.knee.value = 18;
  comp.ratio.value = 3.5;
  comp.attack.value = 0.005;
  comp.release.value = 0.2;
  const dest = ctx.createMediaStreamDestination();
  let denoiser: (AudioNode & { destroy?: () => void }) | null = null;
  try {
    if (ctx.sampleRate === 48_000 && ctx.audioWorklet) {
      preloadDenoiser();
      const bin = await wasm;
      if (bin) {
        const { RnnoiseWorkletNode } = await import("@sapphi-red/web-noise-suppressor");
        await ctx.audioWorklet.addModule(`${BASE}/rnnoiseWorklet.js`);
        denoiser = new RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary: bin });
      }
    }
  } catch {
    denoiser = null;
  }
  src.connect(hp);
  if (denoiser) {
    hp.connect(denoiser);
    denoiser.connect(lp);
  } else hp.connect(lp);
  lp.connect(comp);
  comp.connect(dest);
  return {
    stream: dest.stream,
    node: comp,
    mode: denoiser ? "rnnoise" : "filters",
    dispose: () => {
      for (const n of [src, hp, denoiser, lp, comp]) {
        try {
          n?.disconnect();
        } catch {
          /* ignore */
        }
      }
      try {
        denoiser?.destroy?.();
      } catch {
        /* ignore */
      }
      dest.stream.getTracks().forEach((t) => t.stop());
    },
  };
}
