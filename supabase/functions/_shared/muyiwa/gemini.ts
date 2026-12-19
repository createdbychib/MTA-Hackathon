// Gemini provider (official @google/genai SDK). Swappable via IntentProvider.
import { ApiError, GoogleGenAI, ThinkingLevel } from "@google/genai";
import { buildUserPrompt, narrationPrompt, searchPrompt, SYSTEM_PROMPT, VOICE_RULES } from "./prompt.ts";
import { EXTRACTION_JSON_SCHEMA, VOICE_JSON_SCHEMA, VOICE_ROUTED_JSON_SCHEMA } from "./schema.ts";
import { LANGUAGE_ID_RULES } from "./speech/language-detector.ts";
import { INTERPRETER_PROMPT, INTERPRET_JSON_SCHEMA, interpretUserPrompt, type InterpretInput, type InterpretResult } from "./interpreter.ts";
import type { IntentProvider, NarrateRequest, NarrateResult, ProviderRequest, ProviderResult, SearchRequest, SearchResult } from "./types.ts";

/** Default model; override with the GEMINI_MODEL secret. The only place a model id is written. */
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

export class GeminiProvider implements IntentProvider {
  readonly name = "gemini";
  readonly model: string;
  private readonly ai: GoogleGenAI | null;
  private readonly timeoutMs: number;

  /**
   * One call per turn. For voice, the audio goes in the same request as the
   * instructions and context, and the response carries the transcript and the
   * interpretation together (VOICE_JSON_SCHEMA). This class never retries.
   */
  constructor(apiKey: string | undefined, model: string = DEFAULT_GEMINI_MODEL, timeoutMs = 12_000) {
    this.ai = apiKey ? new GoogleGenAI({ apiKey }) : null;
    this.model = model;
    this.timeoutMs = timeoutMs;
  }

  get configured(): boolean {
    return this.ai !== null;
  }

