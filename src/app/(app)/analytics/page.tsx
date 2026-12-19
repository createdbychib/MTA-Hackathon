import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/notice";
import { AnalyticsWorkspace } from "@/components/analytics/analytics-workspace";
import { getAccountContext } from "@/lib/data/account";
import { getCatalog } from "@/lib/data/catalog";
import { parseOpenParams } from "@/lib/analytics/open-link";

export const metadata: Metadata = { title: "Analytics" };

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const initial = parseOpenParams(await searchParams);
  const account = await getAccountContext();
  if (account.status !== "ready") {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 md:px-8 md:py-8">
        <PageHeader title="Analytics" description="Trends, products, customers and forecasts from your records." />
        <Notice tone="warning">Connect Supabase to see analytics calculated from your records.</Notice>
      </div>
    );
  }
  const catalog = await getCatalog(account.business.id);
  return (
    <>
      {!catalog.ok && <div className="mx-auto max-w-5xl px-4 pt-6 md:px-8"><Notice tone="warning">Customer and product filters are unavailable right now.</Notice></div>}
      <AnalyticsWorkspace
        businessId={account.business.id}
        initial={initial}
        customers={catalog.ok ? catalog.customers.map((c) => ({ id: c.id, name: c.name })) : []}
        products={catalog.ok ? catalog.products.map((p) => ({ id: p.id, name: p.name })) : []}
      />
    </>
  );
}
