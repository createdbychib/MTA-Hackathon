import { test } from "node:test";
import assert from "node:assert/strict";
import { matchScore, parseScreenCommand } from "../../src/lib/agent/screen-commands.ts";

test("scroll commands in plain words", () => {
  assert.deepEqual(parseScreenCommand("Scroll down."), { kind: "scroll", dir: "down" });
  assert.deepEqual(parseScreenCommand("Muyiwa, can you scroll up please"), { kind: "scroll", dir: "up" });
  assert.deepEqual(parseScreenCommand("go to the top"), { kind: "scroll", dir: "top" });
  assert.deepEqual(parseScreenCommand("scroll to the bottom of the page"), { kind: "scroll", dir: "bottom" });
  assert.deepEqual(parseScreenCommand("show me more"), { kind: "scroll", dir: "down" });
});
test("tap, point, type and back", () => {
  assert.deepEqual(parseScreenCommand("Open the first sale"), { kind: "tap", target: "", ordinal: 1 });
  assert.deepEqual(parseScreenCommand("tap on Expenses tab"), { kind: "tap", target: "expenses" });
  assert.deepEqual(parseScreenCommand("Open Juwon"), { kind: "tap", target: "juwon" });
  assert.deepEqual(parseScreenCommand("where is the record sale button"), { kind: "point", target: "record sale" });
  assert.deepEqual(parseScreenCommand("Search for Daniel"), { kind: "type", text: "daniel", field: "search" });
  assert.deepEqual(parseScreenCommand("go back"), { kind: "back" });
});
test("business requests are not screen commands", () => {
  for (const s of ["Juwon paid 5000", "How did yesterday go?", "Who owes me money?", "Sold 3 bags of rice to Mama Tunde", "Remove my last expense"])
    assert.equal(parseScreenCommand(s), null, s);
});
test("matching labels", () => {
  assert.ok(matchScore("Record sale", "record sale") >= 80);
  assert.ok(matchScore("S-000075 Part-paid Mama Tunde 18 Dec 2026", "mama tunde") >= 40);
  assert.equal(matchScore("Summary", "juwon"), 0);
});
test("data requests are pulled into the bubble", () => {
  assert.deepEqual(parseScreenCommand("Open records"), { kind: "peek", topic: "records" });
  assert.deepEqual(parseScreenCommand("show me my stock"), { kind: "peek", topic: "stock" });
  assert.deepEqual(parseScreenCommand("pull up my debtors"), { kind: "peek", topic: "debts" });
  assert.deepEqual(parseScreenCommand("Open the expenses tab"), { kind: "peek", topic: "expenses" });
});
