"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Ellipsis, LogOut, Mic, Keyboard, Settings, X } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { Wordmark } from "@/components/layout/wordmark";
import { MORE_ITEMS, MOBILE_ITEMS, NAV_ITEMS, isActive } from "@/components/layout/nav-items";
import { Notice } from "@/components/ui/notice";
import { MuyiwaProvider } from "@/components/muyiwa/muyiwa-provider";
import { MuyiwaOrb } from "@/components/muyiwa/muyiwa-orb";
import { useMuyiwa } from "@/components/muyiwa/muyiwa-provider";
import { usePrefs } from "@/components/prefs/prefs-provider";
import type { StringKey } from "@/lib/i18n/strings";

const NAV_KEYS: Record<string, StringKey> = { "/home": "nav.home", "/history": "nav.history", "/interpreter": "nav.interpreter", "/assistant": "nav.assistant", "/records": "nav.records", "/customers": "nav.customers", "/summary": "nav.summary", "/analytics": "nav.analytics" };

/** Nav label in the interface language; the assistant's tab shows the name the trader gave it. */
function useNavLabel() {
  const { t, prefs } = usePrefs();
  return (href: string, fallback: string) => (href === "/assistant" ? prefs.assistantName : NAV_KEYS[href] ? t(NAV_KEYS[href]) : fallback);
}

import { cn } from "@/lib/utils";
import type { AccountBusiness } from "@/lib/data/account";

function AccountSection({ compact = false, business }: { compact?: boolean; business: AccountBusiness | null }) {
  const { user, configured, signOut, signingOut, signOutError } = useAuth();

  if (!configured) {
    return compact ? null : (
      <p className="text-xs leading-relaxed text-ink-muted">Preview mode — sign-in is disabled until Supabase is configured.</p>
    );
  }

  if (compact) {
    return (
      <button
        type="button"
        onClick={signOut}
        disabled={signingOut}
        aria-label="Sign out"
        className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink disabled:opacity-50"
      >
        <LogOut className="h-[18px] w-[18px]" aria-hidden />
      </button>
    );
  }

  return (
    <div className="space-y-2">
      {business && (
        <div className="min-w-0">
          <p className="text-xs text-ink-subtle">Business</p>
          <p className="truncate text-sm font-semibold text-ink" title={business.business_name}>
            {business.business_name}
          </p>
        </div>
      )}
      <div className="min-w-0">
        <p className="text-xs text-ink-subtle">Signed in as</p>
        <p className="truncate text-sm font-medium text-ink" title={user?.email ?? undefined}>
          {user?.email ?? "—"}
        </p>
      </div>
      <button
        type="button"
        onClick={signOut}
        disabled={signingOut}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium text-ink-muted hover:bg-canvas hover:text-ink disabled:opacity-50"
      >
        <LogOut className="h-4 w-4" aria-hidden />
        {signingOut ? "Signing out…" : "Sign out"}
      </button>
      {signOutError && <p className="text-xs text-danger-700">{signOutError}</p>}
    </div>
  );
}

export function AppShell({ children, business }: { children: React.ReactNode; business: AccountBusiness | null }) {
  const pathname = usePathname();
  const navLabel = useNavLabel();
  const { t, prefs } = usePrefs();
  const { configured } = useAuth();

  return (
    // Muyiwa (chat + voice) lives here, above the pages, so it survives navigation.
    <MuyiwaProvider configured={configured && business !== null}>
    <div className="app-shell fixed inset-0 flex overflow-hidden">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-surface md:flex">
        <div className="px-5 pb-6 pt-5">
          <Link href="/home" aria-label="MTA home">
            <Wordmark showFullName />
          </Link>
        </div>
        <nav aria-label="Primary" className="flex-1 space-y-1 px-3">
          {NAV_ITEMS.map(({ href, label, description, icon: Icon }) => {
            const active = isActive(pathname, href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "group flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors",
                  active ? "bg-brand-50 text-brand-700" : "text-ink-muted hover:bg-canvas hover:text-ink",
                )}
              >
                <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
                <span className="flex flex-col">
                  <span className={cn("text-sm font-medium", active ? "text-brand-700" : "text-ink")}>{navLabel(href, label)}</span>
                  {prefs.uiLanguage === "en" && <span className="text-xs text-ink-subtle">{description}</span>}
                </span>
              </Link>
            );
          })}
          <Link
            href="/settings"
            aria-current={isActive(pathname, "/settings") ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
              isActive(pathname, "/settings") ? "bg-brand-50 text-brand-700" : "text-ink-muted hover:bg-canvas hover:text-ink",
            )}
          >
            <Settings className="h-[18px] w-[18px] shrink-0" aria-hidden />
            {t("nav.settings")}
          </Link>
        </nav>
        <div className="border-t border-line p-4">
          <AccountSection business={business} />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-line bg-surface px-4 md:hidden">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/home" aria-label="MTA home" className="shrink-0">
              <Wordmark />
            </Link>
            {business && (
              <span className="truncate border-l border-line pl-3 text-sm font-medium text-ink-muted">
                {business.business_name}
              </span>
            )}
          </div>
          <div className="flex items-center">
            <Link href="/settings" aria-label={t("nav.settings")} className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink">
              <Settings className="h-[18px] w-[18px]" aria-hidden />
            </Link>
            <AccountSection compact business={business} />
          </div>
        </header>

        {!configured && (
          <div className="shrink-0 px-4 pt-3 md:px-8">
            <Notice tone="warning">
              Supabase is not configured, so this is a local preview without sign-in. Add your keys to{" "}
              <code className="font-mono text-xs">.env.local</code> and restart to enable authentication.
            </Notice>
          </div>
        )}

        <main className="app-main flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pb-[calc(5.75rem+env(safe-area-inset-bottom))] md:pb-0">{children}</main>

        <MobileNav navLabel={navLabel} />
      </div>
      <MuyiwaOrb />
    </div>
    </MuyiwaProvider>
  );
}

