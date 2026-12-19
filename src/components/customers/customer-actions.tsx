"use client";

import { useState } from "react";
import { HandCoins, ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RecordRepaymentDialog } from "@/components/ledger/record-repayment-dialog";
import { RecordSaleDialog, type SaleProductOption } from "@/components/ledger/record-sale-dialog";

export function CustomerActions({
  businessId,
  customer,
  outstandingKobo,
  products,
}: {
  businessId: string;
  customer: { id: string; name: string };
  outstandingKobo: number;
  products: SaleProductOption[];
}) {
  const [open, setOpen] = useState<"sale" | "repayment" | null>(null);
  return (
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => setOpen("repayment")} disabled={outstandingKobo <= 0}>
        <HandCoins className="h-4 w-4" aria-hidden /> Record repayment
      </Button>
      <Button variant="secondary" onClick={() => setOpen("sale")}>
        <ShoppingBag className="h-4 w-4" aria-hidden /> New sale
      </Button>
      <RecordRepaymentDialog
        open={open === "repayment"}
        onClose={() => setOpen(null)}
        businessId={businessId}
        debtors={outstandingKobo > 0 ? [{ id: customer.id, name: customer.name, outstanding_kobo: outstandingKobo }] : []}
        defaultCustomerId={customer.id}
      />
      <RecordSaleDialog
        open={open === "sale"}
        onClose={() => setOpen(null)}
        businessId={businessId}
        customers={[customer]}
        products={products}
        defaultCustomerId={customer.id}
      />
    </div>
  );
}
