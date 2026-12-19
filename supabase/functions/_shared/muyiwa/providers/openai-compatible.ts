// Chat-completions adapter for OpenAI-compatible APIs (Groq, OpenRouter).
// Endpoints (checked against the providers' docs on 2026-12-18):
//   Groq:       POST https://api.groq.com/openai/v1/chat/completions   response_format {"type":"json_object"}
//   OpenRouter: POST https://openrouter.ai/api/v1/chat/completions     usage.cost returned automatically
// JSON mode ("json_object") is used rather than json_schema because schema support
// varies by model; our own validator (schema.ts) checks every field anyway.
// One HTTP request per call; retries and fallbacks belong to the router.
import { classifyHttp, type ProviderError, type ProviderId } from "./contracts.ts";
import type { Attempt } from "./retry.ts";

export type ChatRequest = { system: string; user: string; json: boolean; maxTokens: number; signal?: AbortSignal; timeoutMs?: number };
export type ChatResult = { text: string; inputTokens: number | null; outputTokens: number | null; costUsd: number | null };

export type CompatConfig = {
  id: Extract<ProviderId, "groq" | "openrouter">;
  baseUrl: string;
  apiKey: string | undefined;
  model: string;
  timeoutMs: number;
  extraHeaders?: Record<string, string>;
  fetch?: typeof fetch;
};

export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export class OpenAICompatibleClient {
  readonly id: CompatConfig["id"];
  readonly model: string;
  constructor(private readonly cfg: CompatConfig) {
    this.id = cfg.id;
    this.model = cfg.model;
  }

  get configured(): boolean {
    return Boolean(this.cfg.apiKey && this.cfg.model);
  }

  async chat(req: ChatRequest): Promise<Attempt<ChatResult>> {
    if (!this.configured) return { ok: false, error: { kind: "not_configured" } };
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), req.timeoutMs ?? this.cfg.timeoutMs);
    const onCancel = () => timeout.abort();
    req.signal?.addEventListener("abort", onCancel, { once: true });
    const f = this.cfg.fetch ?? fetch;
    try {
      const res = await f(`${this.cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.cfg.apiKey}`,
          "Content-Type": "application/json",
          ...(this.cfg.extraHeaders ?? {}),
        },
        body: JSON.stringify({
          model: this.cfg.model,
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.user },
          ],
          temperature: 0,
          max_tokens: req.maxTokens,
          ...(req.json ? { response_format: { type: "json_object" } } : {}),
        }),
        signal: timeout.signal,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, error: classifyHttp(res.status, res.headers.get("retry-after")) };
      }
      const body = (await res.json().catch(() => null)) as
        | { choices?: { message?: { content?: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number } }
        | null;
      const text = body?.choices?.[0]?.message?.content?.trim();
      if (!text) return { ok: false, error: { kind: "malformed", detail: "empty" } };
      const u = body?.usage;
      return {
        ok: true,
        value: {
          text,
          inputTokens: typeof u?.prompt_tokens === "number" ? u.prompt_tokens : null,
          outputTokens: typeof u?.completion_tokens === "number" ? u.completion_tokens : null,
          // OpenRouter reports cost in credits (USD-denominated); Groq reports none (free tier = 0).
          costUsd: typeof u?.cost === "number" ? u.cost : this.id === "groq" ? 0 : null,
        },
      };
    } catch (e) {
      if (req.signal?.aborted) return { ok: false, error: { kind: "cancelled" } };
      if (timeout.signal.aborted) return { ok: false, error: { kind: "timeout" } };
      return { ok: false, error: { kind: "network", detail: e instanceof Error ? e.name : "unknown" } as ProviderError };
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onCancel);
    }
  }
}

/** Pulls one JSON object out of a reply (models sometimes wrap it in a code fence). */
export function parseJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : text).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}
