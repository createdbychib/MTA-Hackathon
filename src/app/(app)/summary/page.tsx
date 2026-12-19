import type { Metadata } from "next";
import { Banknote, HandCoins, Receipt, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/summary/stat-card";
import { InsightsPanel } from "@/components/summary/insights-panel";
import { getAccountContext } from "@/lib/data/account";
import { loadSummary } from "@/lib/data/ledger";
import { formatDate } from "@/lib/ledger/shared";
import { cn, formatKobo } from "@/lib/utils";

export const metadata: Metadata = { title: "Summary" };

const weekday = new Intl.DateTimeFormat("en-NG", { weekday: "short", timeZone: "UTC" });
const longDate = new Intl.DateTimeFormat("en-NG", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-subtle">{children}</h2>;
}

export default async function SummaryPage() {
  const account = await getAccountContext();
  const summary = account.status === "ready" ? await loadSummary(account.business.id) : null;
  const s = summary?.ok ? summary.data : null;

  const asOf = s ? longDate.format(new Date(`${s.as_of}T00:00:00Z`)) : undefined;
  const v = (kobo: number | undefined) => (s && kobo !== undefined ? formatKobo(kobo) : null);
  const unavailable = account.status === "ready" ? "Couldn't load" : "Not yet connected";

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 md:px-8 md:py-8">
      <PageHeader title="Summary" description={asOf ? `${asOf} · Lagos time` : "Today and this week"} />
      {summary && !summary.ok && <Notice tone="danger">{summary.message}</Notice>}
      {account.status !== "ready" && <Notice tone="warning">Connect Supabase to see figures calculated from your records.</Notice>}

      {account.status === "ready" && <InsightsPanel businessId={account.business.id} />}

      <section aria-labelledby="today-heading" className="space-y-3">
        <SectionTitle>
          <span id="today-heading">Today</span>
        </SectionTitle>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard
            label="Sales (revenue)"
            icon={TrendingUp}
            value={v(s?.today.sales_revenue_kobo)}
            unavailableText={unavailable}
            hint={s ? `${s.today.sales_count} ${s.today.sales_count === 1 ? "sale" : "sales"}, cash and credit` : undefined}
          />
          <StatCard
            label="Cash received"
            icon={Banknote}
            value={v(s?.today.cash_received_kobo)}
            unavailableText={unavailable}
            tone="brand"
            hint={s ? `${formatKobo(s.today.paid_at_sale_kobo)} at sale + ${formatKobo(s.today.repayments_received_kobo)} repaid` : undefined}
          />
          <StatCard
            label="Sold on credit"
            icon={Receipt}
            value={v(s?.today.credit_given_kobo)}
            unavailableText={unavailable}
            hint={s ? "Unpaid part of today's sales" : undefined}
          />
          <StatCard label="Expenses" icon={TrendingDown} value={v(s?.today.expenses_kobo)} unavailableText={unavailable} />
        </div>
      </section>

      <section aria-labelledby="debt-heading" className="space-y-3">
        <SectionTitle>
          <span id="debt-heading">Customer debt</span>
        </SectionTitle>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard
            label="Outstanding debt"
            icon={HandCoins}
            value={v(s?.outstanding_debt_kobo)}
            unavailableText={unavailable}
            tone={s && s.outstanding_debt_kobo > 0 ? "danger" : undefined}
            hint={s ? "Owed by all customers now" : undefined}
          />
          <StatCard
            label="Repayments received"
            icon={Wallet}
            value={v(s?.total_repayments_kobo)}
            unavailableText={unavailable}
            hint={s ? "All time" : undefined}
          />
        </div>
      </section>

      <section aria-labelledby="week-heading" className="space-y-3">
        <SectionTitle>
          <span id="week-heading">This week</span>
          {s && (
            <span className="ml-2 font-normal normal-case tracking-normal">
              {formatDate(s.week.from)} – {formatDate(s.week.to)}
            </span>
          )}
        </SectionTitle>
        <Card>
          <div className="grid grid-cols-3 divide-x divide-line border-b border-line">
            {[
              { label: "Sales", kobo: s?.week.sales_revenue_kobo },
              { label: "Cash received", kobo: s?.week.cash_received_kobo },
              { label: "Expenses", kobo: s?.week.expenses_kobo },
            ].map(({ label, kobo }) => (
              <div key={label} className="p-4 sm:p-5">
                <p className="text-xs font-medium text-ink-muted sm:text-sm">{label}</p>
                <p className={cn("tabular mt-1 text-base font-semibold sm:text-xl", s ? "text-ink" : "text-ink-subtle")}>
                  {s && kobo !== undefined ? formatKobo(kobo) : "₦ —"}
                </p>
              </div>
            ))}
          </div>
          {s ? (
            <table className="w-full text-sm">
              <caption className="sr-only">Daily sales and expenses this week</caption>
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-ink-subtle">
                  <th scope="col" className="px-4 py-2 font-medium sm:px-5">Day</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">Sales</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium sm:px-5">Expenses</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {s.week_days.map((d) => (
                  <tr key={d.date} className={cn(d.is_future && "text-ink-subtle", d.date === s.as_of && "bg-brand-50/50")}>
                    <th scope="row" className="px-4 py-2 text-left font-medium sm:px-5">
                      {weekday.format(new Date(`${d.date}T00:00:00Z`))}
                      {d.date === s.as_of && <span className="ml-1.5 text-xs font-normal text-brand-700">today</span>}
                    </th>
                    <td className="tabular px-4 py-2 text-right">{d.is_future ? "—" : formatKobo(d.sales_revenue_kobo)}</td>
                    <td className="tabular px-4 py-2 text-right sm:px-5">{d.is_future ? "—" : formatKobo(d.expenses_kobo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="px-5 py-8 text-center text-sm text-ink-muted">Weekly figures will appear once records can be loaded.</p>
          )}
        </Card>
      </section>

      <section aria-labelledby="profit-heading" className="space-y-3">
        <SectionTitle>
          <span id="profit-heading">Profit</span>
        </SectionTitle>
        <Card className="p-5">
          <p className="tabular text-2xl font-semibold text-ink-subtle">₦ —</p>
          <p className="mt-1 text-sm font-medium text-ink">Not available yet</p>
          <p className="mt-1 text-sm text-ink-muted">
            {s?.profit.reason ??
              "Profit needs the cost of goods sold. Sales revenue is not profit, so MTA won't show a profit figure until it can be calculated reliably."}
          </p>
        </Card>
      </section>
    </div>
  );
}
