// Copies the onnxruntime-web files the wake engine loads at runtime into
// public/wake/ort (served same-origin; nothing is fetched from a third party).
// Runs before `next dev` / `next build` (predev / prebuild).
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// The package doesn't export package.json; its wasm file is exported, and sits in dist/.
const dist = dirname(require.resolve("onnxruntime-web/ort-wasm-simd-threaded.wasm"));
const out = join(process.cwd(), "public", "wake", "ort");
mkdirSync(out, { recursive: true });
for (const f of ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
  const src = join(dist, f);
  const dst = join(out, f);
  if (existsSync(dst) && statSync(dst).size === statSync(src).size) continue;
  copyFileSync(src, dst);
}
console.log("wake runtime ready in public/wake/ort");
