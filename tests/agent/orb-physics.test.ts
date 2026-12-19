import { test } from "node:test";
import assert from "node:assert/strict";
import { isSettled, parsePlace, placeToPosition, positionToPlace, project, releaseVelocity, restingPlace, rubberBand, stepSpring, trackWithResistance, type Bounds } from "../../src/lib/ui/orb-physics.ts";

const B: Bounds = { minX: 8, maxX: 322, minY: 64, maxY: 700 };

test("a flick coasts further than a slow drag, in the direction of the flick", () => {
  assert.ok(project(2000) > project(500));
  assert.ok(project(-1500) < 0);
  assert.equal(Math.round(project(1000)), 499);
});

test("release picks the edge the bubble is heading for, not just the one it is nearest", () => {
  // Released left of centre but thrown hard to the right → lands on the right edge.
  assert.equal(restingPlace({ x: 100, y: 300 }, { x: 1800, y: 0 }, B).side, "r");
  assert.equal(restingPlace({ x: 100, y: 300 }, { x: 0, y: 0 }, B).side, "l");
  assert.equal(restingPlace({ x: 250, y: 300 }, { x: 0, y: 0 }, B).side, "r");
  // y follows the flick but never leaves the safe area (clear of the header and the bottom bar).
  assert.equal(restingPlace({ x: 100, y: 300 }, { x: 0, y: 5000 }, B).target.y, B.maxY);
  assert.equal(restingPlace({ x: 100, y: 300 }, { x: 0, y: -5000 }, B).target.y, B.minY);
});

test("rubber band: resists progressively and never exceeds the stretch", () => {
  const a = rubberBand(20, 120), b = rubberBand(200, 120), c = rubberBand(2000, 120);
  assert.ok(a < 20 && b < 200 && a < b && b < c);
  assert.ok(c < 120 / 0.55);
  assert.deepEqual(trackWithResistance({ x: 100, y: 100 }, B), { x: 100, y: 100 });
  assert.ok(trackWithResistance({ x: -300, y: 100 }, B).x < B.minX);
});

test("spring arrives without a visible overshoot when critically damped, and settles", () => {
  let s = { x: 0, v: 0 };
  let max = 0;
  for (let i = 0; i < 120; i++) { s = stepSpring(s, 100, 1 / 60, 0.4, 1); max = Math.max(max, s.x); }
  assert.ok(max <= 100.5, `no overshoot (max ${max})`);
  assert.ok(isSettled(s, 100));
});

test("spring carries the release velocity: a fast throw travels further in the first frames than a still release", () => {
  const still = stepSpring({ x: 0, v: 0 }, 100, 1 / 60);
  const thrown = stepSpring({ x: 0, v: 1500 }, 100, 1 / 60);
  assert.ok(thrown.x > still.x);
});

test("release velocity: a fast last 90 ms counts, a pause before lifting the finger means 'leave it here'", () => {
  const moving = [{ x: 0, y: 0, t: 0 }, { x: 40, y: 0, t: 40 }, { x: 80, y: 0, t: 80 }, { x: 120, y: 0, t: 120 }];
  assert.ok(releaseVelocity(moving).x > 900);
  const paused = [...moving, { x: 120, y: 0, t: 400 }];
  assert.deepEqual(releaseVelocity(paused), { x: 0, y: 0 });
  assert.deepEqual(releaseVelocity([]), { x: 0, y: 0 });
});

test("saved place survives a different window size and ignores garbage", () => {
  const place = positionToPlace({ x: 322, y: 382 }, "r", B);
  const wide: Bounds = { minX: 8, maxX: 1200, minY: 64, maxY: 900 };
  const p = placeToPosition(place, wide);
  assert.equal(p.x, 1200);
  assert.ok(Math.abs((p.y - 64) / (900 - 64) - (382 - 64) / (700 - 64)) < 1e-9);
  assert.equal(parsePlace({ side: "x", y: 0.5 }), null);
  assert.equal(parsePlace("nope"), null);
  assert.equal(parsePlace({ side: "l", y: 4 })?.y, 1);
});
