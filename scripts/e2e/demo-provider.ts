// RULE-BASED STAND-IN FOR GEMINI, used only by scripts/e2e/stack.ts for browser testing.
// It maps a few phrases to the structured extraction Gemini would return. It is NOT a language model and tells
// nothing about Gemini's accuracy.
import type { IntentProvider, ProviderRequest, ProviderResult } from "../../supabase/functions/_shared/muyiwa/types.ts";
import { fullExtraction } from "../../tests/muyiwa/fixtures.ts";

const A = (kind: string, period: string, extra: Record<string, unknown> = {}) => ({
  kind, period, compare: null, horizon: null, product: null, topic: null, relation: "new", ...extra,
});

export class DemoProvider implements IntentProvider {
  readonly name = "demo-rules";
  readonly model = "demo-rules";
  async extract(req: ProviderRequest): Promise<ProviderResult> {
    const m = (req.message ?? "").toLowerCase();
    const x = (e: Parameters<typeof fullExtraction>[0]) => ({ ok: true as const, raw: fullExtraction(e) });
    if (/\b(live|today'?s? (rate|price)|dollar rate|exchange rate|news)\b/.test(m)) return x({ intent: "general", live: true });
    if (/capital of|what is inflation|who is|explain what/.test(m)) return x({ intent: "general", answer: "Inflation means prices rise over time, so the same money buys less." });
    if (/forecast|next (week|month)|predict/.test(m)) return x({ intent: "analyze", analysis: A("forecast", "last_30_days", { horizon: "weeks" }) as never });
    if (/compare|better than|worse than|vs\.? last/.test(m)) return x({ intent: "analyze", analysis: A("period_compare", "last_7_days", { compare: "previous_period" }) as never });
    if (/who owes|debtor|owe me/.test(m)) return x({ intent: "analyze", analysis: A("top_debtors", "last_30_days") as never });
    if (/restock|running low|out of stock/.test(m)) return x({ intent: "analyze", analysis: A("restock_list", "last_30_days") as never });
    if (/stopped buying|inactive/.test(m)) return x({ intent: "analyze", analysis: A("inactive_customers", "last_30_days") as never });
    if (/expenses? (go|went|up|change)/.test(m)) return x({ intent: "analyze", analysis: A("expense_change", "last_7_days", { compare: "previous_period" }) as never });
    if (/how did i do|summary|how much did i sell/.test(m)) return x({ intent: "analyze", analysis: A("period_summary", "last_7_days") as never });
    return x({ intent: "unsupported" });
  }
}
