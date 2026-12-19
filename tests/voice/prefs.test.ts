// Preferences, translations and adaptive endpointing (pure, no browser).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ADAPTIVE_BOUNDS, DEFAULT_PROFILE, MIN_SAMPLES, observeUtterance, parseProfile, silenceMs, withOffset } from "../../src/lib/voice/adaptive.ts";
import { DEFAULT_PREFS, deviceId, fromRow, loadLocal, parsePrefs, saveLocal, toRow, validAssistantName, type KV } from "../../src/lib/prefs/local.ts";
import { missingKeys, STRINGS, translate, UI_LANGUAGES } from "../../src/lib/i18n/strings.ts";
import { barsFromBands, barsFromEnvelope, bandsFromFrequencyData, loudnessEnvelope } from "../../src/lib/voice/eq.ts";

const memKV = (): KV & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) };
};

describe("adaptive endpointing", () => {
  test("nothing changes before enough evidence", () => {
    let p = DEFAULT_PROFILE;
    for (let i = 0; i < MIN_SAMPLES - 1; i++) p = observeUtterance(p, [1500]);
    assert.equal(silenceMs(p), ADAPTIVE_BOUNDS.defaultMs);
    assert.equal(p.adjustments, 0);
  });
  test("a speaker with long mid-sentence pauses gets a longer wait, in bounded steps", () => {
    let p = DEFAULT_PROFILE;
    const seen: number[] = [];
    for (let i = 0; i < 15; i++) {
      p = observeUtterance(p, [600, 1600]);
      seen.push(silenceMs(p));
    }
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i] - seen[i - 1] <= ADAPTIVE_BOUNDS.maxStepMs);
    assert.ok(silenceMs(p) > ADAPTIVE_BOUNDS.defaultMs, String(silenceMs(p)));
    assert.ok(silenceMs(p) <= ADAPTIVE_BOUNDS.maxMs);
    assert.ok(p.adjustments > 0);
  });
  test("a crisp speaker gets a shorter wait, never below the floor", () => {
    let p = DEFAULT_PROFILE;
    for (let i = 0; i < 40; i++) p = observeUtterance(p, [300]);
    assert.ok(silenceMs(p) < ADAPTIVE_BOUNDS.defaultMs);
    assert.equal(silenceMs(p), ADAPTIVE_BOUNDS.minMs);
  });
  test("utterances without pauses and junk values teach nothing", () => {
    assert.equal(observeUtterance(DEFAULT_PROFILE, []), DEFAULT_PROFILE);
    assert.equal(observeUtterance(DEFAULT_PROFILE, [NaN, -5, 100, 99_999]), DEFAULT_PROFILE);
  });
  test("manual offset and untrusted stored profiles are clamped", () => {
    assert.equal(silenceMs(withOffset(DEFAULT_PROFILE, 99_999)), Math.min(ADAPTIVE_BOUNDS.maxMs, ADAPTIVE_BOUNDS.defaultMs + ADAPTIVE_BOUNDS.maxOffset));
    const bad = parseProfile({ samples: -3, learnedMs: 1, offsetMs: "x", pauseEwmaMs: Infinity });
    assert.deepEqual([bad.samples, bad.learnedMs, bad.offsetMs, bad.pauseEwmaMs], [0, ADAPTIVE_BOUNDS.minMs, 0, null]);
  });
});

describe("preferences storage", () => {
  test("first visit vs returning device", () => {
    const kv = memKV();
    assert.equal(loadLocal(kv).known, false);
    saveLocal(kv, { ...DEFAULT_PREFS, uiLanguage: "yo", onboardingCompleted: true });
    const back = loadLocal(kv);
    assert.deepEqual([back.known, back.prefs.uiLanguage, back.prefs.onboardingCompleted], [true, "yo", true]);
  });
  test("storage blocked or corrupted → defaults, never a crash", () => {
    const broken: KV = { get: () => { throw new Error("blocked"); }, set: () => { throw new Error("blocked"); }, remove: () => {} };
    assert.equal(loadLocal(broken).known, false);
    saveLocal(broken, DEFAULT_PREFS);
    const kv = memKV();
    kv.set("mta.prefs.v1", "{not json");
    assert.deepEqual(loadLocal(kv).prefs, DEFAULT_PREFS);
    assert.equal(loadLocal(null).known, false);
  });
  test("untrusted values are validated field by field", () => {
    const p = parsePrefs({ uiLanguage: "fr", assistantName: "<b>x</b>", replyLanguage: "ig", voiceReplies: "loud", onboardingCompleted: "yes" });
    assert.deepEqual(p, DEFAULT_PREFS);
    assert.equal(validAssistantName("  Ọláolúwa "), "Ọláolúwa");
    assert.equal(validAssistantName("A".repeat(25)), null);
  });
  test("database row round trip (migration 10 column names)", () => {
    const p = { ...DEFAULT_PREFS, uiLanguage: "ha" as const, assistantName: "Adaeze", replyLanguage: "pcm" as const };
    assert.deepEqual(fromRow(toRow(p), DEFAULT_PREFS), p);
    assert.equal(fromRow(null, p), p);
  });
  test("device id is random, stable and never derived from the device", () => {
    const kv = memKV();
    const a = deviceId(kv, () => "12345678-1234-4123-8123-123456789abc");
    const b = deviceId(kv, () => "ffffffff-ffff-4fff-8fff-ffffffffffff");
    assert.equal(a, b);
    assert.equal(deviceId(null, () => "x"), null);
  });
});

