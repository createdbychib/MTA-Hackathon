"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { FieldErrors, SavedPanel, SummaryRow } from "@/components/ledger/bits";
import { useLedgerSubmit } from "@/components/ledger/use-ledger-submit";
import {
  EXPENSE_CATEGORIES,
  PAYMENT_METHODS,
  asResult,
  categoryLabel,
  lagosToday,
  methodLabel,
  type ExpenseResult,
} from "@/lib/ledger/shared";
import { parseNairaToKobo } from "@/lib/money";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { formatKobo } from "@/lib/utils";
import type { ExpenseCategory, PaymentMethod } from "@/types/database";

export function RecordExpenseDialog({ open, onClose, businessId }: { open: boolean; onClose: () => void; businessId: string }) {
  const { phase, setPhase, error, result, submit, reset, saving } = useLedgerSubmit<ExpenseResult>();
  const [category, setCategory] = useState<ExpenseCategory | "">("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [method, setMethod] = useState<PaymentMethod | "">("cash");
  const [date, setDate] = useState(lagosToday());
  const [errors, setErrors] = useState<string[]>([]);
  const [amountKobo, setAmountKobo] = useState(0);

  function clearAll() {
    setCategory("");
    setAmount("");
    setDescription("");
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
    if (!category) errs.push("Choose a category.");
    if (kobo === null || kobo <= 0) errs.push("Enter an amount above ₦0.");
    if (category === "other" && !description.trim()) errs.push('Describe what this "Other" expense was for.');
    if (date > lagosToday()) errs.push("Expense date can't be in the future.");
    setErrors(errs);
    if (errs.length === 0 && kobo !== null) {
      setAmountKobo(kobo);
      setPhase("review");
    }
  }

  function save() {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !category) return;
    void submit(
      (key) =>
        supabase.rpc("record_expense", {
          p_business_id: businessId,
          p_idempotency_key: key,
          p_category: category,
          p_amount_kobo: amountKobo,
          p_description: description.trim() || null,
          p_payment_method: method || null,
          p_expense_date: date,
        }),
      (data) => asResult<ExpenseResult>(data as never, "expense_id"),
    );
  }

  if (phase === "done" && result) {
    return (
      <Dialog
        open={open}
        onClose={close}
        title="Expense recorded"
        footer={
          <>
            <Button variant="secondary" onClick={clearAll}>
              Record another
            </Button>
            <Button onClick={close}>Done</Button>
          </>
        }
      >
        <SavedPanel title={`${formatKobo(result.amount_kobo)} expense saved`} reference={result.reference_number} replayed={result.replayed}>
          <SummaryRow label="Category" text={categoryLabel(result.category)} />
          <SummaryRow label="Date" text={result.expense_date} />
          <SummaryRow label="Amount" kobo={result.amount_kobo} strong />
        </SavedPanel>
      </Dialog>
    );
  }

  if (phase === "review" || phase === "saving") {
    return (
      <Dialog
        open={open}
        onClose={close}
        dismissible={!saving}
        title="Confirm expense"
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
          <SummaryRow label="Category" text={categoryLabel(category || null)} />
          {description.trim() && <SummaryRow label="Description" text={description.trim()} />}
          <SummaryRow label="Paid with" text={methodLabel(method || null) ?? "—"} />
          <SummaryRow label="Date" text={date} />
          <SummaryRow label="Amount" kobo={amountKobo} strong />
        </dl>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Record an expense"
      description="Money spent on the business."
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="expense-form">
            Review expense
          </Button>
        </>
      }
    >
      <form id="expense-form" onSubmit={toReview} className="space-y-4" noValidate>
        <FieldErrors errors={errors} />
        <Select label="Category" value={category} onChange={(e) => setCategory(e.target.value as ExpenseCategory | "")}>
          <option value="">Choose…</option>
          {EXPENSE_CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </Select>
        <Input label="Amount (₦)" inputMode="decimal" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <Input
          label={category === "other" ? "Description" : "Description (optional)"}
          placeholder="e.g. Okada to Oja Oba market"
          value={description}
          maxLength={500}
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="Paid with" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod | "")}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
            <option value="">Not specified</option>
          </Select>
          <Input label="Date" type="date" value={date} max={lagosToday()} onChange={(e) => setDate(e.target.value)} />
        </div>
      </form>
    </Dialog>
  );
}
