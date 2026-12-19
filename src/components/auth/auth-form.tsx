"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { safeNextPath } from "@/lib/utils";

type Mode = "login" | "register";

const MIN_PASSWORD = 8;

function friendlyError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "Email or password is incorrect.";
  if (m.includes("email not confirmed")) return "Please confirm your email address first — check your inbox.";
  if (m.includes("already registered")) return "An account with this email already exists. Try signing in.";
  if (m.includes("failed to fetch") || m.includes("network"))
    return "Couldn't reach the server. Check your internet connection and try again.";
  return message;
}

export function AuthForm({
  mode,
  next,
  initialError,
  configError,
}: {
  mode: Mode;
  next?: string;
  initialError?: string;
  configError?: string;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [confirmEmail, setConfirmEmail] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError("Authentication is not configured yet.");
      return;
    }

    const form = new FormData(e.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const fullName = String(form.get("fullName") ?? "").trim();

    if (mode === "register") {
      if (!fullName) return setError("Please enter your name.");
      if (password.length < MIN_PASSWORD) return setError(`Password must be at least ${MIN_PASSWORD} characters.`);
    }

    setLoading(true);
    try {
      if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        router.replace(safeNextPath(next));
        router.refresh();
        return; // keep loading state during navigation
      }

      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: { full_name: fullName },
          emailRedirectTo: `${window.location.origin}/auth/callback`,
        },
      });
      if (error) throw error;

      if (data.session) {
        router.replace("/onboarding");
        router.refresh();
        return;
      }
      // Email confirmation is enabled in Supabase.
      setConfirmEmail(email);
      setLoading(false);
    } catch (err) {
      setError(friendlyError(err instanceof Error ? err.message : "Something went wrong."));
      setLoading(false);
    }
  }

  if (confirmEmail) {
    return (
      <div className="text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-brand-50 text-brand-700">
          <MailCheck className="h-6 w-6" aria-hidden />
        </div>
        <h2 className="text-lg font-semibold text-ink">Check your email</h2>
        <p className="mt-2 text-sm text-ink-muted">
          We sent a confirmation link to <span className="font-medium text-ink">{confirmEmail}</span>. Open it to
          activate your account, then sign in to set up your business.
        </p>
        <Link href="/login" className="mt-6 inline-block text-sm font-medium text-brand-700 hover:underline">
          Back to sign in
        </Link>
      </div>
    );
  }

  const isRegister = mode === "register";

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate={false}>
      {configError && <Notice tone="warning">{configError}</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}

      {isRegister && (
        <Input label="Your name" name="fullName" autoComplete="name" required placeholder="e.g. Adebayo Okafor" />
      )}
      <Input label="Email" name="email" type="email" autoComplete="email" required placeholder="you@example.com" />
      <Input
        label="Password"
        name="password"
        type="password"
        autoComplete={isRegister ? "new-password" : "current-password"}
        required
        minLength={isRegister ? MIN_PASSWORD : undefined}
        hint={isRegister ? `At least ${MIN_PASSWORD} characters.` : undefined}
      />

      <Button type="submit" className="w-full" loading={loading} disabled={Boolean(configError)}>
        {isRegister ? (loading ? "Creating account…" : "Create account") : loading ? "Signing in…" : "Sign in"}
      </Button>

      <p className="text-center text-sm text-ink-muted">
        {isRegister ? "Already have an account? " : "New to MTA? "}
        <Link
          href={isRegister ? "/login" : "/register"}
          className="font-medium text-brand-700 hover:underline"
        >
          {isRegister ? "Sign in" : "Create an account"}
        </Link>
      </p>
    </form>
  );
}
