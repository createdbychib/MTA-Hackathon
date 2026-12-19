import type { Metadata } from "next";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { RecordsView, type RecordTab } from "@/components/records/records-view";
import { getAccountContext } from "@/lib/data/account";
import { loadCustomerBalances, loadHistory, loadProductsForSale } from "@/lib/data/ledger";

export const metadata: Metadata = { title: "Records" };

const TABS: RecordTab[] = ["sales", "expenses", "repayments"];

export default async function RecordsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  const initialTab = TABS.includes(tab as RecordTab) ? (tab as RecordTab) : "sales";
  const account = await getAccountContext();

  const header = <PageHeader title="Records" description="Your sales, expenses and repayments in one place." />;

  if (account.status !== "ready") {
    // Local preview without Supabase: show the structure, never invented data.
    return (
      <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 md:px-8 md:py-8">
        {header}
        <Notice tone="warning">Connect Supabase to record and view sales, expenses and repayments.</Notice>
      </div>
    );
  }

  const id = account.business.id;
  const [sales, expenses, repayments, balances, products] = await Promise.all([
    loadHistory(id, "sale"),
    loadHistory(id, "expense"),
    loadHistory(id, "repayment"),
    loadCustomerBalances(id),
    loadProductsForSale(id),
  ]);
  const failed = [sales, expenses, repayments, balances].find((r) => !r.ok);
  const customerRows = balances.ok ? balances.data : [];

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 md:px-8 md:py-8">
      {header}
      {failed && !failed.ok && <Notice tone="danger">{failed.message}</Notice>}
      <RecordsView
        businessId={id}
        initialTab={initialTab}
        sales={sales.ok ? sales.data : []}
        expenses={expenses.ok ? expenses.data : []}
        repayments={repayments.ok ? repayments.data : []}
        customers={customerRows.map((c) => ({ id: c.customer_id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name))}
        debtors={customerRows
          .filter((c) => c.outstanding_kobo > 0)
          .map((c) => ({ id: c.customer_id, name: c.name, outstanding_kobo: c.outstanding_kobo }))}
        products={products}
      />
    </div>
  );
}
