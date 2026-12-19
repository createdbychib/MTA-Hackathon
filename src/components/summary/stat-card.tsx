import type { LucideIcon } from "lucide-react";
import { Card } from "@/components/ui/card";

type StatCardProps = {
  label: string;
  icon: LucideIcon;
  /** Pre-formatted value from the database, or null when not available. */
  value: string | null;
  unavailableText?: string;
  /** Short explanation under the value. */
  hint?: string;
  tone?: "danger" | "brand";
};

export function StatCard({ label, icon: Icon, value, unavailableText = "Not yet connected", hint, tone }: StatCardProps) {
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-ink-muted">{label}</p>
        <Icon className="h-4 w-4 text-ink-subtle" aria-hidden />
      </div>
      {value === null ? (
        <>
          <p className="tabular mt-3 text-2xl font-semibold tracking-tight text-ink-subtle" aria-label="No data">
            ₦ —
          </p>
          <p className="mt-1 text-xs text-ink-subtle">{unavailableText}</p>
        </>
      ) : (
        <>
          <p
            className={`tabular mt-3 text-2xl font-semibold tracking-tight ${
              tone === "danger" ? "text-danger-700" : tone === "brand" ? "text-brand-700" : "text-ink"
            }`}
          >
            {value}
          </p>
          {hint && <p className="mt-1 text-xs text-ink-subtle">{hint}</p>}
        </>
      )}
    </Card>
  );
}
