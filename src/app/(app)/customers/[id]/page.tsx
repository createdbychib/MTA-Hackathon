import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, HandCoins, Phone, ShoppingBag } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { ReversedBadge, StatusBadge } from "@/components/ledger/bits";
import { CustomerActions } from "@/components/customers/customer-actions";
import { getAccountContext } from "@/lib/data/account";
import { loadCustomerBalance, loadHistory, loadProductsForSale } from "@/lib/data/ledger";
import { formatDate, methodLabel } from "@/lib/ledger/shared";
import { cn, formatKobo } from "@/lib/utils";

export const metadata: Metadata = { title: "Customer" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Stat({ label, kobo, tone }: { label: string; kobo: number; tone?: "danger" | "brand" }) {
  return (
    <Card className="p-4">
      <p className="text-xs font-medium text-ink-muted">{label}</p>
      <p
        className={cn(
          "tabular mt-1 text-lg font-semibold",
          tone === "danger" ? "text-danger-700" : tone === "brand" ? "text-brand-700" : "text-ink",
        )}
      >
        {formatKobo(kobo)}
      </p>
    </Card>
  );
}

export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();

  const account = await getAccountContext();
  if (account.status !== "ready") redirect("/customers");
  const businessId = account.business.id;

  const [balance, history, products] = await Promise.all([
    loadCustomerBalance(businessId, id),
    loadHistory(businessId, "all", { customerId: id, limit: 200 }),
    loadProductsForSale(businessId),
  ]);
  if (!balance.ok && "notFound" in balance) notFound();

  const back = (
    <Link href="/customers" className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink">
      <ArrowLeft className="h-4 w-4" aria-hidden /> Customers
    </Link>
  );

  if (!balance.ok) {
    return (
      <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-6 md:px-8 md:py-8">
        {back}
        <Notice tone="danger">{balance.message}</Notice>
      </div>
    );
  }

  const b = balance.data;
  const rows = history.ok ? history.data : [];
  const sales = rows.filter((r) => r.kind === "sale");
  const repayments = rows.filter((r) => r.kind === "repayment");

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 md:px-8 md:py-8">
      {back}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">{b.name}</h1>
          {b.phone_number && (
            <a href={`tel:${b.phone_number.replace(/[^\d+]/g, "")}`} className="mt-1 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink">
              <Phone className="h-3.5 w-3.5" aria-hidden /> {b.phone_number}
            </a>
          )}
        </div>
        <CustomerActions businessId={businessId} customer={{ id: b.customer_id, name: b.name }} outstandingKobo={b.outstanding_kobo} products={products} />
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Owes you now" kobo={b.outstanding_kobo} tone={b.outstanding_kobo > 0 ? "danger" : "brand"} />
        <Stat label="Total bought" kobo={b.total_sales_kobo} />
        <Stat label="Bought on credit" kobo={b.credit_given_kobo} />
        <Stat label="Paid back" kobo={b.repaid_kobo} />
      </div>
      <p className="text-xs text-ink-subtle">
        Balance = credit given − repayments, calculated by the database from {b.sales_count} confirmed{" "}
        {b.sales_count === 1 ? "sale" : "sales"}.
      </p>

      {!history.ok && <Notice tone="danger">{history.message}</Notice>}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-subtle">Sales</h2>
        <Card>
          {sales.length === 0 ? (
            <EmptyState icon={ShoppingBag} title="No sales yet" description={`Sales to ${b.name} will appear here.`} />
          ) : (
            <ul className="divide-y divide-line">
              {sales.map((s) => (
                <li key={s.id} className={cn("flex gap-3 px-4 py-3 sm:px-5", s.status === "reversed" && "opacity-60")}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-medium text-ink-muted">{s.reference_number}</span>
                      {s.payment_status && <StatusBadge status={s.payment_status} />}
                    </div>
                    <p className="truncate text-sm text-ink">{s.description}</p>
                    <p className="text-xs text-ink-subtle">{formatDate(s.occurred_on)}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="tabular text-sm font-semibold text-ink">{formatKobo(s.amount_kobo)}</p>
                    {s.status !== "reversed" && (s.outstanding_kobo ?? 0) > 0 && (
                      <p className="tabular text-xs font-medium text-danger-700">Owes {formatKobo(s.outstanding_kobo ?? 0)}</p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-subtle">Repayments</h2>
        <Card>
          {repayments.length === 0 ? (
            <EmptyState icon={HandCoins} title="No repayments yet" description="Money this customer pays back will appear here." />
          ) : (
            <ul className="divide-y divide-line">
              {repayments.map((r) => (
                <li key={r.id} className={cn("flex gap-3 px-4 py-3 sm:px-5", r.status === "reversed" && "opacity-60")}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-medium text-ink-muted">{r.reference_number}</span>
                      {r.status === "reversed" && <ReversedBadge />}
                    </div>
                    <p className="text-xs text-ink-subtle">
                      For <span className="font-mono">{r.related_reference}</span> · {formatDate(r.occurred_on)}
                      {methodLabel(r.payment_method) ? ` · ${methodLabel(r.payment_method)}` : ""}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="tabular text-sm font-semibold text-brand-700">+{formatKobo(r.amount_kobo)}</p>
                    {r.status !== "reversed" && r.outstanding_kobo !== null && (
                      <p className="tabular text-xs text-ink-muted">
                        {r.outstanding_kobo > 0 ? `${formatKobo(r.outstanding_kobo)} left after` : "Sale fully paid"}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>
    </div>
  );
}
