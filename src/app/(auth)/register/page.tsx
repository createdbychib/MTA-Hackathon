import type { Metadata } from "next";
import { AuthForm } from "@/components/auth/auth-form";
import { checkSupabaseEnv } from "@/lib/env";

export const metadata: Metadata = { title: "Create account" };

export default function RegisterPage() {
  const status = checkSupabaseEnv();
  return (
    <>
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">Step 1 of 2</p>
        <h1 className="mt-1 text-xl font-semibold tracking-tight text-ink">Create your account</h1>
        <p className="mt-1 text-sm text-ink-muted">Start keeping your shop records with Muyiwa.</p>
      </div>
      <AuthForm mode="register" configError={status.ok ? undefined : status.reason} />
    </>
  );
}
