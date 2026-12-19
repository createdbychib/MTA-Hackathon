import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SignOutLink } from "@/components/auth/sign-out-link";
import { Wordmark } from "@/components/layout/wordmark";
import { OnboardingForm } from "@/components/onboarding/onboarding-form";
import { SetupError } from "@/components/ui/setup-error";
import { getAccountContext } from "@/lib/data/account";

export const metadata: Metadata = { title: "Set up your business" };
export const dynamic = "force-dynamic";

export default async function OnboardingPage() {
  const account = await getAccountContext();

  if (account.status === "unconfigured" || account.status === "signed_out") redirect("/login?next=%2Fonboarding");
  if (account.status === "ready") redirect("/home");
  if (account.status === "error") return <SetupError message={account.message} setupHint={account.setupHint} />;

  const defaultName =
    account.profile?.full_name ||
    (typeof account.user.user_metadata?.full_name === "string" ? account.user.user_metadata.full_name : "");

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex justify-center">
          <Wordmark showFullName />
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)] sm:p-7">
          <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">Step 2 of 2</p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-ink">Set up your business</h1>
          <p className="mb-6 mt-1 text-sm text-ink-muted">
            Tell Muyiwa a little about your shop. You can change these later.
          </p>
          <OnboardingForm defaultName={defaultName} />
        </div>
        <p className="mt-6 text-center">
          <span className="block text-xs text-ink-subtle">Signed in as {account.user.email}</span>
          <SignOutLink />
        </p>
      </div>
    </div>
  );
}
