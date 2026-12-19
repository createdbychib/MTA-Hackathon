// Circuit breaker per provider, with an optional shared ledger (Postgres) behind it.
//
//   closed ──(3 health failures within 60 s, or a 429 with Retry-After)──► open
//   open ──(cooldown elapsed)──► half_open: ONE trial request is allowed
//   half_open ──success──► closed      half_open ──failure──► open (cooldown doubles, max 5 min)
//
// Edge Function instances do not share memory, so the ledger carries the state
// across instances. The in-memory copy is a cache: if the ledger is unavailable
// the breaker still works for this instance (fail open, never blocks everything).
import { countsAgainstHealth, type BreakerState, type HealthSnapshot, type ProviderErrorKind, type ProviderId, type ProviderLedger } from "./contracts.ts";

export type BreakerConfig = { failureThreshold: number; windowMs: number; baseCooldownMs: number; maxCooldownMs: number };
export const DEFAULT_BREAKER: BreakerConfig = { failureThreshold: 3, windowMs: 60_000, baseCooldownMs: 30_000, maxCooldownMs: 300_000 };

type Entry = { failures: number[]; openUntil: number | null; cooldownMs: number; trial: boolean; lastError: ProviderErrorKind | null };

export class BreakerRegistry {
  private entries = new Map<ProviderId, Entry>();
  private synced = 0;

  constructor(
    private readonly ledger: ProviderLedger,
    private readonly cfg: BreakerConfig = DEFAULT_BREAKER,
    private readonly now: () => number = Date.now,
  ) {}

  private entry(p: ProviderId): Entry {
    let e = this.entries.get(p);
    if (!e) {
      e = { failures: [], openUntil: null, cooldownMs: this.cfg.baseCooldownMs, trial: false, lastError: null };
      this.entries.set(p, e);
    }
    return e;
  }

  /** Pull shared state at most every 5 s (one small read; ignored if the ledger is unavailable). */
  async sync(): Promise<void> {
    if (this.now() - this.synced < 5_000) return;
    this.synced = this.now();
    const rows = await this.ledger.health().catch(() => null);
    if (!rows) return;
    for (const r of rows) {
      const e = this.entry(r.provider);
      if (r.openUntil && r.openUntil > this.now()) e.openUntil = Math.max(e.openUntil ?? 0, r.openUntil);
      if (r.lastError) e.lastError = r.lastError;
    }
  }

  state(p: ProviderId): BreakerState {
    const e = this.entry(p);
    if (e.openUntil === null) return "closed";
    return this.now() < e.openUntil ? "open" : "half_open";
  }

  /** May a request go to this provider now? A half-open circuit lets exactly one trial through. */
  allow(p: ProviderId): boolean {
    const e = this.entry(p);
    const s = this.state(p);
    if (s === "closed") return true;
    if (s === "open") return false;
    if (e.trial) return false;
    e.trial = true;
    return true;
  }

  success(p: ProviderId): void {
    const e = this.entry(p);
    const wasOpen = e.openUntil !== null;
    e.failures = [];
    e.openUntil = null;
    e.trial = false;
    e.cooldownMs = this.cfg.baseCooldownMs;
    if (wasOpen) void this.ledger.reportHealth(p, true, null, 0).catch(() => {});
  }

  failure(p: ProviderId, kind: ProviderErrorKind, retryAfterMs?: number): void {
    if (!countsAgainstHealth(kind)) return;
    const e = this.entry(p);
    const t = this.now();
    e.lastError = kind;
    e.failures = e.failures.filter((x) => t - x < this.cfg.windowMs).concat(t);
    const wasTrial = e.trial;
    e.trial = false;
    // A 429 with an explicit wait, an auth failure, a failed trial or too many failures open the circuit.
    const open =
      (kind === "rate_limited" && retryAfterMs !== undefined && retryAfterMs > 1500) ||
      kind === "auth" ||
      wasTrial ||
      e.failures.length >= this.cfg.failureThreshold;
    if (!open) return;
    if (wasTrial) e.cooldownMs = Math.min(e.cooldownMs * 2, this.cfg.maxCooldownMs);
    const ms = kind === "rate_limited" && retryAfterMs ? Math.max(retryAfterMs, 5_000) : kind === "auth" ? this.cfg.maxCooldownMs : e.cooldownMs;
    e.openUntil = t + ms;
    void this.ledger.reportHealth(p, false, kind, ms).catch(() => {});
  }

  snapshot(): HealthSnapshot[] {
    return [...this.entries.entries()].map(([provider, e]) => ({
      provider,
      state: this.state(provider),
      openUntil: e.openUntil,
      failures: e.failures.length,
      lastError: e.lastError,
    }));
  }
}
