// "Show me my records / customers / stock" — Muyiwa pulls the data into his bubble on whatever page you
// are on, instead of taking you away. Every number comes from the database (same RPCs the pages use,
// with your session: RLS and membership checks apply). Nothing here calculates money.
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { formatKobo } from "@/lib/utils";

import { peekTopic, type PeekTopic } from "./peek-topic";
export { peekTopic, type PeekTopic };
export type PeekRow = { id: string; title: string; sub: string; value: string; tone?: "owed" | "low" | "muted" };
export type Peek = { topic: PeekTopic; title: string; href: string; rows: PeekRow[]; total?: string; empty: string };

export const PEEK_HREF: Record<PeekTopic, string> = {
  records: "/records", sales: "/records", expenses: "/records", repayments: "/records", customers: "/customers", debts: "/customers", stock: "/customers",
};

let bizCache: string | null = null;
async function businessId(): Promise<string | null> {
  if (bizCache) return bizCache;
  const sb = getSupabaseBrowserClient();
  if (!sb) return null;
  const { data } = await sb.from("business_members").select("business_id").limit(1).maybeSingle();
  bizCache = (data as { business_id?: string } | null)?.business_id ?? null;
  return bizCache;
}
const dateLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-NG", { day: "numeric", month: "short" });

export async function loadPeek(topic: PeekTopic): Promise<Peek> {
  const sb = getSupabaseBrowserClient();
  const biz = await businessId();
  if (!sb || !biz) throw new Error("not signed in");
  const href = PEEK_HREF[topic];
  if (topic === "customers" || topic === "debts") {
    const { data, error } = await sb.rpc("get_customer_balances", { p_business_id: biz });
    if (error) throw error;
    const all = (data ?? []).slice().sort((a, b) => b.outstanding_kobo - a.outstanding_kobo);
    const list = topic === "debts" ? all.filter((c) => c.outstanding_kobo > 0) : all;
    const total = list.reduce((s, c) => s + c.outstanding_kobo, 0);
    return {
      topic, href, empty: topic === "debts" ? "Nobody owes you right now." : "No customers yet.",
      title: topic === "debts" ? "Who owes you" : "Your customers",
      rows: list.slice(0, 6).map((c) => ({ id: c.customer_id, title: c.name, sub: c.open_sales_count ? `${c.open_sales_count} open sale${c.open_sales_count === 1 ? "" : "s"}` : "All paid", value: formatKobo(c.outstanding_kobo), tone: c.outstanding_kobo > 0 ? "owed" : "muted" })),
      total: total > 0 ? `${formatKobo(total)} owed in total` : undefined,
    };
  }
  if (topic === "stock") {
    const { data, error } = await sb.rpc("get_stock_overview", { p_business_id: biz });
    if (error) throw error;
    const products = ((data as { products?: { product_id: string; name: string; unit: string | null; quantity: number | null; low: boolean }[] } | null)?.products ?? []);
    return {
      topic, href, empty: "No products yet.", title: "Your stock",
      rows: products.slice(0, 6).map((p) => ({ id: p.product_id, title: p.name, sub: p.low ? "Running low" : "In stock", value: p.quantity === null ? "—" : `${Number(p.quantity)} ${p.unit ?? ""}`.trim(), tone: p.low ? "low" : undefined })),
    };
  }
  const kind = topic === "records" ? "all" : topic === "sales" ? "sale" : topic === "expenses" ? "expense" : "repayment";
  const { data, error } = await sb.rpc("get_transaction_history", { p_business_id: biz, p_kind: kind, p_limit: 6 });
  if (error) throw error;
  const label = { records: "Your latest records", sales: "Your latest sales", expenses: "Your latest expenses", repayments: "Your latest repayments" }[topic];
  return {
    topic, href, empty: "Nothing recorded yet.", title: label,
    rows: (data ?? []).map((r) => ({
      id: r.id,
      title: r.customer_name ?? r.description ?? (r.kind === "expense" ? ((c) => c.charAt(0).toUpperCase() + c.slice(1))((r.category ?? "expense").replace("_", " ")) : "Walk-in customer"),
      sub: `${dateLabel(r.occurred_on)} · ${r.reference_number}${r.status === "reversed" ? " · reversed" : ""}`,
      value: formatKobo(r.amount_kobo),
      tone: r.status === "reversed" ? "muted" : r.kind === "sale" && r.outstanding_kobo && r.outstanding_kobo > 0 ? "owed" : undefined,
    })),
  };
}
