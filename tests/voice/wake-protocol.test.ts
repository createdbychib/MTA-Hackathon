import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCsv, ratePerHourUpper, score, wilson, type Trial } from "../../scripts/wake-protocol.ts";

const t = (o: Partial<Trial>): Trial => ({ device: "A", browser: "Chrome", environment: "quiet", speaker: "s1", kind: "positive", woke: true, minutes: 0, request_correct: null, ...o });

test("wilson interval: known values and edges", () => {
  const w = wilson(8, 10);
  assert.ok(Math.abs(w.lo - 0.4902) < 0.005 && Math.abs(w.hi - 0.9433) < 0.005, JSON.stringify(w));
  assert.deepEqual(wilson(0, 0).p, NaN);
  assert.equal(wilson(0, 20).lo, 0);
});

test("false accepts per hour: zero events gives the rule of three, never zero", () => {
  assert.equal(ratePerHourUpper(0, 10), 0.3);
  assert.ok(ratePerHourUpper(2, 10) > 0.2);
  assert.ok(Number.isNaN(ratePerHourUpper(0, 0)));
});

test("a small session is reported as insufficient, with exactly what is missing", () => {
  const r = score([t({}), t({ woke: false }), t({ kind: "negative", minutes: 30, woke: false })]);
  assert.equal(r.verdict, "insufficient_data");
  assert.ok(r.gaps.length >= 4);
  assert.match(r.gaps.join(" "), /speakers/);
});

test("a big enough, varied session is reported as measured", () => {
  const trials: Trial[] = [];
  for (const [i, sp] of ["s1", "s2", "s3"].entries()) for (let k = 0; k < 20; k++) trials.push(t({ speaker: sp, device: i % 2 ? "B" : "A", kind: k % 2 ? "positive" : "request", woke: k !== 3, request_correct: true }));
  trials.push(t({ kind: "negative", minutes: 11 * 60, woke: false }));
  const r = score(trials);
  assert.equal(r.verdict, "measured", r.gaps.join(";"));
  assert.ok(r.missRate.p > 0 && r.missRate.p < 0.2);
});

test("csv: validated, nothing guessed", () => {
  const head = "device,browser,environment,speaker,kind,woke,minutes,request_correct";
  assert.equal(parseCsv(`${head}\nPixel,Chrome,kitchen,a,positive,yes,,\n`).length, 1);
  assert.throws(() => parseCsv(`${head}\nPixel,Chrome,kitchen,a,loud,yes,,\n`), /unknown kind/);
  assert.throws(() => parseCsv(`${head}\nPixel,Chrome,kitchen,a,positive,maybe,,\n`), /yes or no/);
  assert.throws(() => parseCsv("device,kind\nx,positive"), /missing column/);
});
