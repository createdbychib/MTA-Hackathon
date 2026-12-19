"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export type Loaded<T> = {
  data: T | null;
  /** True only when `data` was loaded for the current key and no refresh has failed since. */
  fresh: boolean;
  /** `data` belongs to the current key (a later refresh may have failed); false when it is left over from the previous filters. */
  matches: boolean;
  loading: boolean;
  /** A refresh failed; `data` (if any) is the last good result and is shown as stale. */
  error: string | null;
  reload: () => void;
};

/** Loads on key change; keeps the last good result while loading or after a failed refresh; ignores out-of-order replies. */
export function useLoad<T>(key: string | null, load: () => Promise<T>): Loaded<T> {
  const [s, set] = useState<{ data: T | null; dataKey: string | null; loading: boolean; error: string | null }>({ data: null, dataKey: null, loading: key !== null, error: null });
  const seq = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (key === null) return;
    const id = ++seq.current;
    set((p) => ({ ...p, loading: true, error: null }));
    loadRef
      .current()
      .then((data) => { if (id === seq.current) set({ data, dataKey: key, loading: false, error: null }); })
      .catch((e: unknown) => { if (id === seq.current) set((p) => ({ ...p, loading: false, error: e instanceof Error ? e.message : "We couldn't load this right now." })); });
  }, [key, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: s.data, fresh: s.dataKey === key && !s.error, matches: s.data !== null && s.dataKey === key, loading: s.loading, error: s.error, reload };
}
