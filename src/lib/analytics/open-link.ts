// "Open in Analytics" from a chat answer: the link carries only a view and date range, never amounts.
// The page re-validates everything it reads; a bad link falls back to the defaults.
import { DEFAULT_STATE, type ViewState } from "./definition.ts";
import { daysBetween } from "./ranges.ts";
import type { CompareMode } from "./ranges.ts";

export type AnalyticsTab = "overview" | "trend" | "products" | "customers" | "inventory" | "forecast" | "reports";
const TABS: readonly AnalyticsTab[] = ["overview", "trend", "products", "customers", "inventory", "forecast", "reports"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s: string) => ISO.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const CARD_VIEW_TO_TAB: Record<string, AnalyticsTab> = { overview: "overview", trend: "trend", products: "products", customers: "customers", inventory: "inventory", forecast: "forecast" };

export function openInAnalyticsHref(card: { view: string; period: { from: string; to: string }; compare: { from: string; to: string } | null }): string {
  const q = new URLSearchParams({ tab: CARD_VIEW_TO_TAB[card.view] ?? "overview", from: card.period.from, to: card.period.to });
  if (card.compare) q.set("compare", "previous_period");
  return `/analytics?${q.toString()}`;
}

type Param = string | string[] | undefined;
const one = (v: Param) => (Array.isArray(v) ? v[0] : v) ?? "";

export function parseOpenParams(p: Record<string, Param>): { tab: AnalyticsTab; state: ViewState } {
  const tabRaw = one(p.tab);
  const tab = (TABS as readonly string[]).includes(tabRaw) ? (tabRaw as AnalyticsTab) : "overview";
  const from = one(p.from), to = one(p.to);
  let state: ViewState = DEFAULT_STATE;
  if (validDate(from) && validDate(to) && from <= to && daysBetween(from, to) <= 800) {
    const compare: CompareMode = one(p.compare) === "previous_period" ? "previous_period" : "none";
    state = { ...DEFAULT_STATE, period: { type: "fixed", from, to }, compare };
  }
  return { tab, state };
}
