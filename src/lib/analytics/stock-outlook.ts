import { addDays } from "./ranges.ts";

const MIN_SOLD_FOR_FORECAST = 3; // units sold in 30 days before a "days left" estimate is worth showing

export type OutlookInput = { stock: number | null; status: "out" | "low" | "ok" | "unknown"; days_of_cover: number | null; sold_last_30_days: number };

/** Honest stock outlook for one product: stock ÷ the 30-day average daily sales, or the reason there is no estimate. */
export function stockOutlook(r: OutlookInput, today: string): { text: string; tone: "bad" | "warn" | "ok" | "muted"; stockoutDate: string | null } {
  if (r.stock === null || r.status === "unknown") return { text: "No stock count yet", tone: "muted", stockoutDate: null };
  if (r.status === "out" || r.stock <= 0) return { text: "Out of stock", tone: "bad", stockoutDate: null };
  if (r.sold_last_30_days < MIN_SOLD_FOR_FORECAST || r.days_of_cover === null) return { text: "Not enough sales yet to estimate how long it will last", tone: "muted", stockoutDate: null };
  const days = Math.floor(r.days_of_cover);
  return { text: days <= 0 ? "Likely to run out today at the recent pace" : `About ${days} day${days === 1 ? "" : "s"} left at the recent pace`, tone: days <= 3 ? "bad" : days <= 7 ? "warn" : "ok", stockoutDate: addDays(today, days) };
}
