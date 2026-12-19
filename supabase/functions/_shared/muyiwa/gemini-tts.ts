// Gemini text-to-speech provider. Separate from GeminiProvider (understanding):
// different model, different request shape, never interprets anything.
//
// Request shape (Gemini 3.8 TTS via generateContent, checked against
// @google/genai 3.10 types and the 3.8 TTS model page, Dec 2026):
//  - the text is read VERBATIM; delivery instructions go in part.speechMetadata.style
//    (inline directions would be read aloud);
//  - speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName picks the voice;
//  - unary output is WAV (RIFF header) by default; older TTS models returned raw
//    PCM, which is wrapped here so either works.
import { ApiError, GoogleGenAI } from "@google/genai";
import { pcmToWav, type SpeechPace, type SpeechProvider, type SpeechResult } from "./speech.ts";
import type { Lang } from "./types.ts";

export const DEFAULT_TTS_MODEL = "gemini-3.8-flash-lite-tts";
/** "Achird" is listed as Friendly. Change with GEMINI_TTS_VOICE after listening in AI Studio. */
export const DEFAULT_TTS_VOICE = "Achird";

/** Muyiwa's voice identity. Warm, calm, efficient — a shop manager, not an announcer. */
export const MUYIWA_STYLE =
  "Warm, calm and confident shop manager talking to a market trader he works for. " +
  "Natural conversational pace with short pauses between sentences, clear and friendly, " +
  "a natural Nigerian English accent. Not excited, not theatrical, not robotic.";
const SLOW_STYLE = " Speak a little more slowly than usual, with clear pauses, especially around amounts.";

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class GeminiSpeechProvider implements SpeechProvider {
  readonly name = "gemini";
  readonly model: string;
  /** Documented for Gemini 3.8 Flash-Lite TTS: English yes; Yoruba and Nigerian Pidgin are not on its language list. */
  readonly languages: readonly Lang[] = ["en", "pcm"];
  private readonly ai: GoogleGenAI | null;
  private readonly voice: string;
  private readonly style: string;
  private readonly timeoutMs: number;

  constructor(apiKey: string | undefined, opts: { model?: string; voice?: string; style?: string; timeoutMs?: number } = {}) {
    this.ai = apiKey ? new GoogleGenAI({ apiKey }) : null;
    this.model = opts.model || DEFAULT_TTS_MODEL;
    this.voice = opts.voice || DEFAULT_TTS_VOICE;
    this.style = opts.style || MUYIWA_STYLE;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  async synthesize(req: { text: string; lang: Lang; pace: SpeechPace }): Promise<SpeechResult> {
    if (!this.ai) return { ok: false, error: "not_configured" };
    if (!req.text.trim()) return { ok: false, error: "empty" };
    const first = await this.call(req, true);
    // Google's TTS docs show only the Interactions API; if this endpoint rejects the
    // part-level speechMetadata field (400), speak once more without the style
    // instruction rather than going silent. Only for that specific rejection.
    if (!first.ok && /^status 400: .*(speech_?metadata|unknown name|invalid json payload)/i.test(first.detail ?? "")) {
      const retry = await this.call(req, false);
      return retry.ok ? retry : { ...retry, detail: `${first.detail} | retry without style: ${retry.detail ?? retry.error}` };
    }
    return first;
  }

  private async call(req: { text: string; lang: Lang; pace: SpeechPace }, withStyle: boolean): Promise<SpeechResult> {
    if (!this.ai) return { ok: false, error: "not_configured" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.ai.models.generateContent({
        model: this.model,
        contents: [{
          role: "user",
          parts: [withStyle ? { text: req.text, speechMetadata: { style: this.style + (req.pace === "slow" ? SLOW_STYLE : "") } } : { text: req.text }],
        }],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voice } } },
          abortSignal: controller.signal,
        },
      });
      const part = res.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
      const data = part?.inlineData?.data;
      if (!data) {
        const reason = res.candidates?.[0]?.finishReason ?? res.promptFeedback?.blockReason ?? "none";
        return { ok: false, error: "unavailable", detail: `no audio in response (finish: ${String(reason)})` };
      }
      const mime = (part?.inlineData?.mimeType ?? "audio/wav").toLowerCase();
      const bytes = base64ToBytes(data);
      if (mime.startsWith("audio/l16") || mime.startsWith("audio/pcm")) {
        const rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000);
        return { ok: true, audio: pcmToWav(bytes, rate), mimeType: "audio/wav", chars: req.text.length };
      }
      return { ok: true, audio: bytes, mimeType: mime.split(";")[0], chars: req.text.length };
    } catch (e) {
      if (controller.signal.aborted) return { ok: false, error: "timeout" };
      if (e instanceof ApiError && e.status === 429) return { ok: false, error: "rate_limited", detail: "status 429" };
      // Google's error text names the cause (unknown model, unsupported field, not allowed on this tier …). Never contains the key.
      const msg = String((e as Error)?.message ?? "").replace(/\s+/g, " ").slice(0, 200);
      return { ok: false, error: "unavailable", detail: e instanceof ApiError ? `status ${e.status}: ${msg}` : `${(e as Error)?.name ?? "error"}: ${msg}` };
    } finally {
      clearTimeout(timer);
    }
  }
}
