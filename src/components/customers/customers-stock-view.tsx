"use client";

import { useEffect, useMemo, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import Link from "next/link";
import { ChevronRight, Package, Phone, Plus, Search, SearchX, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AddCustomerDialog } from "@/components/customers/add-customer-dialog";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedTabs, type TabOption } from "@/components/ui/segmented-tabs";
import { formatKobo } from "@/lib/utils";
import type { ProductListItem } from "@/lib/data/catalog";

export type CustomerWithBalance = {
  id: string;
  name: string;
  phone_number: string | null;
  outstanding_kobo: number;
  open_sales_count: number;
};

type Section = "customers" | "stock";

const COPY: Record<Section, { placeholder: string; emptyTitle: string; emptyText: string; noun: string }> = {
  customers: {
    placeholder: "Search customers by name or phone",
    emptyTitle: "No customers yet",
    emptyText:
      "Add the people you sell to. When they buy on credit, what they owe is calculated from their sales and repayments.",
    noun: "customers",
  },
  stock: {
    placeholder: "Search products",
    emptyTitle: "No products yet",
    emptyText: "Tell Muyiwa when stock comes in (\"I received 10 bags of rice\") and it will be listed here after you confirm.",
    noun: "products",
  },
};

const quantityFormatter = new Intl.NumberFormat("en-NG", { maximumFractionDigits: 3 });

