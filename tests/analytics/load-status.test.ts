import { test } from "node:test";
import assert from "node:assert/strict";
import { combineLoads, type LoadLike } from "../../src/lib/analytics/load-status.ts";

let reloads: string[] = [];
const load = (name: string, o: Partial<LoadLike> = {}): LoadLike => ({
  data: { name }, fresh: true, matches: true, loading: false, error: null, reload: () => reloads.push(name), ...o,
});
const none = (name: string, o: Partial<LoadLike> = {}) => load(name, { data: null, fresh: false, matches: false, ...o });

test("everything loaded and current is ready: no banner, no dimming", () => {
  reloads = [];
  const s = combineLoads([load("ov"), load("series")]);
  assert.equal(s.kind, "ready");
  assert.equal(s.dim, false);
  assert.equal(s.busy, false);
});

test("a tab with nothing to load is ready", () => {
  assert.equal(combineLoads([]).kind, "ready");
});

test("first load: nothing shown yet and something is loading -> loading", () => {
  const s = combineLoads([none("ov", { loading: true })]);
  assert.equal(s.kind, "loading");
  assert.equal(s.busy, true);
});

test("a SECONDARY load still running is reported even when the first is done (a blank trend tab was possible before)", () => {
  const s = combineLoads([load("ov"), none("series", { loading: true })]);
  assert.equal(s.kind, "loading");
});

test("new filters while figures are shown: the old figures are dimmed and marked as updating", () => {
  const s = combineLoads([load("ov", { fresh: false, matches: false, loading: true })]);
  assert.equal(s.kind, "updating");
  assert.equal(s.dim, true);
  assert.equal(s.busy, true);
});

test("a failed first load with nothing to show is an error with the friendly message, and retry reloads it", () => {
  reloads = [];
  const s = combineLoads([none("ov", { error: "We couldn't load this right now. Please try again." })]);
  assert.equal(s.kind, "error");
  assert.ok(s.kind === "error" && s.partial === false);
  assert.ok(s.kind === "error" && /couldn't load/.test(s.message));
  s.retry();
  assert.deepEqual(reloads, ["ov"]);
});

test("a failed refresh of the same filters keeps the last figures and says they may be out of date", () => {
  const s = combineLoads([load("ov", { fresh: false, matches: true, error: "x" })]);
  assert.equal(s.kind, "stale_error");
  assert.ok(s.kind === "stale_error" && s.reason === "refresh");
  assert.equal(s.dim, false, "stale figures are not dimmed: the warning already says so");
});

test("a failed load for NEW filters says the figures shown are for the previous choice, not merely out of date", () => {
  const s = combineLoads([load("ov", { fresh: false, matches: false, error: "x" })]);
  assert.equal(s.kind, "stale_error");
  assert.ok(s.kind === "stale_error" && s.reason === "other_filters");
});

test("a failed SECONDARY load is reported as a partial error (a missing chart or comparison is never silent)", () => {
  reloads = [];
  const s = combineLoads([load("ov"), none("series", { error: "boom" }), none("cmp", { error: "boom2" })]);
  assert.equal(s.kind, "error");
  assert.ok(s.kind === "error" && s.partial === true, "the parts that did load are still shown");
  assert.ok(s.kind === "error" && s.message === "boom");
  s.retry();
  assert.deepEqual(reloads, ["series", "cmp"], "retry reloads every failed part and nothing else");
});

test("an error with no data anywhere is not partial", () => {
  const s = combineLoads([none("a", { error: "e" }), none("b", { loading: true })]);
  assert.ok(s.kind === "error" && s.partial === false);
});

test("a failure outranks a load still in progress elsewhere", () => {
  assert.equal(combineLoads([none("a", { error: "e" }), none("b", { loading: true })]).kind, "error");
});

test("recovery: once the failed load succeeds the status returns to ready", () => {
  const failed = combineLoads([none("ov", { error: "e" })]);
  assert.equal(failed.kind, "error");
  assert.equal(combineLoads([load("ov")]).kind, "ready");
});
