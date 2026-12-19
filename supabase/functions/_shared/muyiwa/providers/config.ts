// Builds the provider router from Edge Function secrets. Every optional provider is
// OFF until its key AND model are set; nothing here invents a model id for a third party.
//
//   GEMINI_API_KEY, GEMINI_MODEL                 primary (unchanged)
//   GROQ_API_KEY, GROQ_MODEL                     text/JSON fallback (e.g. a model listed in your Groq console)
//   GROQ_STT_MODEL                               Whisper model for the voice fallback (default whisper-large-v3-turbo; needs GROQ_API_KEY)
//   OPENROUTER_API_KEY, OPENROUTER_MODEL         second fallback (a ":free" model under AI_COST_POLICY=free_only)
//   AI_COST_POLICY, OPENROUTER_BUDGET_USD, OPENROUTER_BUDGET_EXPIRES_AT, OPENROUTER_MAX_COST_PER_CALL_USD (see budget.ts)
//   AI_PROVIDER_ORDER                            optional, e.g. "openrouter,groq" to change the fallback order
import { DEFAULT_GEMINI_MODEL, GeminiProvider } from "../gemini.ts";
import { BreakerRegistry } from "./breaker.ts";
import { BudgetGuard, budgetFromEnv } from "./budget.ts";
import type { ProviderLedger } from "./contracts.ts";
import { GroqWhisper } from "./groq-stt.ts";
import { GROQ_BASE_URL, OPENROUTER_BASE_URL, OpenAICompatibleClient } from "./openai-compatible.ts";
import { ProviderRouter } from "./router.ts";

// Instance-level registry: survives between requests on a warm instance; the ledger shares it across instances.
let breakers: BreakerRegistry | null = null;

export function routerFromEnv(get: (n: string) => string | undefined, ledger: ProviderLedger, log?: (m: Record<string, unknown>) => void): ProviderRouter {
  breakers ??= new BreakerRegistry(ledger);
  const gemini = new GeminiProvider(get("GEMINI_API_KEY"), get("GEMINI_MODEL") || DEFAULT_GEMINI_MODEL);
  const groq = new OpenAICompatibleClient({ id: "groq", baseUrl: GROQ_BASE_URL, apiKey: get("GROQ_API_KEY"), model: (get("GROQ_MODEL") ?? "").trim(), timeoutMs: 8_000 });
  const openrouter = new OpenAICompatibleClient({
    id: "openrouter",
    baseUrl: OPENROUTER_BASE_URL,
    apiKey: get("OPENROUTER_API_KEY"),
    model: (get("OPENROUTER_MODEL") ?? "").trim(),
    timeoutMs: 12_000,
    extraHeaders: { "X-Title": "MTA Muyiwa" },
  });
  const order = (get("AI_PROVIDER_ORDER") ?? "groq,openrouter").split(",").map((s) => s.trim().toLowerCase());
  const rank = (id: string) => (order.indexOf(id) < 0 ? 99 : order.indexOf(id));
  const compat = [groq, openrouter].sort((a, b) => rank(a.id) - rank(b.id));
  const whisper = get("GROQ_API_KEY") ? new GroqWhisper(get("GROQ_API_KEY"), (get("GROQ_STT_MODEL") ?? "").trim() || "whisper-large-v3-turbo") : null;
  return new ProviderRouter({ gemini, compat, whisper, breakers, budget: new BudgetGuard(budgetFromEnv(get), ledger), ledger, log });
}

/** Which providers are configured (names only, for the startup log and the docs). */
export function configuredProviders(get: (n: string) => string | undefined): string[] {
  const out: string[] = [];
  if (get("GEMINI_API_KEY")) out.push("gemini");
  if (get("GROQ_API_KEY") && get("GROQ_MODEL")) out.push("groq");
  if (get("GROQ_API_KEY")) out.push("groq_whisper");
  if (get("OPENROUTER_API_KEY") && get("OPENROUTER_MODEL")) out.push("openrouter");
  if (get("NAIJA_ASR_KEY")) out.push("naijallm");
  return out;
}
