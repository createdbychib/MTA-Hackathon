// Deterministic comparisons. The agent quotes these; it never computes its own.
export type Delta = { current: number; previous: number; change: number; change_pct: number | null; direction: "up" | "down" | "flat" | "new" };

/** change_pct is null when there is no previous figure to compare against (never Infinity or 0). */
export function delta(current: number, previous: number): Delta {
  const change = current - previous;
  if (previous === 0) return { current, previous, change, change_pct: null, direction: current === 0 ? "flat" : "new" };
  const pct = Math.round((change / previous) * 1000) / 10;
  return { current, previous, change, change_pct: pct, direction: change === 0 ? "flat" : change > 0 ? "up" : "down" };
}

export type CategoryChange = { category: string; current: number; previous: number; change: number; change_pct: number | null; share_of_increase_pct: number | null };

/** Per-category change, largest increase first. share_of_increase_pct is each rise's share of all rises. */
export function categoryChanges(current: { category: string; amount_kobo: number }[], previous: { category: string; amount_kobo: number }[]): CategoryChange[] {
  const cats = new Set([...current.map((c) => c.category), ...previous.map((c) => c.category)]);
  const cur = new Map(current.map((c) => [c.category, c.amount_kobo]));
  const prev = new Map(previous.map((c) => [c.category, c.amount_kobo]));
  const rows = [...cats].map((category) => {
    const d = delta(cur.get(category) ?? 0, prev.get(category) ?? 0);
    return { category, current: d.current, previous: d.previous, change: d.change, change_pct: d.change_pct, share_of_increase_pct: null as number | null };
  });
  const rises = rows.filter((r) => r.change > 0).reduce((s, r) => s + r.change, 0);
  for (const r of rows) if (r.change > 0 && rises > 0) r.share_of_increase_pct = Math.round((r.change / rises) * 1000) / 10;
  return rows.sort((a, b) => b.change - a.change || a.category.localeCompare(b.category));
}

/** Calendar helpers (Lagos business dates are plain YYYY-MM-DD strings). */
export function periodLengthDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}
