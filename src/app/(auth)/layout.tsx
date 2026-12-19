import { Wordmark } from "@/components/layout/wordmark";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex justify-center">
          <Wordmark showFullName />
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)] sm:p-7">
          {children}
        </div>
        <p className="mt-6 text-center text-xs text-ink-subtle">
          Keep your shop&apos;s sales, expenses and debts with Muyiwa.
        </p>
      </div>
    </div>
  );
}
