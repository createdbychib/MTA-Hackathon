// Wake phrase + request in one utterance (pre-roll capture). Pure logic only: whether the real wake model
// recognises a phrase inside a longer utterance on real voices and microphones is NOT tested here
// (see docs/WAKE_EVALUATION.md for the protocol that does).
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeWav, expectedWakeMs, MAX_UTTERANCE_MS, REQUEST_MARGIN_MS, requestFollows, utteranceSegmenter, WakeCapture } from "../../src/lib/voice/preroll.ts";
import { SpeechSegmenter } from "../../src/lib/voice/segmenter.ts";

const SR = 16_000;
let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
const noise = (ms: number, amp = 0.001) => Float32Array.from({ length: (SR * ms) / 1000 }, () => rnd() * amp);
const tone = (ms: number, amp = 0.2) => Float32Array.from({ length: (SR * ms) / 1000 }, (_, i) => Math.sin(i / 3) * amp + rnd() * 0.001);
const cat = (...xs: Float32Array[]) => {
  const out = new Float32Array(xs.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of xs) { out.set(x, o); o += x.length; }
  return out;
};
const feed = (s: SpeechSegmenter, x: Float32Array) => {
  const out: Float32Array[] = [];
  for (let i = 0; i < x.length; i += 128) out.push(...s.push(x.subarray(i, i + 128)));
  return out;
};
const ms = (x: Float32Array) => (x.length / SR) * 1000;

test("the utterance follower keeps phrase and request together, across a short pause", () => {
  const s = utteranceSegmenter(SR);
  const segs = feed(s, cat(noise(1000), tone(900), noise(600), tone(1800), noise(1500)));
  assert.equal(segs.length, 1, "a 600 ms pause between phrase and request does not split it");
  assert.ok(ms(segs[0]) > 900 + 600 + 1800, `length ${ms(segs[0])}`);
});

test("the wake-phrase segmenter alone WOULD split it (why the follower exists)", () => {
  const w = new SpeechSegmenter({ sampleRate: SR });
  assert.equal(feed(w, cat(noise(1000), tone(900), noise(600), tone(1800), noise(1500))).length, 2);
});

test("memory is bounded: a monologue is cut at the limit, never accumulated", () => {
  const s = utteranceSegmenter(SR);
  const segs = feed(s, cat(noise(500), tone(45_000), noise(1500)));
  assert.equal(segs.length, 1, "after the cut the rest of that monologue is ignored until a pause, not buffered");
  for (const g of segs) assert.ok(ms(g) <= MAX_UTTERANCE_MS + 600, `segment ${ms(g)} ms`);
});

test("wake phrase length is estimated from the enrolment; a request is 'more than the phrase'", () => {
  const model = { templates: [new Array(10).fill([]), new Array(12).fill([]), new Array(11).fill([])] };
  assert.equal(expectedWakeMs(model), 11 * 80);
  assert.equal(expectedWakeMs({ templates: [] }), 0);
  assert.equal(requestFollows(880 + REQUEST_MARGIN_MS, 880), false);
  assert.equal(requestFollows(880 + REQUEST_MARGIN_MS + 1, 880), true);
});

function clock() {
  let t = 1_000;
  const timers: { f: () => void; at: number; id: number }[] = [];
  let n = 0;
  return {
    now: () => t,
    advance(d: number) { t += d; for (const x of [...timers]) if (x.at <= t) { timers.splice(timers.indexOf(x), 1); x.f(); } },
    set: (f: () => void, d: number) => { const id = ++n; timers.push({ f, at: t + d, id }); return id as unknown as ReturnType<typeof setTimeout>; },
    clear: (id: ReturnType<typeof setTimeout>) => { const i = timers.findIndex((x) => x.id === (id as unknown as number)); if (i >= 0) timers.splice(i, 1); },
  };
}
const mk = (c: ReturnType<typeof clock>, wakeMs = 900) => new WakeCapture(wakeMs, SR, c.now, c.set, c.clear);
const audio = (msLen: number) => new Float32Array((SR * msLen) / 1000);

test("utterance finished BEFORE the wake decision: the request is handed over", async () => {
  const c = clock(); const w = mk(c);
  w.utterance(audio(3500));
  c.advance(300);
  assert.equal((await w.wake(false))?.length, audio(3500).length);
});

test("wake decided while the utterance is still going: the request arrives when it ends", async () => {
  const c = clock(); const w = mk(c);
  const p = w.wake(true);
  c.advance(2000);
  w.utterance(audio(4000));
  assert.equal((await p)?.length, audio(4000).length);
});

test("wake phrase alone: nothing is returned, nothing is sent", async () => {
  const c = clock(); const w = mk(c);
  w.utterance(audio(1000)); // just the phrase (+ lead-in and tail)
  assert.equal(await w.wake(false), null);
  const c2 = clock(); const w2 = mk(c2);
  assert.equal(await w2.wake(false), null, "no utterance at all");
});

test("an old utterance is never attached to a later wake", async () => {
  const c = clock(); const w = mk(c);
  w.utterance(audio(5000));
  c.advance(10_000);
  assert.equal(await w.wake(false), null);
});

test("an utterance is used once", async () => {
  const c = clock(); const w = mk(c);
  w.utterance(audio(5000));
  assert.ok(await w.wake(false));
  assert.equal(await w.wake(false), null);
});

test("if the end of the utterance is lost, the wait ends by itself and sends nothing", async () => {
  const c = clock(); const w = mk(c);
  const p = w.wake(true);
  c.advance(MAX_UTTERANCE_MS + 3000);
  assert.equal(await p, null);
});

test("stopping the listener discards held audio and releases a waiting wake", async () => {
  const c = clock(); const w = mk(c);
  w.utterance(audio(5000));
  w.clear();
  assert.equal(await w.wake(false), null);
  const p = w.wake(true);
  w.clear();
  assert.equal(await p, null);
});

test("WAV encoding: 16-bit mono PCM header and samples are exact and clipped", () => {
  const wav = encodeWav(Float32Array.from([0, 1, -1, 2, -2, 0.5]), 16_000);
  const v = new DataView(wav.buffer);
  const tag = (o: number) => String.fromCharCode(...wav.slice(o, o + 4));
  assert.equal(tag(0), "RIFF"); assert.equal(tag(8), "WAVE"); assert.equal(tag(36), "data");
  assert.equal(v.getUint32(4, true), 36 + 12);
  assert.equal(v.getUint16(22, true), 1);
  assert.equal(v.getUint32(24, true), 16_000);
  assert.equal(v.getUint16(34, true), 16);
  assert.deepEqual([...Array(6)].map((_, i) => v.getInt16(44 + i * 2, true)), [0, 32767, -32767, 32767, -32767, 16384]);
  assert.equal(wav.length, 44 + 12);
});
