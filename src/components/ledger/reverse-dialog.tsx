"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { useLedgerSubmit } from "@/components/ledger/use-ledger-submit";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { formatKobo } from "@/lib/utils";

export type ReverseTarget = { kind: "sale" | "repayment" | "expense"; id: string; reference: string; amountKobo: number };

/**
 * Controlled correction: the original record is kept and marked "reversed"
 * with a reason. Balances and summaries then ignore it.
 */
export function ReverseDialog({
  target,
  onClose,
  businessId,
}: {
  target: ReverseTarget | null;
  onClose: () => void;
  businessId: string;
}) {
  const { phase, error, submit, reset, saving } = useLedgerSubmit<true>();
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  function close() {
    if (saving) return;
    setReason("");
    setLocalError(null);
    reset();
    onClose();
  }

  function confirm() {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !target) return;
    if (!reason.trim()) {
      setLocalError("Say why this record is being reversed.");
      return;
    }
    setLocalError(null);
    const r = reason.trim();
    void submit(
      () =>
        target.kind === "sale"
          ? supabase.rpc("reverse_sale", { p_business_id: businessId, p_transaction_id: target.id, p_reason: r })
          : target.kind === "repayment"
            ? supabase.rpc("reverse_repayment", { p_business_id: businessId, p_repayment_id: target.id, p_reason: r })
            : supabase.rpc("reverse_expense", { p_business_id: businessId, p_expense_id: target.id, p_reason: r }),
      () => true as const,
    );
  }

  const noun = target?.kind ?? "record";

  return (
    <Dialog
      open={target !== null}
      onClose={close}
      dismissible={!saving}
      title={phase === "done" ? "Record reversed" : `Reverse ${noun} ${target?.reference ?? ""}`}
      footer={
        phase === "done" ? (
          <Button onClick={close}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={confirm} loading={saving} className="bg-danger-700 hover:bg-danger-700/90">
              {saving ? "Reversing…" : "Reverse"}
            </Button>
          </>
        )
      }
    >
      {phase === "done" ? (
        <p className="text-sm text-ink">
          {target?.reference} is now marked as reversed. It stays in your history but no longer counts in balances or summaries.
        </p>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-ink-muted">
            The original {noun} of <span className="font-medium text-ink">{formatKobo(target?.amountKobo ?? 0)}</span> is kept for
            your records and marked reversed. This can&apos;t be undone.
          </p>
          {(localError || error) && <Notice tone="danger">{localError ?? error?.message}</Notice>}
          <Input label="Reason" placeholder="e.g. Entered twice by mistake" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
    </Dialog>
  );
}
