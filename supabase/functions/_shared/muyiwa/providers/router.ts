// Capability-aware provider router. Implements the engine's IntentProvider, so the
// engine, planner and agent runner use it exactly as they used Gemini alone.
//
//   structured_extraction (typed text) : Gemini → Groq → OpenRouter
//   audio_understanding (voice turn)   : Gemini (transcript + interpretation in one call)
//                                         ↘ on failure: Groq Whisper transcription → structured_extraction chain
//   text_generation (narrating facts)  : Gemini → Groq → OpenRouter
//   search (live information)          : Gemini only (no other provider here has grounded search)
//
// Per provider: circuit breaker, bounded retry with jitter (transient errors only),
// a shared deadline for the whole chain, budget authorisation for paid models, and
// one usage record per attempt. Everything returned is still untrusted model output:
// the engine validates it and every financial write needs the trader's confirmation.
import { SYSTEM_PROMPT, buildUserPrompt, narrationPrompt } from "../prompt.ts";
import { EXTRACTION_JSON_SCHEMA } from "../schema.ts";
import { INTERPRETER_PROMPT, INTERPRET_JSON_CONTRACT, interpretUserPrompt, type InterpretInput, type InterpretResult } from "../interpreter.ts";
import type { IntentProvider, NarrateRequest, NarrateResult, ProviderRequest, ProviderResult, SearchRequest, SearchResult } from "../types.ts";
import { BreakerRegistry } from "./breaker.ts";
import type { BudgetGuard } from "./budget.ts";
import { toEngineFailure, type Capability, type ProviderError, type ProviderErrorKind, type ProviderId, type ProviderLedger, type RouteInfo } from "./contracts.ts";
import type { GroqWhisper } from "./groq-stt.ts";
import { parseJsonObject, type OpenAICompatibleClient } from "./openai-compatible.ts";
import { withRetry, type Attempt } from "./retry.ts";

/** Compact field list appended to the system prompt for providers without native schema support. */
export const JSON_CONTRACT = `\n\nOUTPUT FORMAT: exactly one JSON object, no prose, no code fence, with these keys (use null when unknown, [] for no items):\n${JSON.stringify(EXTRACTION_JSON_SCHEMA.properties)}`;

export type RouterDeps = {
  gemini: IntentProvider & { readonly configured?: boolean };
  compat: OpenAICompatibleClient[]; // in fallback order (Groq, then OpenRouter)
  whisper: GroqWhisper | null;
  breakers: BreakerRegistry;
  budget: BudgetGuard;
  ledger: ProviderLedger;
  log?: (m: Record<string, unknown>) => void;
  now?: () => number;
};

/** Gemini's coarse errors, refined for the breaker (detail carries "status N" for API errors). */
function geminiKind(error: string, detail?: string): ProviderErrorKind {
  if (error === "timeout") return "timeout";
  if (error === "rate_limited") return "rate_limited";
  if (error === "malformed") return "malformed";
  if (error === "not_configured") return "not_configured";
  if (error === "cancelled") return "cancelled";
  const status = Number(/status (\d+)/.exec(detail ?? "")?.[1]);
  if (status === 401 || status === 403) return "auth";
  if (status >= 400 && status < 500) return "bad_request";
  if (status >= 500) return "server_error";
  return "network";
}

export class ProviderRouter implements IntentProvider {
  readonly name = "router";
  /** The last route taken (read by the engine right after a call, for metrics and the backup-service notice). */
  lastRoute: RouteInfo | null = null;
  private readonly now: () => number;

  constructor(private readonly d: RouterDeps) {
    this.now = d.now ?? Date.now;
  }

  get model(): string {
    return this.d.gemini.model;
  }

  /** Providers available for a text capability right now, in order (configured, circuit allows). */
  private chain(cap: Capability): ProviderId[] {
    const ids: ProviderId[] = ["gemini", ...this.d.compat.filter((c) => c.configured).map((c) => c.id)];
    return cap === "search" || cap === "audio_understanding" ? ["gemini"] : ids;
  }

