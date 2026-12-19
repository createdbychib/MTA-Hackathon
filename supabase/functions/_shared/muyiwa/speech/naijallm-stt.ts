// NaijaLLM speech-to-text adapter, written against https://asr.naijallm.com/llms.txt
// (read 2026-12-17). Only documented fields are used:
//   POST https://asr.naijallm.com/v1/audio/transcriptions   (multipart/form-data)
//     file      – required audio file (WAV, MP3, M4A, FLAC, OGG, WebM; ≤ 25 MB, ≤ 5 min)
//     language  – required: en | yo | ig | ha   (no automatic language detection; no Pidgin)
//     model, response_format – optional; left at their documented defaults (ncair-asr, json)
//   200 JSON: { text, language, duration, model, attribution }  — only `text` is used
//   errors:   { error: { type, message, code, param, request_id } }, header X-Request-Id
//   auth:     Authorization: Bearer ${NAIJA_ASR_KEY}
//   limits per key: 10 req/min (all endpoints), 1,000 req/day, 120 STT audio minutes/day
//
// Deliberate deviation: the docs advise a client timeout of at least 300 s
// because a cold start can take a minute or two. A trader cannot wait that long
// for one voice turn, so this adapter gives up after NAIJA_ASR_TIMEOUT_SECONDS
// (default 20) and the router keeps Gemini's transcript. One request, no retry.
import { assertNaijaCode, type NaijaCode } from "./language-registry.ts";
import type { RecordedAudio, SttProvider, SttResult } from "./types.ts";

export const NAIJA_ASR_BASE_URL = "https://asr.naijallm.com/v1";

/** Required on any output transcribed by NaijaLLM (documented terms of use). */
export const NAIJA_ATTRIBUTION =
  "Powered by NCAIR / N-ATLaS ASR models: Awarri Technologies in an initiative of the Federal Ministry of Communications, Innovation and Digital Economy.";

/** Our normalised recording types → the documented formats (file extension). AAC/ADTS is not listed, so it is not sent. */
const EXTENSIONS: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/m4a": "m4a" };
export const NAIJA_DEFAULT_FORMATS = Object.keys(EXTENSIONS);
export const NAIJA_MAX_BYTES = 25 * 1024 * 1024;
export const NAIJA_MAX_SECONDS = 300;

/**
 * Best-effort per-instance request budget. Edge Function instances do not share
 * memory, so this only smooths bursts; the key's real limits are enforced by
 * NaijaLLM (429), which the router also treats as "keep Gemini's transcript".
 */
export class SpecialistBudget {
  private readonly perMinute: number;
  private stamps: number[] = [];
  constructor(perMinute: number) {
    this.perMinute = Math.max(0, Math.floor(perMinute));
  }
  take(now = Date.now()): boolean {
    this.stamps = this.stamps.filter((t) => now - t < 60_000);
    if (this.stamps.length >= this.perMinute) return false;
    this.stamps.push(now);
    return true;
  }
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export class NaijaLlmStt implements SttProvider {
  readonly name = "naijallm";
  private readonly key: string;
  private readonly timeoutMs: number;
  private readonly budget: SpecialistBudget;
  private readonly fetchFn: Fetch;
  private readonly log?: (m: Record<string, unknown>) => void;

  constructor(opts: { key: string; timeoutMs?: number; perMinute?: number; fetchFn?: Fetch; log?: (m: Record<string, unknown>) => void }) {
    this.key = opts.key;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.budget = new SpecialistBudget(opts.perMinute ?? 8); // headroom under the documented 10/min
    this.fetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i));
    this.log = opts.log;
  }

  async transcribe(audio: RecordedAudio, code: NaijaCode): Promise<SttResult> {
    const language = assertNaijaCode(code); // never a model-generated string
    const ext = EXTENSIONS[audio.mimeType];
    if (!ext || audio.bytes.byteLength > NAIJA_MAX_BYTES || audio.durationMs > NAIJA_MAX_SECONDS * 1000) {
      return { ok: false, error: "unsupported_audio" };
    }
    if (!this.budget.take()) return { ok: false, error: "rate_limited", detail: "local_budget" };

    const form = new FormData();
    form.append("file", new Blob([audio.bytes as unknown as BlobPart], { type: audio.mimeType }), `recording.${ext}`);
    form.append("language", language);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const t0 = Date.now();
    try {
      const res = await this.fetchFn(`${NAIJA_ASR_BASE_URL}/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.key}` },
        body: form,
        signal: controller.signal,
      });
      const ms = Date.now() - t0;
      const requestId = res.headers.get("x-request-id");
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        /* handled below */
      }
      if (!res.ok) {
        const errCode = String((body as { error?: { code?: unknown } } | null)?.error?.code ?? "");
        // Diagnostics only: status, documented error code and request id. Never the key or any text.
        this.log?.({ evt: "naijallm_error", status: res.status, code: errCode.slice(0, 40), request_id: requestId, ms });
        if (res.status === 429) return { ok: false, error: "rate_limited", detail: errCode };
        if (res.status === 415 || res.status === 413) return { ok: false, error: "unsupported_audio", detail: errCode };
        if (res.status === 422 && errCode === "no_speech") return { ok: true, text: "", ms }; // router: "specialist_empty"
        if (res.status === 401) return { ok: false, error: "not_configured", detail: errCode };
        return { ok: false, error: "unavailable", detail: `status_${res.status}` };
      }
      const text = (body as { text?: unknown } | null)?.text;
      if (typeof text !== "string") return { ok: false, error: "malformed" };
      return { ok: true, text, ms };
    } catch (e) {
      if (controller.signal.aborted) return { ok: false, error: "timeout" };
      return { ok: false, error: "unavailable", detail: e instanceof Error ? e.name : "unknown" };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The configured specialist, or null when NAIJA_ASR_KEY is not set (routing then keeps Gemini). */
export function createSpecialistStt(get: (name: string) => string | undefined, log?: (m: Record<string, unknown>) => void): SttProvider | null {
  const key = get("NAIJA_ASR_KEY");
  if (!key) return null;
  const secs = Number(get("NAIJA_ASR_TIMEOUT_SECONDS") ?? "");
  const perMin = Number(get("NAIJA_ASR_PER_MINUTE") ?? "");
  return new NaijaLlmStt({
    key,
    timeoutMs: Number.isFinite(secs) && secs > 0 ? Math.min(secs, 120) * 1000 : undefined,
    perMinute: Number.isFinite(perMin) && perMin > 0 ? Math.min(perMin, 10) : undefined,
    log,
  });
}
