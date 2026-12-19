import type { Metadata } from "next";
import { AuthForm } from "@/components/auth/auth-form";
import { checkSupabaseEnv } from "@/lib/env";

export const metadata: Metadata = { title: "Sign in" };

const CALLBACK_ERRORS: Record<string, string> = {
  callback: "That sign-in link is invalid or has expired. Please sign in again.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const { next, error } = await searchParams;
  const status = checkSupabaseEnv();

  return (
    <>
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Sign in</h1>
        <p className="mt-1 text-sm text-ink-muted">Welcome back. Sign in to continue to your shop.</p>
      </div>
      <AuthForm
        mode="login"
        next={next}
        initialError={error ? CALLBACK_ERRORS[error] : undefined}
        configError={status.ok ? undefined : status.reason}
      />
    </>
  );
}
