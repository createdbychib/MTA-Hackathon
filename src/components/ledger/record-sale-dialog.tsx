"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { FieldErrors, SavedPanel, StatusBadge, SummaryRow } from "@/components/ledger/bits";
import { useLedgerSubmit } from "@/components/ledger/use-ledger-submit";
import { asResult, lagosToday, type SaleResult } from "@/lib/ledger/shared";
import { koboToInput, milliToQuantity, parseNairaToKobo, parseQuantityMilli, previewLineTotalKobo } from "@/lib/money";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { formatKobo } from "@/lib/utils";

export type SaleCustomerOption = { id: string; name: string };
export type SaleProductOption = { id: string; name: string; unit: string | null; selling_price_kobo: number | null };

type ItemDraft = { key: string; productId: string; description: string; qty: string; price: string };
const NEW_CUSTOMER = "__new__";

const emptyItem = (): ItemDraft => ({ key: crypto.randomUUID(), productId: "", description: "", qty: "1", price: "" });

type Validated = {
  items: { description: string; quantityMilli: number; unitPriceKobo: number; lineKobo: number; productId: string | null }[];
  totalKobo: number;
  paidKobo: number;
};

export function RecordSaleDialog({
  open,
  onClose,
  businessId,
  customers,
  products,
  defaultCustomerId,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  customers: SaleCustomerOption[];
  products: SaleProductOption[];
  defaultCustomerId?: string;
}) {
  const { phase, setPhase, error, result, submit, reset, saving } = useLedgerSubmit<SaleResult>();
  const [items, setItems] = useState<ItemDraft[]>(() => [emptyItem()]);
  const [customer, setCustomer] = useState(defaultCustomerId ?? "");
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [paid, setPaid] = useState("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(lagosToday());
  const [errors, setErrors] = useState<string[]>([]);
  const [validated, setValidated] = useState<Validated | null>(null);

  function clearAll() {
    setItems([emptyItem()]);
    setCustomer(defaultCustomerId ?? "");
    setNewName("");
    setNewPhone("");
    setPaid("");
    setNote("");
    setDate(lagosToday());
    setErrors([]);
    setValidated(null);
    reset();
  }

  function close() {
    if (saving) return;
    clearAll();
    onClose();
  }

  function updateItem(key: string, patch: Partial<ItemDraft>) {
    setItems((list) => list.map((it) => (it.key === key ? { ...it, ...patch } : it)));
  }

  function chooseProduct(key: string, productId: string) {
    const p = products.find((x) => x.id === productId);
    updateItem(key, {
      productId,
      ...(p ? { description: p.name, price: p.selling_price_kobo !== null ? koboToInput(p.selling_price_kobo) : "" } : {}),
    });
  }

  // Preview only (display). The database recomputes everything on save.
  const previewTotal = items.reduce((sum, it) => {
    const q = parseQuantityMilli(it.qty);
    const p = parseNairaToKobo(it.price);
    return q !== null && p !== null ? sum + previewLineTotalKobo(q, p) : sum;
  }, 0);

  function validate(): Validated | null {
    const errs: string[] = [];
    const out: Validated["items"] = [];
    items.forEach((it, i) => {
      const n = items.length > 1 ? ` (item ${i + 1})` : "";
      const q = parseQuantityMilli(it.qty);
      const p = parseNairaToKobo(it.price);
      if (!it.description.trim()) errs.push(`Describe what was sold${n}.`);
      if (q === null) errs.push(`Enter a quantity above 0, up to 3 decimals${n}.`);
      if (p === null) errs.push(`Enter a valid unit price in naira${n}.`);
      if (q !== null && p !== null && it.description.trim()) {
        out.push({
          description: it.description.trim(),
          quantityMilli: q,
          unitPriceKobo: p,
          lineKobo: previewLineTotalKobo(q, p),
          productId: it.productId || null,
        });
      }
    });
    const total = out.reduce((s, x) => s + x.lineKobo, 0);
    const paidKobo = paid.trim() === "" ? null : parseNairaToKobo(paid);
    if (paidKobo === null) errs.push("Enter how much the customer paid now (0 if nothing).");
    if (errs.length === 0 && total <= 0) errs.push("The sale total must be more than ₦0.");
    if (paidKobo !== null && paidKobo > total) errs.push("Amount paid can't be more than the sale total.");
    if (customer === NEW_CUSTOMER && !newName.trim()) errs.push("Enter the new customer's name.");
    if (paidKobo !== null && paidKobo < total && !customer) {
      errs.push("Part of this sale is unpaid — choose who owes it.");
    }
    if (date > lagosToday()) errs.push("Sale date can't be in the future.");
    setErrors(errs);
    return errs.length === 0 && paidKobo !== null ? { items: out, totalKobo: total, paidKobo } : null;
  }

  function toReview(e: React.FormEvent) {
    e.preventDefault();
    const v = validate();
    if (v) {
      setValidated(v);
      setPhase("review");
    }
  }

  function save() {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !validated) return;
    void submit(
      (key) =>
        supabase.rpc("record_sale", {
          p_business_id: businessId,
          p_idempotency_key: key,
          p_items: validated.items.map((it) => ({
            description: it.description,
            quantity: milliToQuantity(it.quantityMilli),
            unit_price_kobo: it.unitPriceKobo,
            ...(it.productId ? { product_id: it.productId } : {}),
          })),
          p_amount_paid_kobo: validated.paidKobo,
          p_customer_id: customer && customer !== NEW_CUSTOMER ? customer : null,
          p_new_customer_name: customer === NEW_CUSTOMER ? newName.trim() : null,
          p_new_customer_phone: customer === NEW_CUSTOMER && newPhone.trim() ? newPhone.trim() : null,
          p_description: note.trim() || null,
          p_transaction_date: date,
        }),
      (data) => asResult<SaleResult>(data as never, "transaction_id"),
    );
  }

  const customerName =
    customer === NEW_CUSTOMER ? `${newName.trim()} (new)` : customers.find((c) => c.id === customer)?.name ?? "Walk-in customer";

  // ── Done ──────────────────────────────────────────────────────────────
  if (phase === "done" && result) {
    return (
      <Dialog
        open={open}
        onClose={close}
        title="Sale recorded"
        footer={
          <>
            <Button variant="secondary" onClick={clearAll}>
              Record another
            </Button>
            <Button onClick={close}>Done</Button>
          </>
        }
      >
        <SavedPanel title={`${formatKobo(result.total_amount_kobo)} sale saved`} reference={result.reference_number} replayed={result.replayed}>
          <SummaryRow label="Customer" text={result.customer_name ?? "Walk-in customer"} />
          <SummaryRow label="Total" kobo={result.total_amount_kobo} strong />
          <SummaryRow label="Paid now" kobo={result.amount_paid_kobo} />
          <SummaryRow label="Outstanding" kobo={result.outstanding_kobo} tone={result.outstanding_kobo > 0 ? "danger" : undefined} strong />
          <div className="flex justify-between py-2">
            <dt className="text-sm text-ink-muted">Status</dt>
            <dd>
              <StatusBadge status={result.payment_status} />
            </dd>
          </div>
        </SavedPanel>
      </Dialog>
    );
  }

  // ── Review ────────────────────────────────────────────────────────────
  if ((phase === "review" || phase === "saving") && validated) {
    const balance = validated.totalKobo - validated.paidKobo;
    return (
      <Dialog
        open={open}
        onClose={close}
        dismissible={!saving}
        title="Confirm sale"
        description="Check the details. Nothing is saved until you confirm."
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
        <ul className="divide-y divide-line rounded-lg border border-line">
          {validated.items.map((it, i) => (
            <li key={i} className="flex justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium text-ink">{it.description}</span>
                <span className="text-xs text-ink-muted">
                  {milliToQuantity(it.quantityMilli)} × {formatKobo(it.unitPriceKobo)}
                </span>
              </span>
              <span className="tabular shrink-0 text-ink">{formatKobo(it.lineKobo)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-3 divide-y divide-line">
          <SummaryRow label="Customer" text={customerName} />
          <SummaryRow label="Date" text={date} />
          <SummaryRow label="Total" kobo={validated.totalKobo} strong />
          <SummaryRow label="Paid now" kobo={validated.paidKobo} />
          <SummaryRow label="To be owed" kobo={balance} tone={balance > 0 ? "danger" : undefined} strong />
        </dl>
        <p className="mt-3 text-xs text-ink-subtle">Estimated. Final amounts are calculated and confirmed by the database.</p>
      </Dialog>
    );
  }

  // ── Edit ──────────────────────────────────────────────────────────────
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Record a sale"
      description="Cash, credit or part-payment."
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="sale-form">
            Review sale
          </Button>
        </>
      }
    >
      <form id="sale-form" onSubmit={toReview} className="space-y-5" noValidate>
        <FieldErrors errors={errors} />

        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-semibold text-ink">Items</legend>
          {items.map((it, i) => (
            <div key={it.key} className="space-y-2 rounded-lg border border-line p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink-subtle">Item {i + 1}</span>
                {items.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setItems((l) => l.filter((x) => x.key !== it.key))}
                    className="flex items-center gap-1 text-xs text-ink-muted hover:text-danger-700"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden /> Remove
                  </button>
                )}
              </div>
              {products.length > 0 && (
                <Select aria-label={`Product for item ${i + 1}`} value={it.productId} onChange={(e) => chooseProduct(it.key, e.target.value)}>
                  <option value="">Type item manually</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              )}
              <Input
                aria-label={`Description for item ${i + 1}`}
                placeholder="What was sold? e.g. Rice (50kg bag)"
                value={it.description}
                maxLength={200}
                onChange={(e) => updateItem(it.key, { description: e.target.value })}
              />
              <div className="grid grid-cols-2 gap-2">
                <Input
                  label="Quantity"
                  inputMode="decimal"
                  value={it.qty}
                  onChange={(e) => updateItem(it.key, { qty: e.target.value })}
                />
                <Input
                  label="Unit price (₦)"
                  inputMode="decimal"
                  placeholder="0"
                  value={it.price}
                  onChange={(e) => updateItem(it.key, { price: e.target.value })}
                />
              </div>
            </div>
          ))}
          {items.length < 50 && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setItems((l) => [...l, emptyItem()])}>
              <Plus className="h-4 w-4" aria-hidden /> Add another item
            </Button>
          )}
          <div className="flex items-baseline justify-between rounded-lg bg-canvas px-3 py-2">
            <span className="text-sm text-ink-muted">Estimated total</span>
            <span className="tabular text-base font-semibold text-ink">{formatKobo(previewTotal)}</span>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-semibold text-ink">Payment</legend>
          <Input label="Amount paid now (₦)" inputMode="decimal" placeholder="0" value={paid} onChange={(e) => setPaid(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setPaid(koboToInput(previewTotal))} disabled={previewTotal <= 0}>
              Paid in full
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => setPaid("0")}>
              Nothing paid (credit)
            </Button>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-semibold text-ink">Customer</legend>
          <Select
            aria-label="Customer"
            value={customer}
            onChange={(e) => setCustomer(e.target.value)}
            hint="Required if any part of the sale is unpaid."
          >
            <option value="">Walk-in (no customer)</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            <option value={NEW_CUSTOMER}>+ New customer…</option>
          </Select>
          {customer === NEW_CUSTOMER && (
            <div className="grid gap-2 sm:grid-cols-2">
              <Input label="Name" value={newName} maxLength={120} onChange={(e) => setNewName(e.target.value)} />
              <Input label="Phone (optional)" inputMode="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
            </div>
          )}
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Date" type="date" value={date} max={lagosToday()} onChange={(e) => setDate(e.target.value)} />
          <Input label="Note (optional)" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </div>
      </form>
    </Dialog>
  );
}
