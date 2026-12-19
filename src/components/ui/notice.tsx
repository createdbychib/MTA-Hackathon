import { AlertCircle, Info } from "lucide-react";
import { cn } from "@/lib/utils";

type NoticeProps = {
  tone?: "info" | "warning" | "danger";
  children: React.ReactNode;
  className?: string;
};

const tones = {
  info: "border-line bg-canvas text-ink-muted",
  warning: "border-warning-200 bg-warning-50 text-warning-700",
  danger: "border-danger-200 bg-danger-50 text-danger-700",
};

export function Notice({ tone = "info", children, className }: NoticeProps) {
  const Icon = tone === "info" ? Info : AlertCircle;
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn("flex gap-2.5 rounded-lg border px-3 py-2.5 text-sm leading-snug", tones[tone], className)}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}
