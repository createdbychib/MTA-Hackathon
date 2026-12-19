// Offline tests for the TTS diagnostic helpers: the key is never printed, WAV inspection is
// correct, silence is not reported as success, and interpretation follows the evidence only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { errorHints, inspectWav, interpret, sanitize, summarizeJson, type ProbeResult } from "../../scripts/lib/tts-diagnose-lib.ts";
import { pcmToWav } from "../../supabase/functions/_shared/muyiwa/speech.ts";

const tone = (n: number, amp: number) => { const b = new Uint8Array(n * 2); const v = new DataView(b.buffer); for (let i = 0; i < n; i++) v.setInt16(i * 2, Math.round(Math.sin(i / 8) * amp), true); return b; };

test("sanitize removes the key, key-shaped tokens and key= query values", () => {
  const key = "AIzaSyDUMMYDUMMYDUMMYDUMMYDUMMY123456";
  const s = sanitize(`bad ${key} at https://x/?key=abc123&b=1 and AIzaSyOTHEROTHEROTHEROTHEROTHER12345`, key);
  assert.ok(!s.includes("AIza") && !s.includes("abc123"));
  assert.match(s, /\[key\]/);
});

test("summarizeJson hides base64 payloads and truncates", () => {
  const out = JSON.stringify(summarizeJson({ inlineData: { data: "A".repeat(5000) }, note: "x".repeat(900) }));
  assert.ok(out.includes("[base64 5000 chars]"));
  assert.ok(out.length < 1000);
});

test("inspectWav reads a real WAV and detects duration and level", () => {
  const info = inspectWav(pcmToWav(tone(24000, 8000), 24000));
  assert.equal(info.ok, true);
  if (info.ok) { assert.equal(info.sampleRate, 24000); assert.ok(Math.abs(info.seconds - 1) < 0.01); assert.equal(info.silent, false); }
});

test("a silent WAV is reported as silent, not as success", () => {
  const info = inspectWav(pcmToWav(new Uint8Array(48000), 24000));
  assert.ok(info.ok && info.silent);
});

test("inspectWav rejects non-WAV and truncated input", () => {
  assert.equal(inspectWav(new Uint8Array(10)).ok, false);
  assert.equal(inspectWav(new Uint8Array(100)).ok, false);
});

test("errorHints extracts retry delay and quota ids from a Google error body", () => {
  const h = errorHints({ error: { message: "quota", status: "RESOURCE_EXHAUSTED", details: [
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "34s" },
    { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaMetric: "generate_requests_per_model", quotaId: "PerMinute" }] },
  ] } });
  assert.equal(h.retryDelay, "34s");
  assert.deepEqual(h.quota, ["generate_requests_per_model (PerMinute)"]);
});

const r = (id: string, ok: boolean, status = ok ? 200 : 400, silent = false): ProbeResult => ({
  id, label: "", status, ms: 1, verdict: ok ? "audio" : "http_error",
  wav: ok ? { ok: true, channels: 1, sampleRate: 24000, bits: 16, seconds: 1, peak: silent ? 0 : 5000, silent } : undefined,
});

test("interpret blames the request shape only when Interactions works and generateContent does not", () => {
  const lines = interpret([r("rest_gc_style", false), r("rest_gc_plain", false), r("rest_interactions", true)]);
  assert.ok(lines.some((l) => /request shape/.test(l)));
});

test("interpret does NOT blame the shape when every probe fails", () => {
  const lines = interpret([r("rest_gc_style", false, 403), r("rest_gc_plain", false, 403), r("rest_interactions", false, 403), r("sdk_interactions", false, 403)]);
  assert.ok(lines.some((l) => /No probe produced audio/.test(l)));
  assert.ok(!lines.some((l) => /Switching the adapter/.test(l)));
});

test("interpret locates the defect in our adapter when REST works but the adapter fails", () => {
  const lines = interpret([r("rest_gc_style", true), r("sdk_adapter", false)]);
  assert.ok(lines.some((l) => /our adapter or SDK use/.test(l)));
});

test("interpret flags silent audio", () => {
  assert.ok(interpret([r("rest_gc_plain", true, 200, true)]).some((l) => /silent/.test(l)));
});
