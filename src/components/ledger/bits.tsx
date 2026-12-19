import { CheckCircle2 } from "lucide-react";
import { STATUS_LABEL } from "@/lib/ledger/shared";
import { cn, formatKobo } from "@/lib/utils";
import type { PaymentStatus } from "@/types/database";

const STATUS_STYLE: Record<PaymentStatus, string> = {
  paid: "bg-brand-50 text-brand-700 ring-brand-200",
  partial: "bg-warning-50 text-warning-700 ring-warning-200",
  unpaid: "bg-danger-50 text-danger-700 ring-danger-200",
  reversed: "bg-canvas text-ink-subtle ring-line line-through",
};

export function StatusBadge({ status }: { status: PaymentStatus }) {
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", STATUS_STYLE[status])}>
      {STATUS_LABEL[status]}
    </span>
  );
}

export function ReversedBadge() {
  return (
    <span className="inline-flex items-center rounded-full bg-canvas px-2 py-0.5 text-[11px] font-medium text-ink-subtle ring-1 ring-line">
      Reversed
    </span>
  );
}

/** A label/value row used in review and success summaries. */
export function SummaryRow({
  label,
  kobo,
  text,
  strong,
  tone,
}: {
  label: string;
  kobo?: number;
  text?: string;
  strong?: boolean;
  tone?: "danger" | "brand";
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd
        className={cn(
          "tabular text-right text-sm",
          strong && "font-semibold",
          tone === "danger" ? "text-danger-700" : tone === "brand" ? "text-brand-700" : "text-ink",
        )}
      >
        {kobo !== undefined ? formatKobo(kobo) : text}
      </dd>
    </div>
  );
}

/** Success panel shown only after the database confirms the write. */
export function SavedPanel({
  title,
  reference,
  replayed,
  children,
}: {
  title: string;
  reference: string;
  replayed: boolean;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center gap-3">
        <CheckCircle2 className="h-8 w-8 shrink-0 text-brand-600" aria-hidden />
        <div>
          <p className="text-base font-semibold text-ink">{title}</p>
          <p className="text-sm text-ink-muted">
            Reference <span className="font-mono font-medium text-ink">{reference}</span> · saved in your records
          </p>
        </div>
      </div>
      {replayed && (
        <p className="mt-3 rounded-lg bg-canvas px-3 py-2 text-xs text-ink-muted">
          This was already saved from an earlier attempt, so it was not recorded twice.
        </p>
      )}
      <dl className="mt-4 divide-y divide-line rounded-lg border border-line px-3">{children}</dl>
    </div>
  );
}

export function FieldErrors({ errors }: { errors: string[] }) {
  if (errors.length === 0) return null;
  return (
    <ul role="alert" className="mb-4 space-y-1 rounded-lg border border-danger-200 bg-danger-50 px-3 py-2.5 text-sm text-danger-700">
      {errors.map((e) => (
        <li key={e}>• {e}</li>
      ))}
    </ul>
  );
}