  private record(provider: ProviderId, model: string, capability: Capability, ms: number, err: ProviderError | null, usage?: { inputTokens?: number | null; outputTokens?: number | null; costUsd?: number | null }) {
    void this.d.ledger
      .record({
        provider, model, capability, ok: !err, errorKind: err?.kind ?? null, latencyMs: ms,
        inputTokens: usage?.inputTokens ?? null, outputTokens: usage?.outputTokens ?? null, costUsd: usage?.costUsd ?? null,
      })
      .catch(() => {});
  }

  /** Runs one capability through the chain. `call` performs one attempt on one provider. */
  private async route<T>(
    cap: Capability,
    deadlineMs: number,
    signal: AbortSignal | undefined,
    call: (p: ProviderId, remainingMs: number) => Promise<Attempt<T> & { usage?: { inputTokens?: number | null; outputTokens?: number | null; costUsd?: number | null }; model: string }>,
    only?: ProviderId[],
  ): Promise<{ ok: true; value: T; info: RouteInfo } | { ok: false; error: ProviderError; info: RouteInfo }> {
    await this.d.breakers.sync();
    const deadline = this.now() + deadlineMs;
    const chain = (only ?? this.chain(cap));
    const info: RouteInfo = { capability: cap, provider: null, model: null, degraded: false, attempts: [] };
    let lastError: ProviderError = { kind: "not_configured" };
    for (let i = 0; i < chain.length; i++) {
      const p = chain[i];
      if (signal?.aborted) return { ok: false, error: { kind: "cancelled" }, info };
      if (!this.d.breakers.allow(p)) {
        info.attempts.push({ provider: p, error: "circuit_open", ms: 0 });
        lastError = lastError.kind === "not_configured" ? { kind: "circuit_open" } : lastError;
        continue;
      }
      const remaining = deadline - this.now();
      if (remaining < 2_000) break; // not enough time for a useful answer
      const started = this.now();
      let model = "";
      let usage: { inputTokens?: number | null; outputTokens?: number | null; costUsd?: number | null } | undefined;
      const result = await withRetry<T>(
        async () => {
          const r = await call(p, deadline - this.now());
          model = r.model;
          usage = r.usage;
          if (!r.ok) this.record(p, r.model, cap, this.now() - started, r.error, r.usage);
          return r;
        },
        { deadline, signal, now: this.now },
      );
      const ms = this.now() - started;
      if (result.ok) {
        this.d.breakers.success(p);
        this.record(p, model, cap, ms, null, usage);
        info.provider = p;
        info.model = model;
        info.degraded = i > 0 || info.attempts.length > 0;
        info.attempts.push({ provider: p, error: null, ms });
        this.lastRoute = info;
        return { ok: true, value: result.value, info };
      }
      lastError = result.error;
      info.attempts.push({ provider: p, error: result.error.kind, ms });
      if (result.error.kind === "cancelled") break;
      this.d.breakers.failure(p, result.error.kind, result.error.retryAfterMs);
    }
    this.lastRoute = info;
    return { ok: false, error: lastError, info };
  }

  private compat(id: ProviderId): OpenAICompatibleClient | undefined {
    return this.d.compat.find((c) => c.id === id);
  }

  /** One attempt of a JSON/text chat on Groq or OpenRouter, inside the budget. */
  private async compatChat(id: ProviderId, system: string, user: string, json: boolean, maxTokens: number, remainingMs: number, signal?: AbortSignal) {
    const c = this.compat(id);
    if (!c) return { ok: false as const, error: { kind: "not_configured" as const }, model: "" };
    const spend = await this.d.budget.authorize(c.id, c.model);
    if (!spend.allowed) return { ok: false as const, error: { kind: "budget_exhausted" as const, detail: spend.reason }, model: c.model };
    const r = await c.chat({ system, user, json, maxTokens, signal, timeoutMs: Math.min(remainingMs, id === "groq" ? 8_000 : 12_000) });
    await this.d.budget.settle(spend.reservationId, r.ok ? r.value.costUsd : null);
    if (!r.ok) return { ...r, model: c.model };
    return { ok: true as const, value: r.value, model: c.model, usage: { inputTokens: r.value.inputTokens, outputTokens: r.value.outputTokens, costUsd: r.value.costUsd } };
  }

  async extract(req: ProviderRequest): Promise<ProviderResult> {
    return req.audio ? this.extractAudio(req) : this.extractText(req, undefined);
  }

