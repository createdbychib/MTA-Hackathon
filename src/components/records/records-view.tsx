"use client";

import { useState } from "react";
import Link from "next/link";
import { HandCoins, Plus, ShoppingBag, Undo2, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedTabs, type TabOption } from "@/components/ui/segmented-tabs";
import { ReversedBadge, StatusBadge } from "@/components/ledger/bits";
import { RecordExpenseDialog } from "@/components/ledger/record-expense-dialog";
import { RecordRepaymentDialog, type DebtorOption } from "@/components/ledger/record-repayment-dialog";
import { RecordSaleDialog, type SaleCustomerOption, type SaleProductOption } from "@/components/ledger/record-sale-dialog";
import { ReverseDialog, type ReverseTarget } from "@/components/ledger/reverse-dialog";
import { categoryLabel, formatDate, methodLabel } from "@/lib/ledger/shared";
import { cn, formatKobo } from "@/lib/utils";
import type { HistoryRow } from "@/types/database";

export type RecordTab = "sales" | "expenses" | "repayments";

const TABS: TabOption<RecordTab>[] = [
  { value: "sales", label: "Sales" },
  { value: "expenses", label: "Expenses" },
  { value: "repayments", label: "Repayments" },
];

function ReverseButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title="Reverse"
      className="flex h-8 w-8 items-center justify-center rounded-lg text-ink-subtle hover:bg-canvas hover:text-danger-700"
    >
      <Undo2 className="h-4 w-4" aria-hidden />
    </button>
  );
}

