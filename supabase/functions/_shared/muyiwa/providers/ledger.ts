// ProviderLedger backed by migration 16's service-role functions. Any error returns
// null (health: fall back to memory; spend: denied by BudgetGuard).
import type { HealthSnapshot, ProviderErrorKind, ProviderId, ProviderLedger, UsageRecord } from "./contracts.ts";

/** The one thing needed from a Supabase client: a service-role RPC call. */
export type ServiceRpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

export class PostgresProviderLedger implements ProviderLedger {
  constructor(private readonly rpc: ServiceRpc) {}

  async health(): Promise<HealthSnapshot[] | null> {
    const { data, error } = await this.rpc("provider_health_get", {}).catch(() => ({ data: null, error: true }));
    if (error || !Array.isArray(data)) return null;
    return (data as { provider: ProviderId; open_until: string | null; last_error: ProviderErrorKind | null; failures: number }[]).map((r) => ({
      provider: r.provider,
      state: r.open_until ? "open" : "closed",
      openUntil: r.open_until ? Date.parse(r.open_until) : null,
      failures: r.failures ?? 0,
      lastError: r.last_error ?? null,
    }));
  }

  async reportHealth(provider: ProviderId, ok: boolean, kind: ProviderErrorKind | null, openForMs: number): Promise<void> {
    await this.rpc("provider_health_report", { p_provider: provider, p_ok: ok, p_kind: kind, p_open_ms: Math.round(openForMs) }).catch(() => {});
  }

  async reserve(provider: ProviderId, estimateUsd: number, ceilingUsd: number, expiresAt: string | null) {
    const { data, error } = await this.rpc("provider_budget_reserve", {
      p_provider: provider, p_estimate: estimateUsd, p_ceiling: ceilingUsd, p_expires_at: expiresAt,
    }).catch(() => ({ data: null, error: true }));
    if (error || !data || typeof data !== "object") return null;
    const d = data as { ok: boolean; reservation_id?: string; spent_usd?: number; reason?: string };
    return { ok: d.ok === true, reservationId: d.reservation_id ?? null, spentUsd: Number(d.spent_usd ?? 0), reason: d.reason };
  }

  async settle(reservationId: string, actualUsd: number): Promise<void> {
    await this.rpc("provider_budget_settle", { p_reservation_id: reservationId, p_actual: actualUsd }).catch(() => {});
  }

  async record(u: UsageRecord): Promise<void> {
    await this.rpc("provider_usage_record", {
      p_provider: u.provider, p_model: u.model, p_capability: u.capability, p_ok: u.ok, p_error_kind: u.errorKind,
      p_latency_ms: Math.round(u.latencyMs), p_input_tokens: u.inputTokens, p_output_tokens: u.outputTokens, p_cost_usd: u.costUsd,
    }).catch(() => {});
  }
}
