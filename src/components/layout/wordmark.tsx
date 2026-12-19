import { cn } from "@/lib/utils";

export function Wordmark({ className, showFullName = false }: { className?: string; showFullName?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-ink text-[11px] font-bold tracking-wider text-white">
        MTA
      </span>
      <span className="flex flex-col leading-none">
        <span className="text-[15px] font-semibold tracking-tight text-ink">MTA</span>
        {showFullName && (
          <span className="mt-1 text-[11px] font-medium text-ink-muted">Multilingual Trader Assistant</span>
        )}
      </span>
    </span>
  );
}
