// Pure helpers for scripts/tts-diagnose.ts. No network, no secrets: unit-tested offline.

/** Removes the API key and any key-shaped token from text that may be printed or logged. */
export function sanitize(text: string, key?: string): string {
  let out = String(text ?? "");
  if (key) out = out.split(key).join("[key]");
  out = out.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[key]").replace(/([?&]key=)[^&\s"']+/gi, "$1[key]");
  return out;
}

/** Replaces large base64 payloads with their length so a response can be printed safely. */
export function summarizeJson(value: unknown, depth = 0): unknown {
  if (depth > 8) return "…";
  if (typeof value === "string") return value.length > 200 && /^[A-Za-z0-9+/=_-]+$/.test(value.slice(0, 200)) ? `[base64 ${value.length} chars]` : value.length > 400 ? value.slice(0, 400) + "…" : value;
  if (Array.isArray(value)) return value.slice(0, 8).map((v) => summarizeJson(v, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, summarizeJson(v, depth + 1)]));
  return value;
}

export type WavInfo = { ok: true; channels: number; sampleRate: number; bits: number; seconds: number; peak: number; silent: boolean } | { ok: false; reason: string };

/** Parses a 16-bit PCM WAV and reports duration and peak level, so "audio came back" also means "audio is not silence". */
export function inspectWav(bytes: Uint8Array): WavInfo {
  if (bytes.byteLength < 44) return { ok: false, reason: `too short (${bytes.byteLength} bytes)` };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return { ok: false, reason: "no RIFF/WAVE header" };
  let o = 12, channels = 0, sampleRate = 0, bits = 0, format = 0;
  while (o + 8 <= bytes.byteLength) {
    const id = tag(o);
    const size = v.getUint32(o + 4, true);
    if (id === "fmt ") { format = v.getUint16(o + 8, true); channels = v.getUint16(o + 10, true); sampleRate = v.getUint32(o + 12, true); bits = v.getUint16(o + 22, true); }
    if (id === "data") {
      if (format !== 1 || bits !== 16 || !channels || !sampleRate) return { ok: false, reason: `unsupported format (tag ${format}, ${bits}-bit)` };
      const len = Math.min(size, bytes.byteLength - (o + 8));
      let peak = 0;
      for (let i = 0; i + 1 < len; i += 2) peak = Math.max(peak, Math.abs(v.getInt16(o + 8 + i, true)));
      return { ok: true, channels, sampleRate, bits, seconds: len / 2 / channels / sampleRate, peak, silent: peak < 200 };
    }
    o += 8 + size + (size % 2);
  }
  return { ok: false, reason: "no data chunk" };
}

export type ProbeResult = {
  id: string;
  label: string;
  status: number | null; // HTTP status, null when the request never completed
  ms: number;
  verdict: "audio" | "no_audio" | "http_error" | "exception";
  detail?: string; // sanitized
  audioMime?: string;
  audioBytes?: number;
  wav?: WavInfo;
  retryAfter?: string; // from RetryInfo or the Retry-After header, as returned by Google
  quota?: string[]; // QuotaFailure violation ids, as returned by Google
};

/** Pulls retry and quota hints out of a Google error body (google.rpc.Status details). */
export function errorHints(body: unknown): { message?: string; status?: string; retryDelay?: string; quota: string[] } {
  const err = (body as { error?: { message?: string; status?: string; details?: Array<Record<string, unknown>> } })?.error;
  const quota: string[] = [];
  let retryDelay: string | undefined;
  for (const d of err?.details ?? []) {
    const type = String(d["@type"] ?? "");
    if (type.endsWith("RetryInfo") && typeof d.retryDelay === "string") retryDelay = d.retryDelay;
    if (type.endsWith("QuotaFailure")) for (const x of (d.violations as Array<Record<string, string>> | undefined) ?? []) quota.push(`${x.quotaMetric ?? x.subject ?? "?"}${x.quotaId ? ` (${x.quotaId})` : ""}`);
  }
  return { message: err?.message, status: err?.status, retryDelay, quota };
}

/** Plain-language reading of a set of probe results. It states what the evidence shows and what it does not. */
export function interpret(results: ProbeResult[]): string[] {
  const by = Object.fromEntries(results.map((r) => [r.id, r]));
  const lines: string[] = [];
  const ok = (id: string) => by[id]?.verdict === "audio" && by[id]?.wav?.ok !== false;
  if (by.models && by.models.verdict !== "audio" && by.models.status !== 200) lines.push(`Model listing failed (HTTP ${by.models.status ?? "none"}): the key, project or network is the first suspect, before any request shape.`);
  if (ok("rest_gc_style") || ok("rest_gc_plain")) lines.push("generateContent works over raw REST for this key and model: the endpoint and model are fine.");
  if (!ok("rest_gc_style") && !ok("rest_gc_plain") && (ok("rest_interactions") || ok("sdk_interactions"))) lines.push("generateContent fails but the Interactions API works: the request shape (generateContent) is the cause. Switching the adapter to Interactions is justified by this evidence.");
  if (!ok("rest_gc_style") && !ok("rest_gc_plain") && !ok("rest_interactions") && !ok("sdk_interactions")) lines.push("No probe produced audio. Read each probe's error text: model name, key permissions, region or quota are the likely causes, not the request shape.");
  if (ok("rest_gc_plain") && !ok("rest_gc_style")) lines.push("Plain generateContent works but the version with part-level speechMetadata does not: only the style field is the problem.");
  if (ok("rest_gc_style") && !ok("sdk_adapter")) lines.push("Raw REST works but the app's adapter does not: the defect is in our adapter or SDK use, not in Google's API.");
  if (!ok("rest_gc_style") && !ok("rest_gc_plain") && by.rest_gc_plain?.status === 429) lines.push("HTTP 429 on generateContent: a quota or rate limit, not a shape problem. See the quota ids printed above.");
  for (const r of results) if (r.verdict === "audio" && r.wav && r.wav.ok && r.wav.silent) lines.push(`${r.id}: audio decoded but is silent (peak ${r.wav.peak}); do not call this a success.`);
  return lines;
}