function SaleRow({ row, onReverse }: { row: HistoryRow; onReverse: () => void }) {
  const reversed = row.status === "reversed";
  return (
    <li className={cn("flex gap-3 px-4 py-3.5 sm:px-5", reversed && "opacity-60")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-medium text-ink-muted">{row.reference_number}</span>
          {row.payment_status && <StatusBadge status={row.payment_status} />}
        </div>
        <p className="mt-1 truncate text-[15px] font-medium text-ink">
          {row.customer_id ? (
            <Link href={`/customers/${row.customer_id}`} className="hover:underline">
              {row.customer_name}
            </Link>
          ) : (
            "Walk-in customer"
          )}
        </p>
        <p className="truncate text-xs text-ink-muted">
          {formatDate(row.occurred_on)}
          {row.description ? ` · ${row.description}` : ""}
        </p>
      </div>
      <div className="shrink-0 text-right">
        <p className="tabular text-[15px] font-semibold text-ink">{formatKobo(row.amount_kobo)}</p>
        <p className="tabular text-xs text-ink-muted">Paid {formatKobo(row.amount_paid_kobo ?? 0)}</p>
        {!reversed && (row.outstanding_kobo ?? 0) > 0 && (
          <p className="tabular text-xs font-medium text-danger-700">Owes {formatKobo(row.outstanding_kobo ?? 0)}</p>
        )}
      </div>
      <div className="w-8 shrink-0">{!reversed && <ReverseButton onClick={onReverse} label={`Reverse sale ${row.reference_number}`} />}</div>
    </li>
  );
}

function ExpenseRow({ row, onReverse }: { row: HistoryRow; onReverse: () => void }) {
  const reversed = row.status === "reversed";
  return (
    <li className={cn("flex gap-3 px-4 py-3.5 sm:px-5", reversed && "opacity-60")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[15px] font-medium text-ink">{categoryLabel(row.category)}</span>
          {reversed && <ReversedBadge />}
        </div>
        {row.description && <p className="truncate text-sm text-ink-muted">{row.description}</p>}
        <p className="text-xs text-ink-subtle">
          {formatDate(row.occurred_on)} · <span className="font-mono">{row.reference_number}</span>
          {methodLabel(row.payment_method) ? ` · ${methodLabel(row.payment_method)}` : ""}
        </p>
      </div>
      <p className={cn("tabular shrink-0 text-[15px] font-semibold text-ink", reversed && "line-through")}>{formatKobo(row.amount_kobo)}</p>
      <div className="w-8 shrink-0">{!reversed && <ReverseButton onClick={onReverse} label={`Reverse expense ${row.reference_number}`} />}</div>
    </li>
  );
}

function RepaymentRow({ row, onReverse }: { row: HistoryRow; onReverse: () => void }) {
  const reversed = row.status === "reversed";
  return (
    <li className={cn("flex gap-3 px-4 py-3.5 sm:px-5", reversed && "opacity-60")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {row.customer_id && (
            <Link href={`/customers/${row.customer_id}`} className="truncate text-[15px] font-medium text-ink hover:underline">
              {row.customer_name}
            </Link>
          )}
          {reversed && <ReversedBadge />}
        </div>
        <p className="text-xs text-ink-muted">
          For <span className="font-mono">{row.related_reference}</span> · {formatDate(row.occurred_on)}
          {methodLabel(row.payment_method) ? ` · ${methodLabel(row.payment_method)}` : ""}
        </p>
        <p className="font-mono text-[11px] text-ink-subtle">{row.reference_number}</p>
      </div>
      <div className="shrink-0 text-right">
        <p className={cn("tabular text-[15px] font-semibold text-brand-700", reversed && "text-ink line-through")}>
          +{formatKobo(row.amount_kobo)}
        </p>
        {!reversed && row.outstanding_kobo !== null && (
          <p className="tabular text-xs text-ink-muted">
            {row.outstanding_kobo > 0 ? `${formatKobo(row.outstanding_kobo)} left after` : "Sale fully paid"}
          </p>
        )}
      </div>
      <div className="w-8 shrink-0">{!reversed && <ReverseButton onClick={onReverse} label={`Reverse repayment ${row.reference_number}`} />}</div>
    </li>
  );
}

export function RecordsView({
  businessId,
  initialTab,
  sales,
  expenses,
  repayments,
  customers,
  debtors,
  products,
}: {
  businessId: string;
  initialTab: RecordTab;
  sales: HistoryRow[];
  expenses: HistoryRow[];
  repayments: HistoryRow[];
  customers: SaleCustomerOption[];
  debtors: DebtorOption[];
  products: SaleProductOption[];
}) {
  const [tab, setTab] = useState<RecordTab>(initialTab);
  const [dialog, setDialog] = useState<RecordTab | null>(null);
  const [reverseTarget, setReverseTarget] = useState<ReverseTarget | null>(null);

  const reverse = (row: HistoryRow, kind: ReverseTarget["kind"]) =>
    setReverseTarget({ kind, id: row.id, reference: row.reference_number, amountKobo: row.amount_kobo });

  const config = {
    sales: {
      rows: sales,
      action: "Record sale",
      empty: { icon: ShoppingBag, title: "No sales recorded yet", text: "Record a cash, credit or part-paid sale. It will appear here, newest first." },
      render: (r: HistoryRow) => <SaleRow key={r.id} row={r} onReverse={() => reverse(r, "sale")} />,
    },
    expenses: {
      rows: expenses,
      action: "Record expense",
      empty: { icon: Wallet, title: "No expenses recorded yet", text: "Record money spent on transport, rent, stock and more." },
      render: (r: HistoryRow) => <ExpenseRow key={r.id} row={r} onReverse={() => reverse(r, "expense")} />,
    },
    repayments: {
      rows: repayments,
      action: "Record repayment",
      empty: {
        icon: HandCoins,
        title: "No repayments recorded yet",
        text: "When a customer pays back money they owe, record it here against the original sale.",
      },
      render: (r: HistoryRow) => <RepaymentRow key={r.id} row={r} onReverse={() => reverse(r, "repayment")} />,
    },
  }[tab];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SegmentedTabs options={TABS} value={tab} onChange={setTab} label="Record type" idPrefix="records" />
        <Button onClick={() => setDialog(tab)} className="w-full sm:w-auto">
          <Plus className="h-4 w-4" aria-hidden />
          {config.action}
        </Button>
      </div>

      <Card id={`records-panel-${tab}`} role="tabpanel" aria-labelledby={`records-tab-${tab}`}>
        {config.rows.length === 0 ? (
          <EmptyState
            icon={config.empty.icon}
            title={config.empty.title}
            description={config.empty.text}
            action={
              <Button variant="secondary" size="sm" onClick={() => setDialog(tab)}>
                <Plus className="h-4 w-4" aria-hidden /> {config.action}
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-line">{config.rows.map(config.render)}</ul>
        )}
      </Card>
      {config.rows.length >= 100 && <p className="text-center text-xs text-ink-subtle">Showing the latest 100 records.</p>}

      <RecordSaleDialog open={dialog === "sales"} onClose={() => setDialog(null)} businessId={businessId} customers={customers} products={products} />
      <RecordExpenseDialog open={dialog === "expenses"} onClose={() => setDialog(null)} businessId={businessId} />
      <RecordRepaymentDialog open={dialog === "repayments"} onClose={() => setDialog(null)} businessId={businessId} debtors={debtors} />
      <ReverseDialog target={reverseTarget} onClose={() => setReverseTarget(null)} businessId={businessId} />
    </div>
  );
}
