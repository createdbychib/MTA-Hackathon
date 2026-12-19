// Scores a REAL-WORLD wake-phrase test session sheet (CSV filled in by hand while testing on actual devices).
//   node --experimental-strip-types scripts/wake-protocol.ts results.csv
// It computes numbers and refuses to call anything "validated" without enough real trials.
// Protocol: docs/WAKE_EVALUATION.md. This script never invents or simulates trials.
import { readFileSync } from "node:fs";

export type Trial = {
  device: string; browser: string; environment: string; speaker: string;
  kind: "positive" | "request" | "negative" | "similar_name";
  /** positive/request/similar_name: one attempt per row. negative: minutes of that kind of audio heard, in `minutes`. */
  woke: boolean; minutes: number; request_correct: boolean | null;
};

/** Wilson score interval (95%) for a proportion. */
export function wilson(k: number, n: number): { p: number; lo: number; hi: number } {
  if (n === 0) return { p: NaN, lo: NaN, hi: NaN };
  const z = 1.96, p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { p, lo: Math.max(0, c - h), hi: Math.min(1, c + h) };
}

/** Upper 95% bound for events per hour when `events` were seen in `hours` (rule of three when zero). */
export function ratePerHourUpper(events: number, hours: number): number {
  if (hours <= 0) return NaN;
  return events === 0 ? 3 / hours : (events + 1.92 * Math.sqrt(events + 1) + 1.92 * 1.92 / 2) / hours;
}

export const MIN = { positives: 30, requests: 30, negativeHours: 10, speakers: 3, devices: 2 };

export type Report = {
  trials: number; speakers: number; devices: number;
  missRate: ReturnType<typeof wilson>; requestMissRate: ReturnType<typeof wilson>; requestUnderstood: ReturnType<typeof wilson>;
  falseAcceptsPerHour: { events: number; hours: number; upper95: number }; similarNameAccepts: ReturnType<typeof wilson>;
  verdict: "insufficient_data" | "measured"; gaps: string[];
};

export function score(trials: Trial[]): Report {
  const pos = trials.filter((t) => t.kind === "positive");
  const req = trials.filter((t) => t.kind === "request");
  const neg = trials.filter((t) => t.kind === "negative");
  const sim = trials.filter((t) => t.kind === "similar_name");
  const hours = neg.reduce((s, t) => s + t.minutes, 0) / 60;
  const fa = neg.filter((t) => t.woke).length;
  const speakers = new Set(trials.map((t) => t.speaker)).size;
  const devices = new Set(trials.map((t) => `${t.device}|${t.browser}`)).size;
  const gaps: string[] = [];
  if (pos.length < MIN.positives) gaps.push(`need ≥${MIN.positives} wake-phrase attempts (have ${pos.length})`);
  if (req.length < MIN.requests) gaps.push(`need ≥${MIN.requests} phrase-plus-request attempts (have ${req.length})`);
  if (hours < MIN.negativeHours) gaps.push(`need ≥${MIN.negativeHours} h of non-wake audio (have ${hours.toFixed(1)} h)`);
  if (speakers < MIN.speakers) gaps.push(`need ≥${MIN.speakers} different speakers (have ${speakers})`);
  if (devices < MIN.devices) gaps.push(`need ≥${MIN.devices} device/browser combinations (have ${devices})`);
  const reqWithAnswer = req.filter((t) => t.woke && t.request_correct !== null);
  return {
    trials: trials.length, speakers, devices,
    missRate: wilson(pos.filter((t) => !t.woke).length, pos.length),
    requestMissRate: wilson(req.filter((t) => !t.woke).length, req.length),
    requestUnderstood: wilson(reqWithAnswer.filter((t) => t.request_correct).length, reqWithAnswer.length),
    falseAcceptsPerHour: { events: fa, hours, upper95: ratePerHourUpper(fa, hours) },
    similarNameAccepts: wilson(sim.filter((t) => t.woke).length, sim.length),
    verdict: gaps.length ? "insufficient_data" : "measured", gaps,
  };
}

export function parseCsv(text: string): Trial[] {
  const [head, ...rows] = text.trim().split(/\r?\n/);
  const cols = head.split(",").map((c) => c.trim());
  const need = ["device", "browser", "environment", "speaker", "kind", "woke", "minutes", "request_correct"];
  for (const n of need) if (!cols.includes(n)) throw new Error(`missing column: ${n}`);
  return rows.filter((r) => r.trim()).map((r, i) => {
    const v = r.split(",").map((x) => x.trim());
    const g = (k: string) => v[cols.indexOf(k)] ?? "";
    const kind = g("kind");
    if (!["positive", "request", "negative", "similar_name"].includes(kind)) throw new Error(`row ${i + 2}: unknown kind "${kind}"`);
    const yn = (x: string, k: string) => { if (x === "yes") return true; if (x === "no") return false; throw new Error(`row ${i + 2}: ${k} must be yes or no`); };
    return { device: g("device"), browser: g("browser"), environment: g("environment"), speaker: g("speaker"), kind: kind as Trial["kind"], woke: yn(g("woke"), "woke"), minutes: Number(g("minutes") || 0), request_correct: g("request_correct") === "" ? null : yn(g("request_correct"), "request_correct") };
  });
}

const pct = (x: { p: number; lo: number; hi: number }) => (Number.isNaN(x.p) ? "n/a" : `${(x.p * 100).toFixed(1)}% (95% CI ${(x.lo * 100).toFixed(1)}–${(x.hi * 100).toFixed(1)}%)`);

if (process.argv[1]?.endsWith("wake-protocol.ts") && process.argv[2]) {
  const r = score(parseCsv(readFileSync(process.argv[2], "utf8")));
  console.log(`Trials: ${r.trials} · speakers: ${r.speakers} · device/browser combos: ${r.devices}`);
  console.log(`Wake phrase missed:            ${pct(r.missRate)}`);
  console.log(`Phrase + request, not woken:   ${pct(r.requestMissRate)}`);
  console.log(`Request understood after wake: ${pct(r.requestUnderstood)}`);
  console.log(`False wakes: ${r.falseAcceptsPerHour.events} in ${r.falseAcceptsPerHour.hours.toFixed(1)} h → upper 95% bound ${r.falseAcceptsPerHour.upper95.toFixed(2)}/hour`);
  console.log(`Similar names accepted:        ${pct(r.similarNameAccepts)}`);
  if (r.verdict === "insufficient_data") {
    console.log("\nNOT ENOUGH REAL DATA to say anything about reliability:\n- " + r.gaps.join("\n- "));
    process.exitCode = 2;
  }
}
