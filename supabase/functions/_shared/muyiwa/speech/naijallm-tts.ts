// NaijaLLM text-to-speech, an OPTIONAL second voice (TTS_PROVIDERS=gemini,naijallm).
// Gemini TTS stays the first choice; NaijaLLM speaks when Gemini cannot (an error,
// or a language Gemini does not list — Yoruba). Contract from
// https://asr.naijallm.com/llms.txt (read 2026-12-17), documented fields only:
//   POST https://asr.naijallm.com/v1/audio/speech   JSON { input, language }
//   input ≤ 1,000 characters ("write numbers as words"); language en | yo | ig | ha;
//   response body = audio bytes, MP3 by default (Content-Type not documented → we label it audio/mpeg);
//   speed only 1, so the "slower" voice command has no effect here;
//   limits shared with STT on the same key: 10 req/min, 100,000 TTS characters/day.
import type { Lang } from "../types.ts";
import type { SpeechPace, SpeechProvider, SpeechResult } from "../speech.ts";
import { NAIJA_ASR_BASE_URL } from "./naijallm-stt.ts";

const CODES: Partial<Record<Lang, "en" | "yo">> = { en: "en", yo: "yo" }; // no Pidgin
export const NAIJA_TTS_MAX_CHARS = 1000;

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export class NaijaLlmSpeechProvider implements SpeechProvider {
  readonly name = "naijallm";
  readonly model = "naija-tts";
  readonly languages: readonly Lang[] = ["en", "yo"];
  private readonly key: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: Fetch;

  constructor(opts: { key: string; timeoutMs?: number; fetchFn?: Fetch }) {
    this.key = opts.key;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.fetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i));
  }

  async synthesize(req: { text: string; lang: Lang; pace: SpeechPace }): Promise<SpeechResult> {
    const language = CODES[req.lang];
    if (!language) return { ok: false, error: "unavailable", detail: "language not offered" };
    const input = req.text.trim();
    if (!input) return { ok: false, error: "empty" };
    if (input.length > NAIJA_TTS_MAX_CHARS) return { ok: false, error: "unavailable", detail: "input_too_long" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(`${NAIJA_ASR_BASE_URL}/audio/speech`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ input, language }),
        signal: controller.signal,
      });
      if (!res.ok) {
        let code = "";
        try {
          code = String(((await res.json()) as { error?: { code?: unknown } })?.error?.code ?? "");
        } catch {
          /* no JSON body */
        }
        const detail = `status ${res.status}: ${code.slice(0, 40)} (request ${res.headers.get("x-request-id") ?? "?"})`;
        return { ok: false, error: res.status === 429 ? "rate_limited" : "unavailable", detail };
      }
      const audio = new Uint8Array(await res.arrayBuffer());
      if (audio.byteLength < 100) return { ok: false, error: "unavailable", detail: "empty audio" };
      return { ok: true, audio, mimeType: "audio/mpeg", chars: input.length };
    } catch (e) {
      if (controller.signal.aborted) return { ok: false, error: "timeout" };
      return { ok: false, error: "unavailable", detail: e instanceof Error ? e.name : "unknown" };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Tries each provider that speaks the language, in order, until one succeeds.
 * One attempt per provider; the first failure's details are kept for the logs.
 */
export class FallbackSpeechProvider implements SpeechProvider {
  readonly name: string;
  readonly model: string;
  readonly languages: readonly Lang[];
  private readonly providers: SpeechProvider[];

  constructor(providers: SpeechProvider[]) {
    this.providers = providers;
    this.name = providers.map((p) => p.name).join("+");
    this.model = providers.map((p) => p.model).join("+");
    this.languages = [...new Set(providers.flatMap((p) => p.languages))];
  }

  async synthesize(req: { text: string; lang: Lang; pace: SpeechPace }): Promise<SpeechResult> {
    const details: string[] = [];
    let last: SpeechResult = { ok: false, error: "unavailable", detail: "no provider for language" };
    for (const p of this.providers) {
      if (!p.languages.includes(req.lang)) continue;
      last = await p.synthesize(req);
      if (last.ok) return { ...last, provider: p.name };
      details.push(`${p.name}: ${last.error}${last.detail ? ` (${last.detail})` : ""}`);
    }
    return last.ok ? last : { ...last, detail: details.join(" | ") || last.detail };
  }
}

/** TTS_PROVIDERS="gemini" (default) or "gemini,naijallm". Unknown names are ignored. */
export function speechProvidersFrom(
  spec: string | undefined,
  make: { gemini: () => SpeechProvider; naijallm: () => SpeechProvider | null },
): SpeechProvider {
  const names = (spec ?? "gemini").split(",").map((s) => s.trim().toLowerCase());
  const list: SpeechProvider[] = [];
  for (const n of names) {
    if (n === "gemini") list.push(make.gemini());
    if (n === "naijallm") {
      const p = make.naijallm();
      if (p) list.push(p);
    }
  }
  if (!list.length) list.push(make.gemini());
  return list.length === 1 ? list[0] : new FallbackSpeechProvider(list);
}
