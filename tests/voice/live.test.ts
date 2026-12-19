import { test } from "node:test";
import assert from "node:assert/strict";
import { LIVE_OFF, liveReducer, micUse, sleepAfterMs, WAKE_ACK_MS, type LiveActivity, type LiveState } from "../../src/lib/voice/live.ts";

const quiet: LiveActivity = { busy: false, awaitingConfirmation: false, speaking: false, userSpeaking: false };
const MIN = 60_000;
const tick = (s: LiveState, now: number, activity: Partial<LiveActivity> = {}, sleepAfter: 2 | 5 | 10 | 15 | "never" = 2) =>
  liveReducer(s, { type: "tick", now, activity: { ...quiet, ...activity }, sleepAfter });

test("start listens; sleeps after the chosen idle time, not before", () => {
  let s = liveReducer(LIVE_OFF, { type: "start", now: 0 });
  assert.equal(s.mode, "listening");
  s = tick(s, 2 * MIN - 1);
  assert.equal(s.mode, "listening");
  s = tick(s, 2 * MIN);
  assert.equal(s.mode, "sleeping");
});

test("each sleep option", () => {
  for (const m of [2, 5, 10, 15] as const) {
    const s = liveReducer(LIVE_OFF, { type: "start", now: 0 });
    assert.equal(tick(s, m * MIN - 1, {}, m).mode, "listening");
    assert.equal(tick(s, m * MIN, {}, m).mode, "sleeping");
  }
  const s = liveReducer(LIVE_OFF, { type: "start", now: 0 });
  assert.equal(tick(s, 24 * 60 * MIN, {}, "never").mode, "listening");
  assert.equal(sleepAfterMs("never"), null);
});

test("never sleeps during a request, a waiting confirmation, speech or the trader talking", () => {
  for (const k of ["busy", "awaitingConfirmation", "speaking", "userSpeaking"] as const) {
    let s = liveReducer(LIVE_OFF, { type: "start", now: 0 });
    s = tick(s, 10 * MIN, { [k]: true });
    assert.equal(s.mode, "listening", k);
    // the idle clock restarts when it ends
    s = tick(s, 11 * MIN);
    assert.equal(s.mode, "listening", `${k}: only 1 min since it ended`);
    s = tick(s, 12 * MIN);
    assert.equal(s.mode, "sleeping", `${k}: 2 min after it ended`);
  }
});

test("activity resets the idle clock", () => {
  let s = liveReducer(LIVE_OFF, { type: "start", now: 0 });
  s = liveReducer(s, { type: "activity", now: 90_000 });
  assert.equal(tick(s, 2 * MIN).mode, "listening");
  assert.equal(tick(s, 90_000 + 2 * MIN).mode, "sleeping");
});

test("wake (phrase or tap) acknowledges, then listens with a fresh idle clock", () => {
  let s = tick(liveReducer(LIVE_OFF, { type: "start", now: 0 }), 2 * MIN);
  assert.equal(s.mode, "sleeping");
  s = liveReducer(s, { type: "wake", now: 200_000, by: "wake_phrase" });
  assert.deepEqual([s.mode, s.wokeBy], ["waking", "wake_phrase"]);
  assert.equal(tick(s, 200_000 + WAKE_ACK_MS - 1).mode, "waking");
  s = tick(s, 200_000 + WAKE_ACK_MS);
  assert.equal(s.mode, "listening");
  assert.equal(tick(s, 200_000 + WAKE_ACK_MS + 2 * MIN - 1).mode, "listening");
});

test("wake is ignored unless sleeping", () => {
  const s = liveReducer(LIVE_OFF, { type: "start", now: 0 });
  assert.equal(liveReducer(s, { type: "wake", now: 1, by: "tap" }), s);
  assert.equal(liveReducer(LIVE_OFF, { type: "wake", now: 1, by: "tap" }), LIVE_OFF);
});

test("sleep on request — refused while a task or confirmation is pending", () => {
  const s = liveReducer(LIVE_OFF, { type: "start", now: 0 });
  assert.equal(liveReducer(s, { type: "sleep", activity: { ...quiet, busy: true } }).mode, "listening");
  assert.equal(liveReducer(s, { type: "sleep", activity: { ...quiet, awaitingConfirmation: true } }).mode, "listening");
  assert.equal(liveReducer(s, { type: "sleep", activity: quiet }).mode, "sleeping");
});

test("pause / resume / end", () => {
  let s = liveReducer(LIVE_OFF, { type: "start", now: 0 });
  s = liveReducer(s, { type: "pause" });
  assert.equal(s.mode, "paused");
  assert.equal(tick(s, 60 * MIN).mode, "paused", "paused never sleeps or wakes by itself");
  assert.equal(liveReducer(s, { type: "wake", now: 5, by: "wake_phrase" }).mode, "paused");
  s = liveReducer(s, { type: "resume", now: 100 });
  assert.deepEqual([s.mode, s.idleSince], ["listening", 100]);
  assert.equal(liveReducer(s, { type: "end" }), LIVE_OFF);
  assert.equal(liveReducer(LIVE_OFF, { type: "pause" }), LIVE_OFF);
});

test("the microphone is only ever used for the wake phrase while sleeping, and only if enrolled", () => {
  assert.equal(micUse("listening", false), "conversation");
  assert.equal(micUse("sleeping", true), "wake_only");
  assert.equal(micUse("sleeping", false), "off");
  for (const m of ["off", "paused", "waking"] as const) assert.equal(micUse(m, true), "off");
});