  private async extractText(req: ProviderRequest, only: ProviderId[] | undefined): Promise<ProviderResult> {
    const user = buildUserPrompt(req);
    const out = await this.route<{ raw: unknown; usage?: { inputTokens?: number; outputTokens?: number } }>(
      "structured_extraction",
      20_000,
      req.signal,
      async (p, remaining) => {
        if (p === "gemini") {
          const r = await this.d.gemini.extract(req);
          if (r.ok) return { ok: true, value: { raw: r.raw, usage: r.usage }, model: this.d.gemini.model, usage: { inputTokens: r.usage?.inputTokens, outputTokens: r.usage?.outputTokens, costUsd: 0 } };
          return { ok: false, error: { kind: geminiKind(r.error, r.detail) }, model: this.d.gemini.model };
        }
        const r = await this.compatChat(p, SYSTEM_PROMPT + JSON_CONTRACT, user, true, 1024, remaining, req.signal);
        if (!r.ok) return r;
        const raw = parseJsonObject(r.value.text);
        if (!raw) return { ok: false, error: { kind: "malformed" }, model: r.model };
        return { ok: true, value: { raw, usage: { inputTokens: r.value.inputTokens ?? undefined, outputTokens: r.value.outputTokens ?? undefined } }, model: r.model, usage: r.usage };
      },
      only,
    );
    if (out.ok) return { ok: true, raw: out.value.raw, usage: out.value.usage };
    return { ok: false, error: toEngineFailure(out.error.kind), detail: out.error.kind };
  }

  /**
   * A voice turn. Gemini hears and interprets the recording in one call. If Gemini cannot
   * (busy, down, circuit open), Groq Whisper transcribes the same recording and the
   * transcript is interpreted as text by the next available provider: the trader still
   * gets an answer, marked as coming from the backup service.
   */
  private async extractAudio(req: ProviderRequest): Promise<ProviderResult> {
    const first = await this.route<{ raw: unknown; usage?: { inputTokens?: number; outputTokens?: number; audioTokens?: number } }>(
      "audio_understanding",
      35_000,
      req.signal,
      async () => {
        const r = await this.d.gemini.extract(req);
        if (r.ok) return { ok: true, value: { raw: r.raw, usage: r.usage }, model: this.d.gemini.model, usage: { inputTokens: r.usage?.inputTokens, outputTokens: r.usage?.outputTokens, costUsd: 0 } };
        return { ok: false, error: { kind: geminiKind(r.error, r.detail) }, model: this.d.gemini.model };
      },
    );
    if (first.ok) return { ok: true, raw: first.value.raw, usage: first.value.usage };
    const hard = first.error.kind;
    // Only a provider problem is worth a second path; a cancelled turn or a refused recording is not.
    const fallbackWorth = hard === "timeout" || hard === "rate_limited" || hard === "server_error" || hard === "network" || hard === "circuit_open" || hard === "not_configured" || hard === "auth";
    const whisper = this.d.whisper;
    if (!fallbackWorth || !whisper?.configured || !req.audio || req.signal?.aborted) {
      return { ok: false, error: toEngineFailure(hard === "circuit_open" ? "server_error" : hard), detail: hard };
    }
    const audioInfo = first.info;
    const sttStarted = this.now();
    if (!this.d.breakers.allow("groq")) return { ok: false, error: "unavailable", detail: "stt_circuit_open" };
    const bytes = Uint8Array.from(atob(req.audio.base64), (c) => c.charCodeAt(0));
    // Language hint only where Whisper has a code; Pidgin and mixed speech are left to auto-detection.
    const hint = req.replyLanguage === "yo" ? "yo" : req.replyLanguage === "en" ? "en" : null;
    const stt = await whisper.transcribe({ bytes, mimeType: req.audio.mimeType }, hint, req.signal);
    this.record("groq", whisper.model, "transcription", this.now() - sttStarted, stt.ok ? null : stt.error);
    if (!stt.ok) {
      this.d.breakers.failure("groq", stt.error.kind, stt.error.retryAfterMs);
      return { ok: false, error: toEngineFailure(hard === "circuit_open" ? "server_error" : hard), detail: `${hard}+stt_${stt.error.kind}` };
    }
    this.d.breakers.success("groq");
    const transcript = stt.value.text;
    if (!transcript) {
      this.lastRoute = { ...audioInfo, provider: "groq", model: whisper.model, degraded: true, attempts: [...audioInfo.attempts, { provider: "groq", error: null, ms: this.now() - sttStarted }] };
      return { ok: true, raw: { transcript: "", audio_status: "no_speech", intent: "unsupported", language: "mixed", items: [] } };
    }
    const geminiOk = hard === "not_configured" ? false : this.d.breakers.state("gemini") === "closed";
    const text = await this.extractText(
      { ...req, audio: undefined, message: transcript, transcriptSource: "specialist", identifyLanguage: undefined },
      // Gemini just failed on audio; it is retried for text only if its circuit is still closed.
      [...(geminiOk ? (["gemini"] as ProviderId[]) : []), ...this.d.compat.filter((c) => c.configured).map((c) => c.id)],
    );
    const textRoute = this.lastRoute;
    this.lastRoute = {
      capability: "audio_understanding",
      provider: textRoute?.provider ?? null,
      model: textRoute?.model ?? null,
      degraded: true,
      transcribedBy: "groq_whisper",
      attempts: [...audioInfo.attempts, { provider: "groq", error: null, ms: this.now() - sttStarted }, ...(textRoute?.attempts ?? [])],
    };
    if (!text.ok) return text;
    const raw = (text.raw && typeof text.raw === "object" ? text.raw : {}) as Record<string, unknown>;
    return { ok: true, raw: { ...raw, transcript, audio_status: "clear" }, usage: text.usage };
  }

