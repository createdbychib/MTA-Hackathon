import type { Metadata } from "next";
import { Notice } from "@/components/ui/notice";
import { HomeDashboard } from "@/components/home/home-dashboard";
import { getAccountContext } from "@/lib/data/account";

export const metadata: Metadata = { title: "Home" };

export default async function HomePage() {
  const account = await getAccountContext();
  if (account.status !== "ready") {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8">
        <Notice tone="warning">Connect Supabase and sign in to see yesterday&apos;s sales, your week and stock.</Notice>
      </div>
    );
  }
  return <HomeDashboard businessId={account.business.id} businessName={account.business.business_name} />;
}
