import { test } from "node:test";
import assert from "node:assert/strict";
import { autoBucket, compareRange, describePeriod, lagosToday, resolvePeriod, safeBucket } from "../../src/lib/analytics/ranges.ts";
import { csvCell, nairaCell, toCsv } from "../../src/lib/analytics/csv.ts";
import { DEFAULT_STATE, fromDefinition, toDefinition } from "../../src/lib/analytics/definition.ts";

const TODAY = "2026-12-17"; // a Thursday

test("periods resolve exactly as the database does (same examples as the pgTAP tests)", () => {
  assert.deepEqual(resolvePeriod({ type: "rolling", days: 7 }, TODAY), { from: "2026-12-11", to: TODAY });
  assert.deepEqual(resolvePeriod({ type: "calendar", unit: "month", offset: 1 }, TODAY), { from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(resolvePeriod({ type: "calendar", unit: "week", offset: 0 }, TODAY), { from: "2026-12-14", to: TODAY });
  assert.deepEqual(resolvePeriod({ type: "calendar", unit: "month", offset: 0 }, TODAY), { from: "2026-12-01", to: TODAY });
  assert.deepEqual(resolvePeriod({ type: "calendar", unit: "week", offset: 1 }, TODAY), { from: "2026-12-07", to: "2026-12-13" });
  assert.deepEqual(resolvePeriod({ type: "fixed", from: "2026-01-01", to: "2026-01-31" }, TODAY), { from: "2026-01-01", to: "2026-01-31" });
  assert.deepEqual(resolvePeriod({ type: "calendar", unit: "month", offset: 12 }, "2026-01-15"), { from: "2025-01-01", to: "2025-01-31" });
});

test("comparison ranges: previous period has the same length and ends the day before", () => {
  assert.deepEqual(compareRange({ from: "2026-12-11", to: "2026-12-17" }, "previous_period"), { from: "2026-12-04", to: "2026-12-10" });
  assert.deepEqual(compareRange({ from: "2026-12-01", to: "2026-12-17" }, "previous_period"), { from: "2026-11-14", to: "2026-11-30" });
  assert.deepEqual(compareRange({ from: "2026-12-01", to: "2026-12-17" }, "last_year"), { from: "2025-12-01", to: "2025-12-17" });
  assert.deepEqual(compareRange({ from: "2028-02-29", to: "2028-03-01" }, "last_year"), { from: "2027-02-28", to: "2027-03-01" });
  assert.equal(compareRange({ from: "2026-12-01", to: "2026-12-17" }, "none"), null);
});

test("buckets: auto picks a readable size and daily is capped", () => {
  assert.equal(autoBucket({ from: "2026-12-01", to: "2026-12-31" }), "day");
  assert.equal(autoBucket({ from: "2026-10-01", to: "2026-12-31" }), "week");
  assert.equal(autoBucket({ from: "2026-01-01", to: "2026-12-31" }), "month");
  assert.equal(safeBucket({ from: "2025-01-01", to: "2026-12-31" }, "day"), "week");
});

test("lagos date near midnight UTC", () => {
  assert.equal(lagosToday(new Date("2026-12-17T23:30:00Z")), "2026-12-18"); // 00:30 in Lagos
  assert.equal(lagosToday(new Date("2026-12-17T22:30:00Z")), "2026-12-17");
});

test("csv: quoting, formula-injection guard and money", () => {
  assert.equal(csvCell('He said "hi", ok'), '"He said ""hi"", ok"');
  assert.equal(csvCell("=HYPERLINK(\"x\")"), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell("-5 bags"), "'-5 bags");
  assert.equal(csvCell("@sum"), "'@sum");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(12), "12");
  assert.equal(nairaCell(12345), "123.45");
  assert.equal(nairaCell(5), "0.05");
  assert.equal(nairaCell(-150), "-1.50");
  assert.equal(nairaCell(null), "");
  assert.equal(toCsv([["a", "b"], [1, null]]), "a,b\r\n1,\r\n");
});

test("definitions round-trip and carry filters, comparison and period", () => {
  const state = { ...DEFAULT_STATE, period: { type: "calendar" as const, unit: "month" as const, offset: 1 }, compare: "last_year" as const, productId: "p1", customerId: null };
  const def = toDefinition(state, "trend", "week");
  assert.equal(def.version, 1);
  assert.deepEqual(def.filters, { product_id: "p1" });
  assert.equal(def.compare, "last_year");
  assert.deepEqual(fromDefinition(def), { ...state, bucket: "week" });
  assert.equal(describePeriod(def.period), "Last month");
  assert.equal(toDefinition(DEFAULT_STATE, "overview", "day").compare, undefined);
});
