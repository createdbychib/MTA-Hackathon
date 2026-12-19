// Offline evaluation of the local wake engine with SYNTHETIC speech (espeak-ng).
// This measures discrimination and robustness of the algorithm; it is NOT a
// substitute for testing with real traders' voices and real microphones.
//   npm run eval:wake            (needs espeak-ng installed)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { enroll, resample, scoreEmbedded, segmentEmbedding, WAKE_THRESHOLD, type WakeModel } from "../src/lib/voice/wake.ts";
import type { OnnxRun } from "../src/lib/voice/wake-embed.ts";
Object.assign(WAKE_THRESHOLD, JSON.parse(process.env.WAKE_THRESHOLD ?? "{}"));
const QUIET = process.env.WAKE_QUIET === "1";

// Same ONNX models the browser loads from /public/wake, run with onnxruntime-node.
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

const dir = join(tmpdir(), "mta-wake-eval");
mkdirSync(dir, { recursive: true });
function say(text: string, voice = "en", speed = 165, pitch = 50): Float32Array {
  const f = join(dir, `${voice}-${speed}-${pitch}-${text.replace(/[^a-z]+/gi, "_")}.wav`);
  if (!existsSync(f)) execFileSync("espeak-ng", ["-v", voice, "-s", String(speed), "-p", String(pitch), "-w", f, text]);
  const b = readFileSync(f);
  const rate = b.readUInt32LE(24);
  let off = 12;
  while (b.toString("ascii", off, off + 4) !== "data") off += 8 + b.readUInt32LE(off + 4);
  const len = b.readUInt32LE(off + 4) / 2;
  const pcm = new Float32Array(len);
  for (let i = 0; i < len; i++) pcm[i] = b.readInt16LE(off + 8 + i * 2) / 32768;
  return resample(pcm, rate);
}
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
function noisy(x: Float32Array, snrDb: number): Float32Array {
  let p = 0;
  for (const v of x) p += v * v;
  const sigma = Math.sqrt(p / x.length / 10 ** (snrDb / 10)) * Math.sqrt(3);
  return x.map((v) => v + rnd() * sigma);
}
function pad(x: Float32Array, before = 0.3, after = 0.3): Float32Array {
  const out = new Float32Array(x.length + Math.round((before + after) * 16000));
  out.set(x, Math.round(before * 16000));
  return out;
}

// espeak writes perfect digital silence between sounds; a real microphone never
// does. Everything (enrollment included) gets a quiet-room floor (35 dB SNR)
// unless a case adds more noise.
const room = (x: Float32Array) => noisy(pad(x), 35);
function babble(len: number): Float32Array {
  const talk = ["the price of rice went up again", "bring the tomatoes over here", "oga how much for this one", "she paid half yesterday"].map((s, i) => say(s, i % 2 ? "en-us" : "en-gb-scotland", 160 + i * 10, 40 + i * 8));
  const out = new Float32Array(len);
  talk.forEach((s, i) => { for (let k = 0; k < len; k++) out[k] += s[(k + i * 3001) % s.length] * 0.5; });
  return out;
}
function withBabble(x: Float32Array, snrDb: number): Float32Array {
  const y = pad(x);
  const b = babble(y.length);
  let ps = 0, pb = 0;
  for (let i = 0; i < y.length; i++) { ps += y[i] * y[i]; pb += b[i] * b[i]; }
  const g = Math.sqrt(ps / pb / 10 ** (snrDb / 10));
  return noisy(y.map((v, i) => v + b[i] * g), 35);
}
const PHRASE = process.env.WAKE_PHRASE ?? "Hey Muyiwa";
const enrollSamples = [room(say(PHRASE, "en", 155, 48)), room(say(PHRASE, "en", 165, 52)), room(say(PHRASE, "en", 178, 50))];
const e = await enroll(run, PHRASE, enrollSamples);
if (!e.ok) throw new Error("enrollment failed: " + e.error);
const model: WakeModel = e.model;
console.log(`enrolled "${PHRASE}": spread ${model.spread.toFixed(3)}, threshold ${model.threshold.toFixed(3)}`);

type Case = { label: string; audio: Float32Array; want: boolean; group: string };
const cases: Case[] = [];
for (const s of [140, 150, 170, 185, 200]) for (const p of [35, 50, 65]) cases.push({ group: "same voice, other speed/pitch", label: `s${s} p${p}`, audio: room(say(PHRASE, "en", s, p)), want: true });
for (const snr of [25, 20, 15, 10]) cases.push({ group: "same voice + white noise", label: `SNR ${snr} dB`, audio: noisy(pad(say(PHRASE, "en", 165, 50)), snr), want: true });
for (const snr of [20, 15, 10]) cases.push({ group: "same voice + background talk", label: `SNR ${snr} dB`, audio: withBabble(say(PHRASE, "en", 165, 50), snr), want: true });
cases.push({ group: "followed by a request", label: `${PHRASE}, how much did I sell today`, audio: room(say(`${PHRASE}, how much did I sell today`, "en", 165, 50)), want: true });
cases.push({ group: "followed by a request", label: `${PHRASE}, I sold two bags of rice`, audio: room(say(`${PHRASE}, I sold two bags of rice`, "en", 170, 50)), want: true });
const NEGATIVES = ["hello", "how much did I sell today", "hey Mama Tunde", "June bought rice", "hey you", "may I wear it", "hey Juwon", "hey Adaeze", "good morning", "yes save it", "who owes me money", "hey Siri", "hey Google", "money is here", "hey mummy", "me I want it", "hey Mo", "hey Moyo", "hey Mo ti wa", "hey Muyideen", "hey yeah", "hey you are welcome", "mama Tunde come", "eh I want water", "hey Muyiwa"].filter((p) => !p.toLowerCase().includes(PHRASE.toLowerCase().replace(/^hey /, "")) && !PHRASE.toLowerCase().includes(p.toLowerCase().replace(/^hey /, "")));
for (const t of NEGATIVES)
  cases.push({ group: "other phrases, same voice", label: t, audio: room(say(t, "en", 165, 50)), want: false });
