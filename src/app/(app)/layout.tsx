import { redirect } from "next/navigation";
import { AuthProvider } from "@/components/auth/auth-provider";
import { AppShell } from "@/components/layout/app-shell";
import { SetupError } from "@/components/ui/setup-error";
import { allowUnconfiguredPreview } from "@/lib/env";
import { getAccountContext } from "@/lib/data/account";

// Depends on the user's session cookies.
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const account = await getAccountContext();

  switch (account.status) {
    case "unconfigured":
      // Local preview only; production never shows the app without auth.
      if (!allowUnconfiguredPreview) redirect("/login");
      return (
        <AuthProvider initialUser={null}>
          <AppShell business={null}>{children}</AppShell>
        </AuthProvider>
      );
    case "signed_out":
      redirect("/login"); // middleware normally catches this first
    case "needs_onboarding":
      redirect("/onboarding");
    case "error":
      return <SetupError message={account.message} setupHint={account.setupHint} />;
    case "ready":
      return (
        <AuthProvider initialUser={account.user}>
          <AppShell business={account.business}>{children}</AppShell>
        </AuthProvider>
      );
  }
}