describe("interface translations", () => {
  test("English, Pidgin and Yoruba cover every key; Igbo and Hausa fall back to English where missing", () => {
    assert.deepEqual(missingKeys("pcm"), []);
    assert.deepEqual(missingKeys("yo"), []);
    for (const l of UI_LANGUAGES) for (const k of Object.keys(STRINGS) as (keyof typeof STRINGS)[]) assert.ok(translate(l, k).length > 0, `${l}:${k}`);
    const miss = missingKeys("ig")[0];
    assert.equal(translate("ig", miss), translate("en", miss));
  });
  test("the assistant name is interpolated", () => {
    assert.match(translate("en", "settings.replyLanguage", { name: "Adaeze" }), /^Adaeze's/);
  });
});

describe("waveform data is real", () => {
  test("speaking bars come from the audio's loudness at the playback time", () => {
    const env = loudnessEnvelope(new Float32Array(48000).map((_, i) => (i < 24000 ? 0 : Math.sin(i / 5) * 0.5)), 48000);
    assert.ok(barsFromEnvelope(env, 0.1, 15).every((b) => b === 0), "silent first half → flat bars");
    assert.ok(Math.max(...barsFromEnvelope(env, 0.9, 15)) > 0.5, "loud second half → tall bars");
  });
  test("listening bars come from microphone bands, mirrored, low frequencies in the middle", () => {
    const bars = barsFromBands([1, 0, 0, 0], 7);
    assert.equal(bars.length, 7);
    assert.equal(bars[3], 1);
    assert.equal(bars[0], bars[6]);
    const quiet = bandsFromFrequencyData(new Uint8Array(1024).fill(40), 48000, 12);
    assert.ok(quiet.every((v) => v === 0), "the quiet floor draws nothing");
  });
});

test("sleep and wake settings: validated, synced; device choices stay on this browser", () => {
  assert.equal(parsePrefs({ sleepAfter: 10 }).sleepAfter, 10);
  assert.equal(parsePrefs({ sleepAfter: "15" }).sleepAfter, 15);
  assert.equal(parsePrefs({ sleepAfter: "never" }).sleepAfter, "never");
  assert.equal(parsePrefs({ sleepAfter: 3 }).sleepAfter, 5, "only offered values");
  assert.equal(parsePrefs({ wakeSensitivity: "relaxed" }).wakeSensitivity, "relaxed");
  assert.equal(parsePrefs({ wakeSensitivity: "max" }).wakeSensitivity, "balanced");
  assert.equal(parsePrefs({ micDeviceId: "abc123DEF+/=" }).micDeviceId, "abc123DEF+/=");
  assert.equal(parsePrefs({ micDeviceId: "<script>" }).micDeviceId, null);
  assert.equal(parsePrefs({ micDeviceId: "x".repeat(200) }).micDeviceId, null);
  const p = parsePrefs({ sleepAfter: 2, wakeSensitivity: "strict", micDeviceId: "mic1", speakerDeviceId: "spk1" });
  const row = toRow(p);
  assert.equal(row.sleep_after, "2");
  assert.equal(row.wake_sensitivity, "strict");
  assert.ok(!("mic_device_id" in row) && !JSON.stringify(row).includes("mic1"), "device ids are never sent to the account");
  const back = fromRow({ sleep_after: "never", wake_sensitivity: "relaxed" }, p);
  assert.deepEqual([back.sleepAfter, back.wakeSensitivity, back.micDeviceId, back.speakerDeviceId], ["never", "relaxed", "mic1", "spk1"]);
});