/**
 * Mobile web-app navigation: a floating bar that is fixed to the viewport (the page never scrolls
 * under or with it; only <main> scrolls) plus a round "⋯" button for voice/text mode and the
 * less-used destinations.
 */
function MobileNav({ navLabel }: { navLabel: (href: string, fallback: string) => string }) {
  const pathname = usePathname();
  const { t, prefs, update } = usePrefs();
  const m = useMuyiwa();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);
  const voiceMode = prefs.interactionMode === "voice";
  const setMode = (mode: "voice" | "text") => {
    if (mode === "text" && m.liveMode !== "off") m.endLive();
    update({ interactionMode: mode });
  };
  return (
    <>
      {open && <button type="button" aria-label="Close menu" onClick={() => setOpen(false)} className="fixed inset-0 z-[55] cursor-default bg-black/20 md:hidden" />}
      {open && (
        <div role="menu" aria-label={t("nav.more")} className="fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom))] right-3 z-[60] w-64 rounded-2xl border border-white/40 bg-surface/95 p-2 shadow-2xl backdrop-blur-xl md:hidden">
          <div className="mb-1 grid grid-cols-2 gap-1 rounded-xl bg-canvas p-1" role="group" aria-label="How you talk to Muyiwa">
            {(["voice", "text"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setMode(mode)}
                aria-pressed={prefs.interactionMode === mode}
                className={cn("flex h-10 items-center justify-center gap-1.5 rounded-lg text-sm font-medium transition-colors", prefs.interactionMode === mode ? "bg-brand-600 text-white shadow" : "text-ink-muted")}
              >
                {mode === "voice" ? <Mic className="h-4 w-4" aria-hidden /> : <Keyboard className="h-4 w-4" aria-hidden />}
                {mode === "voice" ? "Voice" : "Text"}
              </button>
            ))}
          </div>
          <p className="px-2 pb-1 pt-0.5 text-[11px] leading-snug text-ink-subtle">{voiceMode ? "Mic and live voice are on." : "Typing only: no mic button, no listening."}</p>
          {MORE_ITEMS.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} role="menuitem" className="flex h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium text-ink hover:bg-canvas">
              <Icon className="h-[18px] w-[18px] text-ink-muted" aria-hidden />
              {navLabel(href, label)}
            </Link>
          ))}
          <Link href="/settings" role="menuitem" className="flex h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium text-ink hover:bg-canvas">
            <Settings className="h-[18px] w-[18px] text-ink-muted" aria-hidden />
            {t("nav.settings")}
          </Link>
        </div>
      )}
      <nav aria-label="Primary" className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex items-center gap-2.5 px-3 pb-[calc(0.6rem+env(safe-area-inset-bottom))] md:hidden">
        <ul className="pointer-events-auto grid flex-1 grid-cols-5 rounded-full border border-white/50 bg-surface/85 p-1.5 shadow-[0_8px_30px_rgba(0,0,0,0.16)] backdrop-blur-xl">
          {MOBILE_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = isActive(pathname, href);
            return (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={active ? "page" : undefined}
                  aria-label={navLabel(href, label)}
                  className={cn("flex h-12 flex-col items-center justify-center gap-0.5 rounded-full transition-colors active:scale-95", active ? "bg-brand-600 text-white" : "text-ink-muted")}
                >
                  <Icon className="h-[19px] w-[19px]" aria-hidden />
                  <span className="max-w-full truncate px-0.5 text-[10px] font-medium leading-none">{navLabel(href, label)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={t("nav.more")}
          className="pointer-events-auto flex h-[3.75rem] w-[3.75rem] shrink-0 items-center justify-center rounded-full border border-white/50 bg-surface/85 text-ink shadow-[0_8px_30px_rgba(0,0,0,0.16)] backdrop-blur-xl active:scale-95"
        >
          {open ? <X className="h-5 w-5" aria-hidden /> : <Ellipsis className="h-5 w-5" aria-hidden />}
        </button>
      </nav>
    </>
  );
}
