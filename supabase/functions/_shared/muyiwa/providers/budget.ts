// Spending policy for AI providers.
//
//   AI_COST_POLICY=free_only (default)  → only free tiers: Gemini free tier, Groq, OpenRouter models ending ":free".
//   AI_COST_POLICY=budgeted             → additionally allows the configured paid OpenRouter model, inside a strict
//                                          ceiling (OPENROUTER_BUDGET_USD) that expires (OPENROUTER_BUDGET_EXPIRES_AT).
//
// Paid calls reserve an estimate in the Postgres ledger BEFORE the request and settle
// the actual cost after it. No ledger, no paid call (fail closed). The router never
// switches to a more expensive model on its own: only the model ids in configuration are used.
import type { ProviderId, ProviderLedger } from "./contracts.ts";

export type CostPolicy = "free_only" | "budgeted";

export type BudgetConfig = {
  policy: CostPolicy;
  /** Paid OpenRouter ceiling in USD (0 = none). */
  ceilingUsd: number;
  /** ISO time after which paid calls stop. */
  expiresAt: string | null;
  /** Reserved per paid call before it is made (the real cost is settled afterwards). */
  perCallEstimateUsd: number;
};

/** Chib's authorised allocation: $8 for OpenRouter experiments, expiring 2026-12-19 16:00 UTC. Defaults only restrict. */
export const DEFAULT_BUDGET_EXPIRY = "2026-12-19T16:00:00Z";

export function budgetFromEnv(get: (n: string) => string | undefined): BudgetConfig {
  const policy: CostPolicy = (get("AI_COST_POLICY") ?? "").trim().toLowerCase() === "budgeted" ? "budgeted" : "free_only";
  const ceiling = Number(get("OPENROUTER_BUDGET_USD") ?? "0");
  const est = Number(get("OPENROUTER_MAX_COST_PER_CALL_USD") ?? "0.01");
  const exp = (get("OPENROUTER_BUDGET_EXPIRES_AT") ?? DEFAULT_BUDGET_EXPIRY).trim();
  return {
    policy,
    // Never above the authorised $8, whatever the secret says.
    ceilingUsd: Number.isFinite(ceiling) && ceiling > 0 ? Math.min(ceiling, 8) : 0,
    expiresAt: Number.isFinite(Date.parse(exp)) ? exp : DEFAULT_BUDGET_EXPIRY,
    perCallEstimateUsd: Number.isFinite(est) && est > 0 ? Math.min(est, 0.5) : 0.01,
  };
}

export function isFreeModel(provider: ProviderId, model: string): boolean {
  if (provider === "openrouter") return /:free$/i.test(model.trim());
  // Groq and Gemini are used on their free tiers in this project (no billing set up by Chib).
  return provider === "groq" || provider === "gemini";
}

export type SpendDecision = { allowed: true; reservationId: string | null } | { allowed: false; reason: "free_only" | "no_budget" | "expired" | "exhausted" | "no_ledger" };

export class BudgetGuard {
  constructor(
    private readonly cfg: BudgetConfig,
    private readonly ledger: ProviderLedger,
    private readonly now: () => number = Date.now,
  ) {}

  get config(): BudgetConfig {
    return this.cfg;
  }

  /** May this model be called now? Paid calls reserve their estimate first. */
  async authorize(provider: ProviderId, model: string): Promise<SpendDecision> {
    if (isFreeModel(provider, model)) return { allowed: true, reservationId: null };
    if (this.cfg.policy !== "budgeted") return { allowed: false, reason: "free_only" };
    if (this.cfg.ceilingUsd <= 0) return { allowed: false, reason: "no_budget" };
    if (this.cfg.expiresAt && this.now() >= Date.parse(this.cfg.expiresAt)) return { allowed: false, reason: "expired" };
    const r = await this.ledger.reserve(provider, this.cfg.perCallEstimateUsd, this.cfg.ceilingUsd, this.cfg.expiresAt).catch(() => null);
    if (!r) return { allowed: false, reason: "no_ledger" };
    if (!r.ok) return { allowed: false, reason: "exhausted" };
    return { allowed: true, reservationId: r.reservationId };
  }

  /** Settle a reservation with the provider-reported cost; unknown cost keeps the full estimate (conservative). */
  async settle(reservationId: string | null, costUsd: number | null): Promise<void> {
    if (!reservationId) return;
    await this.ledger.settle(reservationId, costUsd ?? this.cfg.perCallEstimateUsd).catch(() => {});
  }
}
