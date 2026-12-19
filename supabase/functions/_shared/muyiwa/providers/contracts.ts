// Provider-independent contracts for MTA's AI layer (Prototype 1.3).
//
// A provider is described by WHAT it can do (capabilities), not by being "an LLM".
// The router (router.ts) picks a provider per capability, in a configured order,
// skipping any whose circuit is open, whose budget is spent or that is not configured.
// Nothing here touches money: providers only interpret words. Financial writes stay
// in PostgreSQL behind explicit confirmation, so a provider retry or fallback can
// never record a transaction twice.

export const CAPABILITIES = [
  "transcription", // speech → text
  "language_id", // which language/variety was spoken
  "audio_understanding", // audio in → structured interpretation in one call
  "text_generation", // free text (narration of database facts)
  "structured_extraction", // text in → JSON matching our schema
  "translation",
  "tts", // text → speech
  "streaming", // incremental output over one connection
  "search", // grounded live information
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export type ProviderId = "gemini" | "groq" | "openrouter" | "naijallm" | "plotweaver";

/** How a provider call failed, finer-grained than the engine's ProviderFailure. */
export type ProviderErrorKind =
  | "timeout"
  | "rate_limited" // HTTP 429
  | "server_error" // HTTP 5xx
  | "network" // fetch failed
  | "auth" // 401/403: key missing or wrong
  | "bad_request" // 400/404/422: our request or the model id is wrong (retrying will not help)
  | "malformed" // a 200 that is not the JSON we asked for
  | "not_configured"
  | "budget_exhausted"
  | "circuit_open"
  | "cancelled"; // the trader interrupted

export type ProviderError = { kind: ProviderErrorKind; status?: number; retryAfterMs?: number; detail?: string };

/** Whether a failure says anything about the provider's health (opens the circuit) or about us. */
export function countsAgainstHealth(kind: ProviderErrorKind): boolean {
  return kind === "timeout" || kind === "rate_limited" || kind === "server_error" || kind === "network" || kind === "auth";
}

/** Retrying the same provider can help only for transient failures. */
export function retryable(e: ProviderError): boolean {
  if (e.kind === "server_error" || e.kind === "network") return true;
  // A short, explicit Retry-After is worth waiting for once; a long one means "go elsewhere".
  return e.kind === "rate_limited" && e.retryAfterMs !== undefined && e.retryAfterMs <= 1500;
}

export function classifyHttp(status: number, retryAfterHeader: string | null): ProviderError {
  const retryAfterMs = parseRetryAfter(retryAfterHeader);
  if (status === 429) return { kind: "rate_limited", status, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
  if (status === 401 || status === 403) return { kind: "auth", status };
  if (status === 402) return { kind: "budget_exhausted", status }; // OpenRouter: insufficient credits
  if (status >= 500) return { kind: "server_error", status };
  return { kind: "bad_request", status };
}

export function parseRetryAfter(h: string | null): number | undefined {
  if (!h) return undefined;
  const s = Number(h);
  if (Number.isFinite(s) && s >= 0) return Math.min(s * 1000, 600_000);
  const at = Date.parse(h);
  return Number.isFinite(at) ? Math.max(0, Math.min(at - Date.now(), 600_000)) : undefined;
}

/** The engine's coarse failure codes (types.ts ProviderFailure). */
export function toEngineFailure(kind: ProviderErrorKind): "timeout" | "rate_limited" | "unavailable" | "malformed" | "not_configured" | "cancelled" {
  switch (kind) {
    case "timeout":
      return "timeout";
    case "rate_limited":
    case "budget_exhausted":
      return "rate_limited";
    case "malformed":
      return "malformed";
    case "not_configured":
    case "auth":
      return "not_configured";
    case "cancelled":
      return "cancelled";
    default:
      return "unavailable";
  }
}

/** One provider call, recorded for health and cost (never message text, names or amounts). */
export type UsageRecord = {
  provider: ProviderId;
  model: string;
  capability: Capability;
  ok: boolean;
  errorKind: ProviderErrorKind | null;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  /** USD, as reported by the provider (OpenRouter `usage.cost`), else 0 for free tiers, null if unknown. */
  costUsd: number | null;
};

export type BreakerState = "closed" | "open" | "half_open";
export type HealthSnapshot = { provider: ProviderId; state: BreakerState; openUntil: number | null; failures: number; lastError: ProviderErrorKind | null };

/**
 * Shared persistence for health and spend (migration 16, service role only).
 * Every method may return null when the database is unreachable or not migrated:
 * health then falls back to this instance's memory (fail open), while paid spend
 * is DENIED (fail closed): money is never spent without a ledger.
 */
export interface ProviderLedger {
  health(): Promise<HealthSnapshot[] | null>;
  reportHealth(provider: ProviderId, ok: boolean, kind: ProviderErrorKind | null, openForMs: number): Promise<void>;
  reserve(provider: ProviderId, estimateUsd: number, ceilingUsd: number, expiresAt: string | null): Promise<{ ok: boolean; reservationId: string | null; spentUsd: number; reason?: string } | null>;
  settle(reservationId: string, actualUsd: number): Promise<void>;
  record(u: UsageRecord): Promise<void>;
}

export const NO_LEDGER: ProviderLedger = {
  health: async () => null,
  reportHealth: async () => {},
  reserve: async () => null,
  settle: async () => {},
  record: async () => {},
};

/** What the router tells the engine about the last call it served (for metrics and the "backup service" notice). */
export type RouteInfo = {
  capability: Capability;
  provider: ProviderId | null;
  model: string | null;
  /** true when the primary provider was skipped or failed and a fallback answered. */
  degraded: boolean;
  attempts: { provider: ProviderId; error: ProviderErrorKind | null; ms: number }[];
  /** Set when Gemini could not hear the recording and Groq Whisper transcribed it instead. */
  transcribedBy?: "groq_whisper";
};
