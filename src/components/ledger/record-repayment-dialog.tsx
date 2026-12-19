"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { FieldErrors, SavedPanel, SummaryRow } from "@/components/ledger/bits";
import { useLedgerSubmit } from "@/components/ledger/use-ledger-submit";
import {
  PAYMENT_METHODS,
  asResult,
  formatDate,
  lagosToday,
  methodLabel,
  toLedgerError,
  type RepaymentResult,
} from "@/lib/ledger/shared";
import { koboToInput, parseNairaToKobo } from "@/lib/money";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { formatKobo } from "@/lib/utils";
import type { HistoryRow, PaymentMethod } from "@/types/database";

export type DebtorOption = { id: string; name: string; outstanding_kobo: number };

export function RecordRepaymentDialog({
  open,
  onClose,
  businessId,
  debtors,
  defaultCustomerId,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  debtors: DebtorOption[];
  defaultCustomerId?: string;
}) {
  const { phase, setPhase, error, result, submit, reset, saving } = useLedgerSubmit<RepaymentResult>();
  const [customerId, setCustomerId] = useState(defaultCustomerId ?? "");
  const [sales, setSales] = useState<HistoryRow[] | null>(null);
  const [salesError, setSalesError] = useState<string | null>(null);
  const [saleId, setSaleId] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod | "">("cash");
  const [date, setDate] = useState(lagosToday());
  const [errors, setErrors] = useState<string[]>([]);
  const [amountKobo, setAmountKobo] = useState(0);

  // Load this customer's open sales from the database (balances computed server-side).
  useEffect(() => {
    if (!open || !customerId) {
      setSales(null);
      return;
    }
    let cancelled = false;
    setSales(null);
    setSalesError(null);
    setSaleId("");
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    void supabase
      .rpc("get_transaction_history", {
        p_business_id: businessId,
        p_kind: "sale",
        p_customer_id: customerId,
        p_only_outstanding: true,
        p_limit: 200,
      })
      .then(({ data, error: e }) => {
        if (cancelled) return;
        if (e) setSalesError(toLedgerError(e).message);
        else {
          const rows = data ?? [];
          setSales(rows);
          if (rows.length === 1) setSaleId(rows[0].id);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, customerId, businessId]);

  const sale = sales?.find((s) => s.id === saleId) ?? null;
  const customerName = debtors.find((d) => d.id === customerId)?.name ?? "";

  function clearAll() {
    setCustomerId(defaultCustomerId ?? "");
    setSaleId("");
    setAmount("");
    setMethod("cash");
    setDate(lagosToday());
    setErrors([]);
    reset();
  }
  function close() {
    if (saving) return;
    clearAll();
    onClose();
  }

  function toReview(e: React.FormEvent) {
    e.preventDefault();
    const errs: string[] = [];
    const kobo = parseNairaToKobo(amount);
    if (!customerId) errs.push("Choose the customer who is paying.");
    if (!sale) errs.push("Choose which sale this payment is for.");
    if (kobo === null || kobo <= 0) errs.push("Enter an amount above ₦0.");
    if (sale && kobo !== null && kobo > (sale.outstanding_kobo ?? 0)) {
      errs.push(`That's more than the ${formatKobo(sale.outstanding_kobo ?? 0)} still owed on ${sale.reference_number}.`);
    }
    if (date > lagosToday()) errs.push("Payment date can't be in the future.");
    setErrors(errs);
    if (errs.length === 0 && kobo !== null) {
      setAmountKobo(kobo);
      setPhase("review");
    }
  }

  function save() {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !sale) return;
    void submit(
      (key) =>
        supabase.rpc("record_repayment", {
          p_business_id: businessId,
          p_idempotency_key: key,
          p_transaction_id: sale.id,
          p_amount_kobo: amountKobo,
          p_payment_method: method || null,
          p_payment_date: date,
          p_customer_id: customerId,
        }),
      (data) => asResult<RepaymentResult>(data as never, "repayment_id"),
    );
  }

  if (phase === "done" && result) {
    return (
      <Dialog
        open={open}
        onClose={close}
        title="Repayment recorded"
        footer={
          <>
            <Button variant="secondary" onClick={clearAll}>
              Record another
            </Button>
            <Button onClick={close}>Done</Button>
          </>
        }
      >
        <SavedPanel title={`${formatKobo(result.amount_kobo)} received`} reference={result.reference_number} replayed={result.replayed}>
          <SummaryRow label="Customer" text={customerName} />
          <SummaryRow label="For sale" text={result.transaction_reference} />
          <SummaryRow label="Left on this sale" kobo={result.sale_outstanding_kobo} strong />
          <SummaryRow
            label={`${customerName || "Customer"} now owes in total`}
            kobo={result.customer_outstanding_kobo}
            tone={result.customer_outstanding_kobo > 0 ? "danger" : "brand"}
            strong
          />
        </SavedPanel>
      </Dialog>
    );
  }

  if ((phase === "review" || phase === "saving") && sale) {
    const left = (sale.outstanding_kobo ?? 0) - amountKobo;
    return (
      <Dialog
        open={open}
        onClose={close}
        dismissible={!saving}
        title="Confirm repayment"
        description="Nothing is saved until you confirm."
        footer={
          <>
            <Button variant="secondary" onClick={() => setPhase("edit")} disabled={saving}>
              Back
            </Button>
            <Button onClick={save} loading={saving}>
              {saving ? "Saving…" : error ? "Retry" : "Confirm & save"}
            </Button>
          </>
        }
      >
        {error && <Notice tone="danger" className="mb-4">{error.message}</Notice>}
        <dl className="divide-y divide-line">
          <SummaryRow label="Customer" text={customerName} />
          <SummaryRow label="For sale" text={`${sale.reference_number} · ${formatDate(sale.occurred_on)}`} />
          <SummaryRow label="Owed on this sale" kobo={sale.outstanding_kobo ?? 0} />
          <SummaryRow label="Paying now" kobo={amountKobo} strong />
          <SummaryRow label="Will be left" kobo={left} tone={left > 0 ? "danger" : "brand"} strong />
          <SummaryRow label="Paid with" text={methodLabel(method || null) ?? "—"} />
          <SummaryRow label="Date" text={date} />
        </dl>
        <p className="mt-3 text-xs text-ink-subtle">Estimated. The database checks the balance again when saving.</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Record a repayment"
      description="Money received against a credit sale."
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="repayment-form" disabled={debtors.length === 0}>
            Review repayment
          </Button>
        </>
      }
    >
      {debtors.length === 0 ? (
        <Notice>No customer owes you money right now. Credit sales with an unpaid balance will appear here.</Notice>
      ) : (
        <form id="repayment-form" onSubmit={toReview} className="space-y-4" noValidate>
          <FieldErrors errors={errors} />
          <Select label="Customer" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
            <option value="">Choose…</option>
            {debtors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} — owes {formatKobo(d.outstanding_kobo)}
              </option>
            ))}
          </Select>

          {customerId && (
            <>
              {salesError && <Notice tone="danger">{salesError}</Notice>}
              {!salesError && sales === null && <p className="text-sm text-ink-muted">Loading open sales…</p>}
              {sales && sales.length === 0 && <Notice>This customer has no unpaid sales.</Notice>}
              {sales && sales.length > 0 && (
                <Select label="For which sale?" value={saleId} onChange={(e) => setSaleId(e.target.value)}>
                  <option value="">Choose…</option>
                  {sales.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.reference_number} · {formatDate(s.occurred_on)} · {formatKobo(s.outstanding_kobo ?? 0)} owed
                    </option>
                  ))}
                </Select>
              )}
            </>
          )}

          {sale && (
            <>
              <Input label="Amount received (₦)" inputMode="decimal" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
              <Button type="button" variant="secondary" size="sm" onClick={() => setAmount(koboToInput(sale.outstanding_kobo ?? 0))}>
                Full balance ({formatKobo(sale.outstanding_kobo ?? 0)})
              </Button>
              <div className="grid gap-3 sm:grid-cols-2">
                <Select label="Paid with" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod | "")}>
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                  <option value="">Not specified</option>
                </Select>
                <Input
                  label="Date"
                  type="date"
                  value={date}
                  min={sale.occurred_on}
                  max={lagosToday()}
                  onChange={(e) => setDate(e.target.value)}
                />
              </div>
            </>
          )}
        </form>
      )}
    </Dialog>
  );
}
