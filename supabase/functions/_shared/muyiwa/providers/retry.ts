// Bounded retry with exponential backoff and full jitter, for IDEMPOTENT calls only.
// Interpreting a message has no side effects, so it may be retried; anything that
// writes (database operations, confirmations) never goes through here.
import { retryable, type ProviderError } from "./contracts.ts";

export type RetryPolicy = { attempts: number; baseMs: number; maxMs: number };
export const DEFAULT_RETRY: RetryPolicy = { attempts: 2, baseMs: 250, maxMs: 1200 };

export type Attempt<T> = { ok: true; value: T } | { ok: false; error: ProviderError };

export function backoffMs(attempt: number, p: RetryPolicy, random: () => number = Math.random): number {
  const cap = Math.min(p.maxMs, p.baseMs * 2 ** attempt);
  return Math.round(random() * cap);
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const h = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(h);
      resolve();
    }, { once: true });
  });

/**
 * Runs `fn` up to `policy.attempts` times while the failure is transient and the
 * deadline allows. Never retries after the trader cancelled.
 */
export async function withRetry<T>(
  fn: () => Promise<Attempt<T>>,
  opts: { policy?: RetryPolicy; deadline: number; signal?: AbortSignal; now?: () => number; random?: () => number },
): Promise<Attempt<T>> {
  const policy = opts.policy ?? DEFAULT_RETRY;
  const now = opts.now ?? Date.now;
  let last: Attempt<T> = { ok: false, error: { kind: "network" } };
  for (let i = 0; i < policy.attempts; i++) {
    if (opts.signal?.aborted) return { ok: false, error: { kind: "cancelled" } };
    last = await fn();
    if (last.ok || !retryable(last.error) || i === policy.attempts - 1) return last;
    const wait = last.error.retryAfterMs ?? backoffMs(i, policy, opts.random);
    if (now() + wait + 1500 > opts.deadline) return last; // not enough time left for another try
    await sleep(wait, opts.signal);
  }
  return last;
}
