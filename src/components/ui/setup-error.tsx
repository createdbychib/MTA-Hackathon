import Link from "next/link";
import { DatabaseZap } from "lucide-react";
import { Wordmark } from "@/components/layout/wordmark";

/** Full-page error for account/database failures (not for empty data). */
export function SetupError({ message, setupHint }: { message: string; setupHint: boolean }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4 py-10">
      <Wordmark showFullName className="mb-8" />
      <div className="w-full max-w-md rounded-[var(--radius-card)] border border-line bg-surface p-6 text-center shadow-[var(--shadow-card)]">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-danger-50 text-danger-700">
          <DatabaseZap className="h-5 w-5" aria-hidden />
        </div>
        <h1 className="text-lg font-semibold text-ink">Something isn&apos;t set up yet</h1>
        <p className="mt-2 text-sm text-ink-muted">{message}</p>
        {setupHint && (
          <p className="mt-3 rounded-lg bg-canvas px-3 py-2 text-left text-xs leading-relaxed text-ink-muted">
            Developer: apply the SQL migrations in <code className="font-mono">supabase/migrations</code> to your
            Supabase project (see README → Database setup), then reload.
          </p>
        )}
        <Link
          href="/assistant"
          className="mt-5 inline-flex h-9 items-center rounded-lg border border-line-strong px-3 text-sm font-medium text-ink hover:bg-canvas"
        >
          Try again
        </Link>
      </div>
    </div>
  );
}