// Contains the wake phrase, so waking is correct (the request follows the name).
cases.push({ group: "followed by a request", label: `${PHRASE}'s brother came`, audio: room(say(`${PHRASE}'s brother came`, "en", 165, 50)), want: true });
for (const t of ["hello there", "hey Mama Tunde", "June bought rice"]) cases.push({ group: "other phrases + noise", label: `${t} (10 dB)`, audio: noisy(pad(say(t, "en", 165, 50)), 10), want: false });
cases.push({ group: "other phrases + noise", label: "background talk only", audio: noisy(babble(32000), 30), want: false });
cases.push({ group: "silence/noise only", label: "white noise", audio: noisy(new Float32Array(16000), -20), want: false });
for (const v of ["en-us", "en-gb-scotland", "en-gb-x-rp", "en+f3", "en-us+m4"]) cases.push({ group: "other voices saying the phrase (speaker dependence)", label: v, audio: room(say(PHRASE, v, 165, 50)), want: true });

// WAKE_FIXTURES=tests/fixtures/wake → writes a small labelled subset as 16 kHz
// WAVs so tests/voice/wake.test.ts can run without espeak-ng.
if (process.env.WAKE_FIXTURES) {
  const out = process.env.WAKE_FIXTURES;
  mkdirSync(out, { recursive: true });
  const wav = (x: Float32Array) => {
    const b = Buffer.alloc(44 + x.length * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write("WAVEfmt ", 8);
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24);
    b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(x.length * 2, 40);
    x.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
    return b;
  };
  const pick = ["s185 p35", "s140 p65", "SNR 10 dB", `${PHRASE}, how much did I sell today`, "hey Mo", "hey Mama Tunde", "June bought rice", "background talk only", "hey Muyideen", "good morning"];
  const manifest: { phrase: string; enroll: string[]; cases: { file: string; label: string; group: string; wake: boolean }[] } = { phrase: PHRASE, enroll: [], cases: [] };
  enrollSamples.forEach((x, i) => { writeFileSync(join(out, `enroll-${i}.wav`), wav(x)); manifest.enroll.push(`enroll-${i}.wav`); });
  const chosen = cases.filter((c) => pick.includes(c.label) && !c.group.startsWith("other voices"));
  chosen.forEach((c, i) => { const f = `case-${i}.wav`; writeFileSync(join(out, f), wav(c.audio)); manifest.cases.push({ file: f, label: c.label, group: c.group, wake: c.want }); });
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`wrote ${chosen.length + enrollSamples.length} fixtures to ${out}`);
}

const byGroup = new Map<string, { pass: number; total: number; lines: string[] }>();
let fa = 0, fr = 0, neg = 0, pos = 0;
const scores = new Map<Case, number>();
for (const c of cases) scores.set(c, scoreEmbedded(model, await segmentEmbedding(run, c.audio)));
for (const c of cases) {
  const s = scores.get(c)!;
  const woke = s < model.threshold;
  const g = byGroup.get(c.group) ?? { pass: 0, total: 0, lines: [] };
  g.total++;
  if (woke === c.want) g.pass++;
  g.lines.push(`   ${woke === c.want ? "✓" : "✗"} ${c.label.padEnd(40)} score ${Number.isFinite(s) ? s.toFixed(3) : "∞"} → ${woke ? "WAKE" : "sleep"}`);
  byGroup.set(c.group, g);
  if (c.group.startsWith("other voices")) continue; // reported separately, not a pass/fail criterion
  if (c.want) { pos++; if (!woke) fr++; } else { neg++; if (woke) fa++; }
}
for (const [k, g] of byGroup) if (!QUIET) console.log(`\n${k}: ${g.pass}/${g.total}\n${g.lines.join("\n")}`);
if (QUIET) console.log(JSON.stringify(WAKE_THRESHOLD), `FR ${fr}/${pos} FA ${fa}/${neg}`, [...byGroup].map(([k, g]) => `${k.split(" ")[0]}${k.includes("noise") ? "+n" : ""}:${g.pass}/${g.total}`).join(" "));
console.log(`\nEnrolled voice — false rejects ${fr}/${pos}, false accepts ${fa}/${neg}`);
const posScores = cases.filter((c) => c.want && !c.group.startsWith("other voices")).map((c) => scores.get(c)!).filter(Number.isFinite);
const negScores = cases.filter((c) => !c.want).map((c) => scores.get(c)!).filter(Number.isFinite);
console.log(`threshold ${model.threshold.toFixed(3)}; worst positive ${Math.max(...posScores).toFixed(3)}; closest negative ${Math.min(...negScores).toFixed(3)}`);
