"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

const BUSINESS_TYPES = [
  "Provisions",
  "Foodstuff",
  "Fabrics & clothing",
  "Phones & accessories",
  "Cosmetics",
  "Building materials",
  "Food & drinks",
];

type FormError = { message: string; sessionExpired?: boolean };

function toFormError(error: { code?: string; message: string }): FormError {
  if (error.code === "28000" || error.code === "PGRST301" || /jwt|not authenticated/i.test(error.message)) {
    return { message: "Your session has ended. Please sign in again to continue.", sessionExpired: true };
  }
  if (error.code === "22023") return { message: error.message }; // validation messages written for users
  if (/failed to fetch|network/i.test(error.message)) {
    return { message: "Couldn't reach the server. Check your connection and try again." };
  }
  return { message: "We couldn't create your business. Please try again." };
}

export function OnboardingForm({ defaultName }: { defaultName: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<FormError | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return; // ignore double submits (the database is idempotent too)
    setError(null);

    const form = new FormData(e.currentTarget);
    const fullName = String(form.get("fullName") ?? "").trim();
    const businessName = String(form.get("businessName") ?? "").trim();
    const businessType = String(form.get("businessType") ?? "").trim();

    if (!fullName) return setError({ message: "Please enter your name." });
    if (!businessName) return setError({ message: "Please enter your business name." });

    const supabase = getSupabaseBrowserClient();
    if (!supabase) return setError({ message: "Authentication is not configured." });

    setLoading(true);
    const { error: rpcError } = await supabase.rpc("create_business", {
      p_full_name: fullName,
      p_business_name: businessName,
      p_business_type: businessType || null,
    });

    if (rpcError) {
      setError(toFormError(rpcError));
      setLoading(false);
      return;
    }

    // The server re-checks membership before showing the app.
    router.replace("/home");
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {error && (
        <Notice tone="danger">
          {error.message}
          {error.sessionExpired && (
            <>
              {" "}
              <Link href="/login?next=%2Fonboarding" className="font-medium underline">
                Sign in
              </Link>
            </>
          )}
        </Notice>
      )}

      <Input label="Your name" name="fullName" defaultValue={defaultName} autoComplete="name" required maxLength={120} />
      <Input
        label="Business name"
        name="businessName"
        placeholder="e.g. Mama Bisi Provisions"
        autoComplete="organization"
        required
        maxLength={120}
      />
      <Input
        label="Business type (optional)"
        name="businessType"
        list="business-types"
        placeholder="e.g. Provisions"
        maxLength={80}
      />
      <datalist id="business-types">
        {BUSINESS_TYPES.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>

      <p className="text-xs text-ink-muted">Amounts will be kept in Nigerian Naira (₦).</p>

      <Button type="submit" className="w-full" loading={loading}>
        {loading ? "Setting up your shop…" : "Continue to MTA"}
      </Button>
    </form>
  );
}