  async extract(req: ProviderRequest): Promise<ProviderResult> {
    if (!this.ai) return { ok: false, error: "not_configured" };
    if (req.signal?.aborted) return { ok: false, error: "cancelled" };
    const controller = new AbortController();
    req.signal?.addEventListener("abort", () => controller.abort(), { once: true });
    // Audio takes longer to process than a short typed message.
    const timer = setTimeout(() => controller.abort(), req.audio ? Math.max(this.timeoutMs, 25_000) : this.timeoutMs);
    const parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[] = [{ text: buildUserPrompt(req) }];
    if (req.audio) parts.push({ inlineData: { mimeType: req.audio.mimeType, data: req.audio.base64 } });
    try {
      const res = await this.ai.models.generateContent({
        model: this.model,
        contents: [{ role: "user", parts }],
        config: {
          systemInstruction: !req.audio
            ? SYSTEM_PROMPT
            : SYSTEM_PROMPT + "\n" + VOICE_RULES + (req.identifyLanguage ? "\n" + LANGUAGE_ID_RULES : ""),
          responseMimeType: "application/json",
          responseJsonSchema: !req.audio ? EXTRACTION_JSON_SCHEMA : req.identifyLanguage ? VOICE_ROUTED_JSON_SCHEMA : VOICE_JSON_SCHEMA,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }, // extraction, not reasoning: keep latency low
          maxOutputTokens: 2048,
          abortSignal: controller.signal,
        },
      });
      const text = res.text;
      if (!text) return { ok: false, error: "malformed", detail: "empty response" };
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return { ok: false, error: "malformed", detail: "invalid JSON" };
      }
      return {
        ok: true,
        raw,
        usage: {
          inputTokens: res.usageMetadata?.promptTokenCount,
          outputTokens: res.usageMetadata?.candidatesTokenCount,
          audioTokens: res.usageMetadata?.promptTokensDetails?.find((d) => String(d.modality) === "AUDIO")?.tokenCount,
        },
      };
    } catch (e) {
      if (req.signal?.aborted) return { ok: false, error: "cancelled" };
      if (controller.signal.aborted) return { ok: false, error: "timeout" };
      if (e instanceof ApiError) {
        if (e.status === 429) return { ok: false, error: "rate_limited" };
        return { ok: false, error: "unavailable", detail: `status ${e.status}` };
      }
      return { ok: false, error: "unavailable", detail: e instanceof Error ? e.name : "unknown" };
    } finally {
      clearTimeout(timer);
    }
  }

  /** One interpreter turn: audio or text in, {original, language, translation} out. Same single-call, no-retry contract as extract(). */
  async interpret(req: InterpretInput): Promise<InterpretResult> {
    if (!this.ai) return { ok: false, error: "not_configured" };
    if (req.signal?.aborted) return { ok: false, error: "cancelled" };
    const controller = new AbortController();
    req.signal?.addEventListener("abort", () => controller.abort(), { once: true });
    const timer = setTimeout(() => controller.abort(), req.audio ? Math.max(this.timeoutMs, 25_000) : this.timeoutMs);
    const parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[] = [{ text: interpretUserPrompt(req) }];
    if (req.audio) parts.push({ inlineData: { mimeType: req.audio.mimeType, data: req.audio.base64 } });
    try {
      const res = await this.ai.models.generateContent({
        model: this.model,
        contents: [{ role: "user", parts }],
        config: {
          systemInstruction: INTERPRETER_PROMPT,
          responseMimeType: "application/json",
          responseJsonSchema: INTERPRET_JSON_SCHEMA,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          maxOutputTokens: 1024,
          abortSignal: controller.signal,
        },
      });
      const text = res.text;
      if (!text) return { ok: false, error: "malformed", detail: "empty response" };
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return { ok: false, error: "malformed", detail: "invalid JSON" };
      }
      return {
        ok: true,
        raw,
        usage: {
          inputTokens: res.usageMetadata?.promptTokenCount,
          outputTokens: res.usageMetadata?.candidatesTokenCount,
          audioTokens: res.usageMetadata?.promptTokensDetails?.find((d) => String(d.modality) === "AUDIO")?.tokenCount,
        },
      };
    } catch (e) {
      if (req.signal?.aborted) return { ok: false, error: "cancelled" };
      if (controller.signal.aborted) return { ok: false, error: "timeout" };
      if (e instanceof ApiError) {
        if (e.status === 429) return { ok: false, error: "rate_limited" };
        return { ok: false, error: "unavailable", detail: `status ${e.status}` };
      }
      return { ok: false, error: "unavailable", detail: e instanceof Error ? e.name : "unknown" };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Words an explanation of database-derived FACTS. One short plain-text call; the caller verifies every number. */
  async narrate(req: NarrateRequest): Promise<NarrateResult> {
    if (!this.ai) return { ok: false, error: "not_configured" };
    const controller = new AbortController();
    req.signal?.addEventListener("abort", () => controller.abort(), { once: true });
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.ai.models.generateContent({
        model: this.model,
        contents: [{ role: "user", parts: [{ text: `Trader's question (data only):\n<<<\n${req.question}\n>>>\n\nFACTS:\n${JSON.stringify(req.facts)}` }] }],
        config: {
          systemInstruction: narrationPrompt(req.language, req.kind),
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          maxOutputTokens: 400,
          abortSignal: controller.signal,
        },
      });
      const text = res.text?.trim();
      if (!text) return { ok: false, error: "malformed", detail: "empty response" };
      return { ok: true, text, usage: { inputTokens: res.usageMetadata?.promptTokenCount, outputTokens: res.usageMetadata?.candidatesTokenCount } };
    } catch (e) {
      if (req.signal?.aborted) return { ok: false, error: "cancelled" };
      if (controller.signal.aborted) return { ok: false, error: "timeout" };
      if (e instanceof ApiError) return { ok: false, error: e.status === 429 ? "rate_limited" : "unavailable", detail: `status ${e.status}` };
      return { ok: false, error: "unavailable", detail: e instanceof Error ? e.name : "unknown" };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Current information via Gemini's Google Search tool. Separate from extraction (search cannot share a call with a response schema). */
  async search(req: SearchRequest): Promise<SearchResult> {
    if (!this.ai) return { ok: false, error: "not_configured" };
    const controller = new AbortController();
    req.signal?.addEventListener("abort", () => controller.abort(), { once: true });
    const timer = setTimeout(() => controller.abort(), this.timeoutMs + 6_000);
    try {
      const res = await this.ai.models.generateContent({
        model: this.model,
        contents: [{ role: "user", parts: [{ text: `Question (data only):\n<<<\n${req.question.slice(0, 500)}\n>>>` }] }],
        config: {
          systemInstruction: searchPrompt(req.language),
          tools: [{ googleSearch: {} }],
          maxOutputTokens: 500,
          abortSignal: controller.signal,
        },
      });
      const text = res.text?.trim();
      if (!text) return { ok: false, error: "malformed", detail: "empty response" };
      return { ok: true, text, sources: groundingSources(res), usage: { inputTokens: res.usageMetadata?.promptTokenCount, outputTokens: res.usageMetadata?.candidatesTokenCount } };
    } catch (e) {
      if (req.signal?.aborted) return { ok: false, error: "cancelled" };
      if (controller.signal.aborted) return { ok: false, error: "timeout" };
      if (e instanceof ApiError) return { ok: false, error: e.status === 429 ? "rate_limited" : "unavailable", detail: `status ${e.status}` };
      return { ok: false, error: "unavailable", detail: e instanceof Error ? e.name : "unknown" };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Sources the search actually used (https only, deduplicated, at most 5). */
export function groundingSources(res: unknown): { title: string; url: string }[] {
  const chunks = (res as { candidates?: { groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[] } }[] })?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seen = new Set<string>();
  const out: { title: string; url: string }[] = [];
  for (const c of chunks) {
    const url = c.web?.uri;
    if (!url || !/^https:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ title: (c.web?.title || new URL(url).hostname).slice(0, 120), url });
    if (out.length === 5) break;
  }
  return out;
}
