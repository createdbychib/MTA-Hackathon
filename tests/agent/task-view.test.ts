import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeAgentTask, parseAgentTask, taskLines, statusText, isOpenStatus, isInterrupted, STALL_MS } from "../../src/lib/muyiwa/agent-task.ts";

const id = "11111111-0000-4000-8000-000000000001";
const row = (o: Record<string, unknown> = {}) => ({ task_id: id, kind: "period_compare", status: "retrieving", control: "none", current_step: "overview", plan: [{ id: "overview", tool: "x" }, { id: "overview_compare", tool: "y" }], steps_done: [], seq: 3, updated_at: "2026-12-17T10:00:00Z", ...o });

test("parse: a broadcast payload and a table row are both understood; malformed input is ignored", () => {
  assert.equal(parseAgentTask(row())!.id, id);
  assert.equal(parseAgentTask({ ...row(), task_id: undefined, id })!.id, id);
  assert.equal(parseAgentTask(row({ status: "exploded" })), null);
  assert.equal(parseAgentTask(row({ task_id: "nope" })), null);
  assert.equal(parseAgentTask(null), null);
  assert.equal(parseAgentTask(row({ seq: "3" })), null);
  assert.deepEqual(parseAgentTask(row({ plan: "x" }))!.plan, []);
});

test("merge: older or repeated deliveries never replace newer state", () => {
  const a = parseAgentTask(row({ seq: 5, status: "executing" }));
  assert.equal(mergeAgentTask(a, parseAgentTask(row({ seq: 4, status: "planning" })))!.status, "executing");
  assert.equal(mergeAgentTask(a, parseAgentTask(row({ seq: 5 })))!.seq, 5);
  assert.equal(mergeAgentTask(a, parseAgentTask(row({ seq: 6, status: "completed" })))!.status, "completed");
  assert.equal(mergeAgentTask(null, a), a);
  assert.equal(mergeAgentTask(a, null), a);
});

test("merge: an open task is not displaced by a different, finished one", () => {
  const open = parseAgentTask(row({ seq: 2 }));
  const other = parseAgentTask(row({ task_id: "22222222-0000-4000-8000-000000000002", status: "completed", seq: 9, updated_at: "2026-12-17T11:00:00Z" }));
  assert.equal(mergeAgentTask(open, other)!.id, id);
  assert.equal(mergeAgentTask(other, open)!.id, id);
});

test("lines come from the database's plan and finished steps, nothing else", () => {
  const t = parseAgentTask(row({ steps_done: [{ id: "overview", ok: true }], current_step: "overview_compare" }))!;
  assert.deepEqual(taskLines(t, "en").map((l) => [l.id, l.state]), [["overview", "done"], ["overview_compare", "current"]]);
  const paused = parseAgentTask(row({ status: "paused", steps_done: [{ id: "overview" }], current_step: "overview_compare" }))!;
  assert.deepEqual(taskLines(paused, "en").map((l) => l.state), ["done", "waiting"], "a paused task shows no step as running");
  assert.equal(taskLines(parseAgentTask(row({ plan: [{ id: "mystery" }] }))!, "en")[0].label, "Working on a step", "an unknown step id is never shown raw");
});

test("status text is honest about a stop that has been requested but not yet applied", () => {
  assert.match(statusText(parseAgentTask(row({ control: "pause" }))!, "en"), /Pausing at the next step/);
  assert.match(statusText(parseAgentTask(row({ control: "cancel" }))!, "en"), /Stopping at the next step/);
  assert.match(statusText(parseAgentTask(row({ status: "paused" }))!, "en"), /records are unchanged/);
  assert.equal(isOpenStatus("paused"), true);
  assert.equal(isOpenStatus("cancelled"), false);
});

import { openInAnalyticsHref, parseOpenParams } from "../../src/lib/analytics/open-link.ts";

test("open-in-analytics link carries only a view and dates and round-trips", () => {
  const href = openInAnalyticsHref({ view: "trend", period: { from: "2026-12-01", to: "2026-12-17" }, compare: { from: "2026-11-14", to: "2026-11-30" } });
  assert.doesNotMatch(href, /kobo|amount|naira/);
  const q = Object.fromEntries(new URL(href, "http://x").searchParams);
  const r = parseOpenParams(q);
  assert.equal(r.tab, "trend");
  assert.deepEqual(r.state.period, { type: "fixed", from: "2026-12-01", to: "2026-12-17" });
  assert.equal(r.state.compare, "previous_period");
});

test("open-in-analytics parsing rejects bad input and falls back to defaults", () => {
  assert.equal(parseOpenParams({ tab: "<script>", from: "x", to: "y" }).tab, "overview");
  assert.equal(parseOpenParams({ from: "2026-02-30", to: "2026-03-01" }).state.period.type, "rolling");
  assert.equal(parseOpenParams({ from: "2026-12-10", to: "2026-12-01" }).state.period.type, "rolling");
  assert.equal(parseOpenParams({ from: "2020-01-01", to: "2026-12-01" }).state.period.type, "rolling");
  assert.equal(parseOpenParams({ tab: ["products", "x"] }).tab, "products");
});

import { stageLabel } from "../../src/lib/muyiwa/tasks.ts";

test("every progress line the analysis emits has its own wording in all three languages", () => {
  const details: [string, string][] = [["retrieving_data", "a_plan"], ["preparing_action", "explain"], ...["overview", "overview_compare", "customers", "inventory", "products", "series"].map((s): [string, string] => ["retrieving_data", `a_${s}`])];
  for (const lang of ["en", "pcm", "yo"] as const) {
    for (const [stage, detail] of details) {
      const own = stageLabel({ stage, detail } as never, lang);
      const generic = stageLabel({ stage, detail: null } as never, lang);
      assert.ok(own && own !== stage, `${stage}:${detail} ${lang} has a label`);
      if (detail !== "explain") assert.notEqual(own, generic, `${stage}:${detail} ${lang} is specific`);
    }
  }
});

test("interrupted: an active task that has not moved for longer than the lease is flagged; fresh, paused, queued and finished ones are not", () => {
  const at = Date.parse("2026-12-17T10:00:00Z");
  const t = (o: Record<string, unknown>) => parseAgentTask(row(o))!;
  assert.equal(isInterrupted(t({}), at + STALL_MS - 1000), false, "fresh");
  assert.equal(isInterrupted(t({}), at + STALL_MS + 1000), true, "stale and still 'retrieving'");
  for (const status of ["planning", "executing", "understanding"]) assert.equal(isInterrupted(t({ status }), at + 10 * STALL_MS), true, status);
  for (const status of ["paused", "queued", "awaiting_confirmation", "completed", "failed", "cancelled"]) assert.equal(isInterrupted(t({ status }), at + 10 * STALL_MS), false, status);
  assert.equal(isInterrupted(t({ updated_at: "not a date" }), at + 10 * STALL_MS), false, "unparseable time is never treated as stale");
  assert.equal(isInterrupted(t({ control: "cancel" }), at + STALL_MS + 1000), true, "a pending cancel does not hide an interruption");
});

test("interrupted wording exists in every language and says records are unchanged; unknown step ids never show a raw id", () => {
  const x = parseAgentTask(row({ plan: [{ id: "overview" }, { id: "some_internal_step_id" }] }))!;
  for (const lang of ["en", "pcm", "yo"] as const) {
    assert.ok(statusText(x, lang, true).length > 20);
    assert.ok(!taskLines(x, lang).some((l) => l.label.includes("some_internal_step_id")), lang);
  }
  assert.match(statusText(x, "en", true), /unchanged/);
});
