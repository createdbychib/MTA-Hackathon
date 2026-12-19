import test from "node:test";
import assert from "node:assert/strict";
import { renderCue } from "../../src/lib/audio/cues.ts";
import { stockOutlook } from "../../src/lib/analytics/stock-outlook.ts";
import { parsePrefs, DEFAULT_PREFS } from "../../src/lib/prefs/local.ts";

test("sound cues start and end at silence (no click), stay well below full scale, and differ from each other", () => {
  const cues = (["ready", "saved", "problem"] as const).map((k) => renderCue(k));
  for (const c of cues) {
    assert.equal(c[0], 0);
    assert.ok(Math.abs(c[c.length - 1]) <= 2);
    assert.ok(Math.max(...c.map(Math.abs)) < 0.34 * 32767, "peak under about a third of full scale");
    assert.ok(c.length / 24_000 < 0.35, "short");
  }
  assert.notDeepEqual([...cues[0]].slice(0, 400), [...cues[2]].slice(0, 400));
  assert.ok(Math.max(...cues[1].map(Math.abs)) > 1000, "audible");
});

test("stock outlook says 'not enough data' instead of inventing a date", () => {
  assert.equal(stockOutlook({ stock: null, status: "unknown", days_of_cover: null, sold_last_30_days: 0 }, "2026-12-18").stockoutDate, null);
  const few = stockOutlook({ stock: 3, status: "low", days_of_cover: 60, sold_last_30_days: 1 }, "2026-12-18");
  assert.match(few.text, /Not enough sales/);
  assert.equal(few.stockoutDate, null);
  const ok = stockOutlook({ stock: 3, status: "low", days_of_cover: 15, sold_last_30_days: 6 }, "2026-12-18");
  assert.match(ok.text, /About 15 days/);
  assert.equal(ok.stockoutDate, "2027-01-02");
  assert.equal(stockOutlook({ stock: 0, status: "out", days_of_cover: null, sold_last_30_days: 5 }, "2026-12-18").tone, "bad");
});

test("device preferences for mode, cues and interpreter are validated, and never carry access rights", () => {
  const p = parsePrefs({ interactionMode: "text", cueVolume: 7, cuesEnabled: "yes", interpreterDirection: "yo_en", isAdmin: true });
  assert.equal(p.interactionMode, "text");
  assert.equal(p.cueVolume, DEFAULT_PREFS.cueVolume, "out-of-range volume is ignored");
  assert.equal(p.cuesEnabled, DEFAULT_PREFS.cuesEnabled);
  assert.equal(p.interpreterDirection, "yo_en");
  assert.equal("isAdmin" in p, false);
  assert.equal(parsePrefs({ interactionMode: "root" }).interactionMode, "voice");
});
