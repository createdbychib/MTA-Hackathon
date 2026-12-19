"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/** Lightweight sign-out for screens outside the app shell (e.g. onboarding). */
export function SignOutLink() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true);
    setFailed(false);
    const { error } = await supabase.auth.signOut();
    if (error) {
      setFailed(true);
      setBusy(false);
      return;
    }
    router.replace("/login");
    router.refresh();
  }

  return (
    <button
      type="button"
      onClick={signOut}
      disabled={busy}
      className="text-xs font-medium text-ink-muted underline-offset-2 hover:text-ink hover:underline disabled:opacity-50"
    >
      {busy ? "Signing out…" : failed ? "Sign-out failed — try again" : "Not you? Sign out"}
    </button>
  );
}
