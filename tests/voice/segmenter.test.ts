import { test } from "node:test";
import assert from "node:assert/strict";
import { SpeechSegmenter } from "../../src/lib/voice/segmenter.ts";

const SR = 16_000;
let seed = 3;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
const noise = (ms: number, amp = 0.001) => Float32Array.from({ length: (SR * ms) / 1000 }, () => rnd() * amp);
const tone = (ms: number, amp = 0.2) => Float32Array.from({ length: (SR * ms) / 1000 }, (_, i) => Math.sin(i / 3) * amp + rnd() * 0.001);
const cat = (...xs: Float32Array[]) => {
  const out = new Float32Array(xs.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of xs) {
    out.set(x, o);
    o += x.length;
  }
  return out;
};
/** Feeds audio in 128-sample chunks (like an AudioWorklet). */
function feed(s: SpeechSegmenter, x: Float32Array): Float32Array[] {
  const out: Float32Array[] = [];
  for (let i = 0; i < x.length; i += 128) out.push(...s.push(x.subarray(i, i + 128)));
  return out;
}

test("one phrase between quiet stretches → one segment with lead-in", () => {
  const s = new SpeechSegmenter({ sampleRate: SR });
  const segs = feed(s, cat(noise(1000), tone(800), noise(1000)));
  assert.equal(segs.length, 1);
  const ms = (segs[0].length / SR) * 1000;
  assert.ok(ms > 800 + 250 && ms < 800 + 300 + 500 + 60, `length ${ms} ms`);
});

test("silence and steady background noise produce nothing", () => {
  const s = new SpeechSegmenter({ sampleRate: SR });
  assert.equal(feed(s, noise(5000)).length, 0);
  // A new steady noise (generator starts): at most the onset is checked once, then it is learned.
  assert.ok(feed(s, noise(5000, 0.02)).length <= 1);
  assert.equal(feed(s, noise(5000, 0.02)).length, 0, "steady noise is learned as the floor");
  // …and speech above it is still heard.
  assert.equal(feed(s, cat(tone(800, 0.3), noise(1000, 0.02))).length, 1);
});

test("a short click is ignored", () => {
  const s = new SpeechSegmenter({ sampleRate: SR });
  assert.equal(feed(s, cat(noise(1000), tone(100), noise(1000))).length, 0);
});

test("a long utterance is cut at maxMs and the rest ignored until a pause", () => {
  const s = new SpeechSegmenter({ sampleRate: SR, maxMs: 2500 });
  const segs = feed(s, cat(noise(1000), tone(6000), noise(1000), tone(700), noise(1000)));
  assert.equal(segs.length, 2, "the long one (cut) + the next phrase");
  assert.ok((segs[0].length / SR) * 1000 <= 2520);
});

test("two phrases with a pause → two segments", () => {
  const s = new SpeechSegmenter({ sampleRate: SR });
  assert.equal(feed(s, cat(noise(800), tone(700), noise(900), tone(700), noise(900))).length, 2);
});

test("reset drops a half-captured phrase (e.g. the chime)", () => {
  const s = new SpeechSegmenter({ sampleRate: SR });
  feed(s, cat(noise(800), tone(400)));
  assert.equal(s.inSpeech, true);
  s.reset();
  assert.equal(s.inSpeech, false);
  assert.equal(feed(s, noise(1000)).length, 0);
});
