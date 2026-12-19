// Physics for the floating Muyiwa bubble: pure functions, no DOM.
// Behaviour follows Apple's fluid-interface rules: the bubble tracks the finger 1:1, on release it keeps the
// finger's velocity (momentum is projected to where a flick is going), then a spring settles it on the
// nearest edge, carrying that velocity through (no visible seam between dragging and animating). Past the
// screen edge it resists (rubber band) instead of stopping dead.

export type Vec = { x: number; y: number };
export type Bounds = { minX: number; maxX: number; minY: number; maxY: number };
export type Side = "l" | "r";
export type Sample = { x: number; y: number; t: number };

/** How far a flick coasts: the exponential-decay projection used by scroll views (rate ≈ 0.998). */
export function project(velocityPxPerS: number, rate = 0.998): number {
  return ((velocityPxPerS / 1000) * rate) / (1 - rate);
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Resistance past an edge: the further out, the less the bubble follows the finger. */
export function rubberBand(overshoot: number, dimension: number, c = 0.55): number {
  const sign = overshoot < 0 ? -1 : 1;
  const o = Math.abs(overshoot);
  return (sign * (o * dimension * c)) / (dimension + c * o);
}

/** Position under the finger, resisting beyond the bounds (kept within a small stretch). */
export function trackWithResistance(raw: Vec, b: Bounds, stretch = 120): Vec {
  const axis = (v: number, lo: number, hi: number) => (v < lo ? lo + rubberBand(v - lo, stretch) : v > hi ? hi + rubberBand(v - hi, stretch) : v);
  return { x: axis(raw.x, b.minX, b.maxX), y: axis(raw.y, b.minY, b.maxY) };
}

/** Release velocity (px/s) from the last `windowMs` of pointer samples; 0 when the finger had stopped. */
export function releaseVelocity(samples: readonly Sample[], windowMs = 90): Vec {
  if (samples.length < 2) return { x: 0, y: 0 };
  const end = samples[samples.length - 1];
  const from = samples.find((s) => end.t - s.t <= windowMs) ?? samples[0];
  const dt = (end.t - from.t) / 1000;
  if (dt <= 0.001) return { x: 0, y: 0 };
  // A pause before lifting the finger means "put it here", not "throw it".
  if (performance_gap(samples, end)) return { x: 0, y: 0 };
  return { x: (end.x - from.x) / dt, y: (end.y - from.y) / dt };
}
function performance_gap(samples: readonly Sample[], end: Sample): boolean {
  const prev = samples[samples.length - 2];
  return end.t - prev.t > 140;
}

/** Where the bubble comes to rest: the horizontal edge nearest the projected landing point; y follows the flick, kept inside the bounds. */
export function restingPlace(pos: Vec, vel: Vec, b: Bounds): { target: Vec; side: Side } {
  const landing = { x: pos.x + project(vel.x), y: pos.y + project(vel.y) };
  const mid = (b.minX + b.maxX) / 2;
  const side: Side = landing.x < mid ? "l" : "r";
  // Rests where the throw lands (anywhere on screen); only a release close to an edge docks to it.
  let x = clamp(landing.x, b.minX, b.maxX);
  if (x - b.minX < 28) x = b.minX;
  else if (b.maxX - x < 28) x = b.maxX;
  return { target: { x, y: clamp(landing.y, b.minY, b.maxY) }, side };
}

export type Spring = { x: number; v: number };

/**
 * One step of a damped spring toward `target` (semi-implicit Euler, sub-stepped for stability).
 * `response` is roughly the time to arrive (s); `damping` 1 = no overshoot, below 1 = a little bounce
 * (use ≈0.8 only because the gesture itself carried momentum).
 */
export function stepSpring(s: Spring, target: number, dt: number, response = 0.38, damping = 0.82): Spring {
  const omega = (2 * Math.PI) / response;
  let { x, v } = s;
  const n = Math.max(1, Math.ceil(dt / 0.004));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    const a = -omega * omega * (x - target) - 2 * damping * omega * v;
    v += a * h;
    x += v * h;
  }
  return { x, v };
}

export const isSettled = (s: Spring, target: number, eps = 0.4) => Math.abs(s.x - target) < eps && Math.abs(s.v) < 8;

/** Keeps a saved position valid when the window size or orientation changes: the side and the relative height are stored, not pixels. */
export type SavedPlace = { side: Side; y: number; x?: number };
export function placeToPosition(p: SavedPlace, b: Bounds): Vec {
  const x = typeof p.x === "number" ? b.minX + clamp(p.x, 0, 1) * (b.maxX - b.minX) : p.side === "l" ? b.minX : b.maxX;
  return { x, y: b.minY + clamp(p.y, 0, 1) * (b.maxY - b.minY) };
}
export function positionToPlace(pos: Vec, side: Side, b: Bounds): SavedPlace {
  const span = b.maxY - b.minY;
  const spanX = b.maxX - b.minX;
  return { side, x: spanX > 0 ? clamp((pos.x - b.minX) / spanX, 0, 1) : 1, y: span > 0 ? clamp((pos.y - b.minY) / span, 0, 1) : 1 };
}
export function parsePlace(raw: unknown): SavedPlace | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if ((o.side !== "l" && o.side !== "r") || typeof o.y !== "number" || !Number.isFinite(o.y)) return null;
  const x = typeof o.x === "number" && Number.isFinite(o.x) ? clamp(o.x, 0, 1) : undefined;
  return { side: o.side, y: clamp(o.y, 0, 1), ...(x === undefined ? {} : { x }) };
}