function CustomerRow({ customer }: { customer: CustomerWithBalance }) {
  const owes = customer.outstanding_kobo > 0;
  return (
    <li>
      <Link href={`/customers/${customer.id}`} className="flex items-center gap-3 px-5 py-3.5 hover:bg-canvas">
        <div
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-sm font-semibold text-brand-700"
          aria-hidden
        >
          {customer.name.trim().charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-medium text-ink">{customer.name}</p>
          {customer.phone_number ? (
            <p className="mt-0.5 flex items-center gap-1 text-xs text-ink-muted">
              <Phone className="h-3 w-3" aria-hidden />
              {customer.phone_number}
            </p>
          ) : (
            <p className="mt-0.5 text-xs text-ink-subtle">No phone number</p>
          )}
        </div>
        <div className="shrink-0 text-right">
          {owes ? (
            <>
              <p className="tabular text-sm font-semibold text-danger-700">{formatKobo(customer.outstanding_kobo)}</p>
              <p className="text-xs text-ink-subtle">
                owed · {customer.open_sales_count} open {customer.open_sales_count === 1 ? "sale" : "sales"}
              </p>
            </>
          ) : (
            <p className="text-xs text-ink-subtle">Nothing owed</p>
          )}
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden />
      </Link>
    </li>
  );
}

function ProductRow({ product }: { product: ProductListItem }) {
  const { quantity_in_stock: qty, low_stock_threshold: low } = product;
  const isLow = qty !== null && low !== null && qty <= low;
  return (
    <li className="flex items-center gap-3 px-5 py-3.5">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-canvas text-ink-muted ring-1 ring-line">
        <Package className="h-4 w-4" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-medium text-ink">{product.name}</p>
        <p className={isLow ? "mt-0.5 text-xs font-medium text-warning-700" : "mt-0.5 text-xs text-ink-muted"}>
          {qty === null
            ? "Stock not tracked"
            : `${quantityFormatter.format(qty)} in stock${isLow ? " · running low" : ""}`}
        </p>
      </div>
      <div className="shrink-0 text-right">
        <p className="tabular text-sm font-semibold text-ink">
          {product.selling_price_kobo === null ? "—" : formatKobo(product.selling_price_kobo)}
        </p>
        <p className="text-xs text-ink-subtle">{product.unit ? `per ${product.unit}` : "price"}</p>
      </div>
    </li>
  );
}

export function CustomersStockView({
  businessId,
  customers,
  products,
}: {
  businessId: string | null;
  customers: CustomerWithBalance[];
  products: ProductListItem[];
}) {
  const [section, setSection] = useState<Section>("customers");
  const [adding, setAdding] = useState(false);
  const totalOwed = customers.reduce((sum, c) => sum + c.outstanding_kobo, 0);
  const [queries, setQueries] = useState<Record<Section, string>>({ customers: "", stock: "" });
  const query = queries[section].trim().toLowerCase();
  const copy = COPY[section];

  const tabs: TabOption<Section>[] = [
    { value: "customers", label: customers.length ? `Customers (${customers.length})` : "Customers" },
    { value: "stock", label: products.length ? `Stock (${products.length})` : "Stock" },
  ];

  const filteredCustomers = useMemo(
    () =>
      query
        ? customers.filter(
            (c) => c.name.toLowerCase().includes(query) || (c.phone_number ?? "").replace(/\s/g, "").includes(query.replace(/\s/g, "")),
          )
        : customers,
    [customers, query],
  );
  const filteredProducts = useMemo(
    () => (query ? products.filter((p) => p.name.toLowerCase().includes(query)) : products),
    [products, query],
  );

  const total = section === "customers" ? customers.length : products.length;
  const visible = section === "customers" ? filteredCustomers.length : filteredProducts.length;

  return (
    <div className="space-y-4">
      {section === "customers" && totalOwed > 0 && (
        <p className="text-sm text-ink-muted">
          Customers owe you <span className="tabular font-semibold text-danger-700">{formatKobo(totalOwed)}</span> in total.
        </p>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SegmentedTabs options={tabs} value={section} onChange={setSection} label="Section" idPrefix="cs" />
        <div className="relative sm:w-80">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle" aria-hidden />
          <label htmlFor="cs-search" className="sr-only">
            {copy.placeholder}
          </label>
          <input
            id="cs-search"
            type="search"
            value={queries[section]}
            onChange={(e) => setQueries((q) => ({ ...q, [section]: e.target.value }))}
            placeholder={copy.placeholder}
            className="h-10 w-full rounded-lg border border-line-strong bg-surface pl-9 pr-3 text-sm text-ink placeholder:text-ink-subtle focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
          />
        </div>
      </div>
      {section === "customers" && businessId && (
        <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
          <Plus className="h-4 w-4" aria-hidden /> Add customer
        </Button>
      )}

      <Card id={`cs-panel-${section}`} role="tabpanel" aria-labelledby={`cs-tab-${section}`}>
        {total === 0 ? (
          query ? (
            <EmptyState
              icon={SearchX}
              title="No matches"
              description={`Nothing matches “${queries[section].trim()}”. You don't have any ${copy.noun} saved yet.`}
            />
          ) : (
            <EmptyState icon={section === "customers" ? Users : Package} title={copy.emptyTitle} description={copy.emptyText} />
          )
        ) : visible === 0 ? (
          <EmptyState
            icon={SearchX}
            title="No matches"
            description={`No ${copy.noun} match “${queries[section].trim()}”.`}
          />
        ) : (
          <ul className="divide-y divide-line">
            {section === "customers"
              ? filteredCustomers.map((c) => <CustomerRow key={c.id} customer={c} />)
              : filteredProducts.map((p) => <ProductRow key={p.id} product={p} />)}
          </ul>
        )}
      </Card>
      {section === "stock" && businessId && <StockActivity businessId={businessId} />}
      {businessId && <AddCustomerDialog open={adding} onClose={() => setAdding(false)} businessId={businessId} />}
    </div>
  );
}

type Movement = { created_at: string; product_name: string; delta: number; reason: string; quantity_after: number };
const REASON: Record<string, string> = { restock: "came in", sale: "sold", adjustment: "counted / adjusted", manual: "edited", new_product: "added" };

/** The stock log (migration 16): every quantity change, including sales that reduced stock. Read-only. */
function StockActivity({ businessId }: { businessId: string }) {
  const [rows, setRows] = useState<Movement[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    let stop = false;
    void supabase.rpc("get_stock_overview", { p_business_id: businessId }).then(({ data, error }) => {
      if (stop) return;
      if (error || !data) return setFailed(true);
      setRows(((data as unknown as { recent?: Movement[] }).recent ?? []).slice(0, 10));
    });
    return () => {
      stop = true;
    };
  }, [businessId]);
  if (failed) return <p className="text-xs text-ink-muted">Stock history needs the latest database update (migration 16).</p>;
  if (!rows || rows.length === 0) return null;
  return (
    <Card>
      <div className="px-4 py-3">
        <h3 className="text-sm font-semibold text-ink">Recent stock changes</h3>
        <ul className="mt-2 divide-y divide-line">
          {rows.map((r, i) => (
            <li key={i} className="flex items-center justify-between gap-3 py-1.5 text-sm">
              <span className="min-w-0 truncate text-ink">
                {r.product_name} <span className="text-ink-muted">· {REASON[r.reason] ?? r.reason}</span>
              </span>
              <span className="tabular shrink-0 text-right">
                <span className={Number(r.delta) < 0 ? "text-danger-700" : "text-brand-700"}>{Number(r.delta) > 0 ? "+" : ""}{quantityFormatter.format(Number(r.delta))}</span>
                <span className="ml-2 text-xs text-ink-muted">→ {quantityFormatter.format(Number(r.quantity_after))}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}
