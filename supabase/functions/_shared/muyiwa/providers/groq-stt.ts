// Groq Whisper transcription: a backup "ears" for a voice turn when Gemini's audio
// understanding is unavailable (timeout, 429, 5xx, open circuit).
//   POST https://api.groq.com/openai/v1/audio/transcriptions  (multipart: file, model, language?, response_format)
//   models: whisper-large-v3, whisper-large-v3-turbo (Groq API reference, read 2026-12-18)
// Whisper has no Nigerian Pidgin code and its Yoruba is weak, so this path is a
// fallback only: its transcript always goes through the normal text understanding
// and every financial action still needs the trader's explicit confirmation.
import { classifyHttp } from "./contracts.ts";
import { GROQ_BASE_URL } from "./openai-compatible.ts";
import type { Attempt } from "./retry.ts";

const EXT: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/m4a": "m4a", "audio/mp4": "m4a", "audio/wav": "wav", "audio/mpeg": "mp3", "audio/aac": "m4a" };

export class GroqWhisper {
  constructor(
    private readonly apiKey: string | undefined,
    readonly model = "whisper-large-v3-turbo",
    private readonly timeoutMs = 15_000,
    private readonly f: typeof fetch = fetch,
  ) {}

  get configured(): boolean {
    return Boolean(this.apiKey);
  }

  /** `language` is an ISO-639-1 hint ("en", "yo", "ha"); omitted for Pidgin/mixed (Whisper has no Pidgin code). */
  async transcribe(audio: { bytes: Uint8Array; mimeType: string }, language: string | null, signal?: AbortSignal): Promise<Attempt<{ text: string }>> {
    if (!this.apiKey) return { ok: false, error: { kind: "not_configured" } };
    const ext = EXT[audio.mimeType.split(";")[0].trim().toLowerCase()];
    if (!ext) return { ok: false, error: { kind: "bad_request", detail: "format" } };
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
    const onCancel = () => timeout.abort();
    signal?.addEventListener("abort", onCancel, { once: true });
    try {
      const form = new FormData();
      form.set("file", new Blob([audio.bytes as BlobPart], { type: audio.mimeType }), `turn.${ext}`);
      form.set("model", this.model);
      form.set("response_format", "json");
      form.set("temperature", "0");
      if (language) form.set("language", language);
      const res = await this.f(`${GROQ_BASE_URL}/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.apiKey}` },
        body: form,
        signal: timeout.signal,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, error: classifyHttp(res.status, res.headers.get("retry-after")) };
      }
      const j = (await res.json().catch(() => null)) as { text?: string } | null;
      const text = (j?.text ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 1000);
      return { ok: true, value: { text } };
    } catch {
      if (signal?.aborted) return { ok: false, error: { kind: "cancelled" } };
      if (timeout.signal.aborted) return { ok: false, error: { kind: "timeout" } };
      return { ok: false, error: { kind: "network" } };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onCancel);
    }
  }
}
