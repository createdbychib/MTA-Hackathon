import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/notice";
import { CustomersStockView } from "@/components/customers/customers-stock-view";
import { getAccountContext } from "@/lib/data/account";
import { getCatalog } from "@/lib/data/catalog";
import { loadCustomerBalances } from "@/lib/data/ledger";

export const metadata: Metadata = { title: "Customers & Stock" };

export default async function CustomersPage() {
  const account = await getAccountContext();
  // The layout guarantees "ready" (or local preview mode without Supabase).
  const ready = account.status === "ready";
  const [catalog, balances] = ready
    ? await Promise.all([getCatalog(account.business.id), loadCustomerBalances(account.business.id)])
    : [null, null];

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 md:px-8 md:py-8">
      <PageHeader title="Customers & Stock" description="The people you sell to and the products you keep." />
      {catalog && !catalog.ok && <Notice tone="danger">{catalog.message}</Notice>}
      {balances && !balances.ok && <Notice tone="danger">{balances.message}</Notice>}
      <CustomersStockView
        businessId={ready ? account.business.id : null}
        customers={
          balances?.ok
            ? balances.data.map((c) => ({
                id: c.customer_id,
                name: c.name,
                phone_number: c.phone_number,
                outstanding_kobo: c.outstanding_kobo,
                open_sales_count: c.open_sales_count,
              }))
            : []
        }
        products={catalog?.ok ? catalog.products : []}
      />
    </div>
  );
}