  /**
   * Interpreter turn. Spoken: Gemini hears and translates in one call; if Gemini cannot, Groq Whisper
   * transcribes (language hint from the direction) and the transcript is translated as text.
   * Typed: Gemini → Groq → OpenRouter (same free-first budget guard as every other text call).
   */
  async interpret(req: InterpretInput): Promise<InterpretResult> {
    if (!req.audio) return this.interpretText(req);
    const first = await this.route<{ raw: unknown; usage?: { inputTokens?: number; outputTokens?: number; audioTokens?: number } }>("audio_understanding", 35_000, req.signal, async () => {
      const r = await this.d.gemini.interpret!(req);
      if (r.ok) return { ok: true, value: { raw: r.raw, usage: r.usage }, model: this.d.gemini.model, usage: { inputTokens: r.usage?.inputTokens, outputTokens: r.usage?.outputTokens, costUsd: 0 } };
      return { ok: false, error: { kind: geminiKind(r.error, r.detail) }, model: this.d.gemini.model };
    }, ["gemini"]);
    if (first.ok) return { ok: true, raw: first.value.raw, usage: first.value.usage };
    const hard = first.error.kind;
    const worth = hard === "timeout" || hard === "rate_limited" || hard === "server_error" || hard === "network" || hard === "circuit_open" || hard === "not_configured" || hard === "auth";
    const whisper = this.d.whisper;
    if (!worth || !whisper?.configured || req.signal?.aborted || !this.d.breakers.allow("groq")) return { ok: false, error: toEngineFailure(hard === "circuit_open" ? "server_error" : hard), detail: hard };
    const started = this.now();
    const bytes = Uint8Array.from(atob(req.audio.base64), (c) => c.charCodeAt(0));
    const stt = await whisper.transcribe({ bytes, mimeType: req.audio.mimeType }, req.direction === "en_yo" ? "en" : req.direction === "yo_en" ? "yo" : null, req.signal);
    this.record("groq", whisper.model, "transcription", this.now() - started, stt.ok ? null : stt.error);
    if (!stt.ok) {
      this.d.breakers.failure("groq", stt.error.kind, stt.error.retryAfterMs);
      return { ok: false, error: toEngineFailure(hard === "circuit_open" ? "server_error" : hard), detail: `${hard}+stt_${stt.error.kind}` };
    }
    this.d.breakers.success("groq");
    if (!stt.value.text) return { ok: true, raw: { status: "no_speech", spoken_language: "en", original: "", translation: "", confidence: "low" } };
    // Whisper is weaker on Yoruba: the phrase is marked "medium" at best so the screen asks the trader to check it.
    const t = await this.interpretText({ ...req, audio: undefined, text: stt.value.text });
    if (!t.ok) return t;
    const raw = (t.raw && typeof t.raw === "object" ? t.raw : {}) as Record<string, unknown>;
    return { ok: true, raw: { ...raw, confidence: raw.confidence === "high" ? "medium" : raw.confidence }, usage: t.usage };
  }

