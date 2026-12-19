// Local wake-phrase engine. Uses the same ONNX models the browser loads
// (public/wake) through onnxruntime-node, and synthetic-speech fixtures made by
// scripts/wake-eval.ts (espeak-ng). Synthetic voices are not real traders: these
// tests guard the algorithm and its plumbing, not real-world accuracy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { enroll, MIN_SAMPLES, parseWakeModel, resample, score, speechSpan, subsequenceDtw, type WakeModel } from "../../src/lib/voice/wake.ts";
import type { OnnxRun } from "../../src/lib/voice/wake-embed.ts";

const ort = createRequire(import.meta.url)("onnxruntime-node");
const sessions = {
  mel: await ort.InferenceSession.create("public/wake/melspectrogram.onnx"),
  embed: await ort.InferenceSession.create("public/wake/embedding_model.onnx"),
};
const run: OnnxRun = async (model, data, dims) => {
  const s = sessions[model];
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", data, dims) });
  const o = out[s.outputNames[0]];
  return { data: o.data as Float32Array, dims: o.dims as number[] };
};

const DIR = "tests/fixtures/wake";
function wav(file: string): Float32Array {
  const b = readFileSync(`${DIR}/${file}`);
  const n = b.readUInt32LE(40) / 2;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = b.readInt16LE(44 + i * 2) / 32768;
  return x;
}
const manifest = JSON.parse(readFileSync(`${DIR}/manifest.json`, "utf8")) as { phrase: string; enroll: string[]; cases: { file: string; label: string; group: string; wake: boolean }[] };

const vec = (...v: number[]) => Float32Array.from(v);

test("resample keeps duration", () => {
  assert.equal(resample(new Float32Array(48_000), 48_000).length, 16_000);
  assert.equal(resample(new Float32Array(44_100), 44_100).length, 16_000);
});

test("speechSpan finds the loud part and ignores silence", () => {
  const x = new Float32Array(16_000);
  for (let i = 6_000; i < 10_000; i++) x[i] = Math.sin(i / 5) * 0.3;
  const s = speechSpan(x)!;
  assert.ok(Math.abs(s.start - 6_000) <= 160 && Math.abs(s.end - 10_000) <= 160);
  assert.equal(speechSpan(new Float32Array(16_000)), null);
});

test("subsequence DTW: exact match is 0, tolerates lead-in, refuses a late start", () => {
  const t = [vec(1, 0), vec(0, 1), vec(1, 1)];
  assert.ok(subsequenceDtw(t, t) < 1e-9);
  const leadIn = [vec(-1, 0), vec(-1, 0), ...t, vec(0, -1)];
  assert.ok(subsequenceDtw(t, leadIn, 5) < 1e-9);
  assert.ok(subsequenceDtw(t, leadIn, 1) > 0.1, "phrase starting after maxStart must not match cleanly");
  assert.equal(subsequenceDtw([], t), Infinity);
});

test("enroll: needs 3 samples, real speech, and consistent samples", async () => {
  const samples = manifest.enroll.map(wav);
  assert.deepEqual(await enroll(run, "x", samples.slice(0, MIN_SAMPLES - 1)), { ok: false, error: "too_few" });
  const silent = await enroll(run, "x", [samples[0], samples[1], new Float32Array(32_000)]);
  assert.equal(silent.ok, false);
  assert.equal(!silent.ok && silent.error, "no_speech");
  assert.equal(!silent.ok && silent.sample, 2);
  const other = wav(manifest.cases.find((c) => c.label === "June bought rice")!.file);
  const mixed = await enroll(run, "x", [samples[0], samples[1], other]);
  assert.equal(mixed.ok, false);
  assert.equal(!mixed.ok && mixed.error, "inconsistent");
  assert.equal(!mixed.ok && mixed.sample, 2, "points at the odd recording");
});

let model: WakeModel;
test("enroll keeps only embeddings (no audio) and a bounded threshold", async () => {
  const r = await enroll(run, manifest.phrase, manifest.enroll.map(wav));
  assert.ok(r.ok);
  model = r.model;
  assert.equal(model.templates.length, 3);
  for (const t of model.templates) for (const f of t) assert.equal(f.length, 96);
  assert.ok(model.threshold >= 0.1 && model.threshold <= 0.2);
  assert.ok(JSON.stringify(model).length < 120_000, "small enough for local storage");
  assert.deepEqual(parseWakeModel(JSON.parse(JSON.stringify(model))), model);
});

for (const c of manifest.cases) {
  test(`${c.wake ? "wakes" : "stays asleep"}: ${c.group} — ${c.label}`, async () => {
    const s = await score(run, model, wav(c.file));
    assert.equal(s < model.threshold, c.wake, `score ${s.toFixed(3)} vs threshold ${model.threshold.toFixed(3)}`);
  });
}

test("parseWakeModel rejects malformed or tampered models", () => {
  const good = JSON.parse(JSON.stringify(model));
  assert.ok(parseWakeModel(good));
  for (const bad of [
    null,
    "x",
    { ...good, v: 1 },
    { ...good, threshold: Number.NaN },
    { ...good, threshold: 5 },
    { ...good, threshold: 0 },
    { ...good, templates: good.templates.slice(0, 2) },
    { ...good, templates: [...good.templates, ...good.templates] },
    { ...good, templates: [good.templates[0].map((f: number[]) => f.slice(1)), good.templates[1], good.templates[2]] },
    { ...good, phrase: "x".repeat(41) },
  ])
    assert.equal(parseWakeModel(bad), null);
});
