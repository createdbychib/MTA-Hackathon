// One status for everything a tab needs. A tab may load several things (the figures, the trend series, the
// comparison); showing only the first one's state hid failures and gaps in the others (a chart that never
// appeared, a comparison that silently vanished). This pure helper turns the loads a tab uses into the one
// message the trader sees. It has no React in it so it can be tested directly.

/** The wording used when a database read fails for no reason the trader can act on (api.ts maps unknown errors to it). */
export const GENERIC_LOAD_ERROR = "We couldn't load this right now. Please try again.";

export type LoadLike = {
  data: unknown | null;
  /** Loaded for the current filters, with no failed refresh since. */
  fresh: boolean;
  /** `data` was loaded for the filters now selected (even if a later refresh failed). False when it is from an earlier selection. */
  matches: boolean;
  loading: boolean;
  error: string | null;
  reload: () => void;
};

export type LoadStatus =
  /** Everything this tab needs is loaded and current. */
  | { kind: "ready"; dim: false; busy: false }
  /** Something is loading and nothing has been shown for it yet. */
  | { kind: "loading"; dim: false; busy: true }
  /** Figures are shown while newer ones load. */
  | { kind: "updating"; dim: true; busy: true }
  /** A refresh failed and the figures shown are the last good ones for these filters. */
  | { kind: "stale_error"; dim: false; busy: false; reason: "refresh" | "other_filters"; message: string }
  /** Something could not be loaded at all. `partial` means other parts of the page did load. */
  | { kind: "error"; dim: false; busy: false; partial: boolean; message: string };

export function combineLoads(loads: readonly LoadLike[]): LoadStatus & { retry: () => void } {
  const failed = loads.filter((l) => l.error);
  const retry = () => { for (const l of failed) l.reload(); };
  const empty = failed.find((l) => l.data === null);
  if (empty) return { kind: "error", dim: false, busy: false, partial: loads.some((l) => l.data !== null), message: empty.error as string, retry };
  if (failed.length > 0) {
    const reason = failed.every((l) => l.matches) ? "refresh" : "other_filters";
    return { kind: "stale_error", dim: false, busy: false, reason, message: failed[0].error as string, retry };
  }
  if (loads.some((l) => l.loading)) {
    return loads.some((l) => l.data === null) ? { kind: "loading", dim: false, busy: true, retry } : { kind: "updating", dim: true, busy: true, retry };
  }
  // Nothing loading, nothing failed. Data that is not for the current filters can only be a moment between two loads.
  if (loads.some((l) => l.data !== null && !l.fresh)) return { kind: "updating", dim: true, busy: true, retry };
  return { kind: "ready", dim: false, busy: false, retry };
}