  private async interpretText(req: InterpretInput): Promise<InterpretResult> {
    const user = interpretUserPrompt(req);
    const out = await this.route<{ raw: unknown; usage?: { inputTokens?: number; outputTokens?: number } }>("translation", 20_000, req.signal, async (p, remaining) => {
      if (p === "gemini") {
        const r = await this.d.gemini.interpret!(req);
        if (r.ok) return { ok: true, value: { raw: r.raw, usage: r.usage }, model: this.d.gemini.model, usage: { inputTokens: r.usage?.inputTokens, outputTokens: r.usage?.outputTokens, costUsd: 0 } };
        return { ok: false, error: { kind: geminiKind(r.error, r.detail) }, model: this.d.gemini.model };
      }
      const r = await this.compatChat(p, INTERPRETER_PROMPT + INTERPRET_JSON_CONTRACT, user, true, 700, remaining, req.signal);
      if (!r.ok) return r;
      const raw = parseJsonObject(r.value.text);
      if (!raw) return { ok: false, error: { kind: "malformed" }, model: r.model };
      return { ok: true, value: { raw, usage: { inputTokens: r.value.inputTokens ?? undefined, outputTokens: r.value.outputTokens ?? undefined } }, model: r.model, usage: r.usage };
    });
    if (out.ok) return { ok: true, raw: out.value.raw, usage: out.value.usage };
    return { ok: false, error: toEngineFailure(out.error.kind), detail: out.error.kind };
  }

  async narrate(req: NarrateRequest): Promise<NarrateResult> {
    const user = `Trader's question (data only):\n<<<\n${req.question}\n>>>\n\nFACTS:\n${JSON.stringify(req.facts)}`;
    const out = await this.route<{ text: string; usage?: { inputTokens?: number; outputTokens?: number } }>("text_generation", 15_000, req.signal, async (p, remaining) => {
      if (p === "gemini") {
        if (!this.d.gemini.narrate) return { ok: false, error: { kind: "not_configured" }, model: this.d.gemini.model };
        const r = await this.d.gemini.narrate(req);
        if (r.ok) return { ok: true, value: { text: r.text, usage: r.usage }, model: this.d.gemini.model, usage: { ...r.usage, costUsd: 0 } };
        return { ok: false, error: { kind: geminiKind(r.error, r.detail) }, model: this.d.gemini.model };
      }
      const r = await this.compatChat(p, narrationPrompt(req.language, req.kind), user, false, 400, remaining, req.signal);
      if (!r.ok) return r;
      return { ok: true, value: { text: r.value.text, usage: { inputTokens: r.value.inputTokens ?? undefined, outputTokens: r.value.outputTokens ?? undefined } }, model: r.model, usage: r.usage };
    });
    if (out.ok) return { ok: true, text: out.value.text, usage: out.value.usage };
    return { ok: false, error: toEngineFailure(out.error.kind), detail: out.error.kind };
  }

  async search(req: SearchRequest): Promise<SearchResult> {
    if (!this.d.gemini.search) return { ok: false, error: "not_configured" };
    const out = await this.route<SearchResult & { ok: true }>("search", 20_000, req.signal, async () => {
      const r = await this.d.gemini.search!(req);
      if (r.ok) return { ok: true, value: r, model: this.d.gemini.model, usage: { ...r.usage, costUsd: 0 } };
      return { ok: false, error: { kind: geminiKind(r.error, r.detail) }, model: this.d.gemini.model };
    });
    if (out.ok) return out.value;
    return { ok: false, error: toEngineFailure(out.error.kind), detail: out.error.kind };
  }

  /** Health for the app's status line (no costs, no keys). */
  health() {
    return this.d.breakers.snapshot();
  }
}
