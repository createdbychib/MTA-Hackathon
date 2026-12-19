"use client";

// Preferences for the whole app (mounted in the root layout, so the welcome
// screen and sign-in pages use them too). Layers:
//   1. this device: localStorage + the `mta_ui_lang` cookie (so the server can
//      render <html lang> correctly) + a random device id — non-sensitive only;
//   2. the signed-in account: `user_preferences` (migration 10, own-row RLS) —
//      authoritative when present, so a new device or cleared storage restores it.
// First-visit logic (spec scenarios A–E):
//   A new visitor            → nothing stored, not signed in        → welcome
//   B returning, signed in   → account row says onboarding done      → skip
//   C returning, signed out  → this device remembers                 → skip, language restored
//   D account on new device  → account row exists                    → skip
//   E storage cleared        → signed in: restored from the account; signed out: treated as new (A)
// Preferences never grant access to anything; RLS decides that.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { translate, UI_LOCALE, type StringKey, type UiLang, type Vars } from "@/lib/i18n/strings";
import { DEFAULT_PREFS, deviceId, fromRow, loadLocal, saveLocal, toRow, UI_LANG_COOKIE, type KV, type Prefs } from "@/lib/prefs/local";
import { WelcomeScreen } from "@/components/prefs/welcome-screen";
import type { Database } from "@/types/database";

type Sync = "local" | "syncing" | "saved" | "offline";
export type PrefsContextValue = {
  prefs: Prefs;
  ready: boolean;
  sync: Sync;
  /** Interface text in the chosen UI language ({name} = the assistant's name by default). */
  t(key: StringKey, vars?: Vars): string;
  update(patch: Partial<Prefs>): void;
  showWelcome(): void;
  /** The signed-in user (null before sign-in or without Supabase). Keys device-local data per account. */
  userId: string | null;
};

const Ctx = createContext<PrefsContextValue | null>(null);

export function usePrefs(): PrefsContextValue {
  const v = useContext(Ctx);
  if (v) return v;
  // Outside the provider (tests, isolated previews): English defaults, no persistence.
  return {
    prefs: DEFAULT_PREFS,
    ready: true,
    sync: "local",
    t: (k, vars) => translate("en", k, { name: DEFAULT_PREFS.assistantName, ...vars }),
    update: () => {},
    showWelcome: () => {},
    userId: null,
  };
}

function browserKV(): KV | null {
  try {
    const ls = window.localStorage;
    const probe = "__mta_probe";
    ls.setItem(probe, "1");
    ls.removeItem(probe);
    return { get: (k) => ls.getItem(k), set: (k, v) => ls.setItem(k, v), remove: (k) => ls.removeItem(k) };
  } catch {
    return null; // private mode / blocked storage: preferences last for this session only
  }
}

function writeLangCookie(lang: UiLang) {
  try {
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${UI_LANG_COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  } catch {
    /* cookies disabled: the app still works, the server just renders English first */
  }
}

export function PrefsProvider({ initialUiLanguage, children }: { initialUiLanguage: UiLang | null; children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>({ ...DEFAULT_PREFS, uiLanguage: initialUiLanguage ?? "en" });
  const [userId, setUserId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [sync, setSync] = useState<Sync>("local");
  const kvRef = useRef<KV | null>(null);
  const userRef = useRef<string | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const pushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** False until migration 11 (sleep settings) is applied: those fields then stay on this device. */
  const sleepCols = useRef(true);

  const push = useCallback(() => {
    const uid = userRef.current;
    const supabase = getSupabaseBrowserClient();
    if (!uid || !supabase) return;
    if (pushTimer.current) clearTimeout(pushTimer.current);
    setSync("syncing");
    pushTimer.current = setTimeout(async () => {
      const row = toRow(prefsRef.current);
      if (!sleepCols.current) {
        delete row.sleep_after;
        delete row.wake_sensitivity;
      }
      const { error } = await supabase
        .from("user_preferences")
        .upsert({ user_id: uid, ...(row as Omit<Database["public"]["Tables"]["user_preferences"]["Insert"], "user_id">) }, { onConflict: "user_id" });
      setSync(error ? "offline" : "saved");
    }, 600);
  }, []);

  // Load: device first (instant), then the account (authoritative).
  useEffect(() => {
    const kv = browserKV();
    kvRef.current = kv;
    deviceId(kv, () => crypto.randomUUID());
    const local = loadLocal(kv);
    let next = local.known ? local.prefs : { ...DEFAULT_PREFS, uiLanguage: initialUiLanguage ?? "en" };
    if (!local.known && initialUiLanguage) next = { ...next, onboardingCompleted: true }; // cookie survived (scenario C)
    setPrefs(next);
    let cancelled = false;
    void (async () => {
      const supabase = getSupabaseBrowserClient();
      const uid = supabase ? (await supabase.auth.getSession()).data.session?.user.id ?? null : null;
      userRef.current = uid;
      setUserId(uid);
      if (uid && supabase) {
        const base = "ui_language, assistant_name, reply_language, voice_replies, vad_profile, onboarding_completed";
        let { data, error } = await supabase.from("user_preferences").select(`${base}, sleep_after, wake_sensitivity`).maybeSingle();
        if (error?.code === "42703") {
          // Migration 11 not applied yet: everything else still syncs.
          sleepCols.current = false;
          ({ data, error } = await supabase.from("user_preferences").select(base).maybeSingle());
        }
        if (cancelled) return;
        if (!error && data) {
          next = fromRow(data as Record<string, unknown>, next); // scenarios B, D, E
          setSync("saved");
        } else if (!error && !data && (local.known || next.onboardingCompleted)) {
          // First sign-in after choosing on this device: carry the device choices to the account.
          userRef.current = uid;
          prefsRef.current = next;
          push();
        } else if (error) {
          setSync("offline"); // e.g. migration 10 not applied yet: device-only preferences
        }
      }
      if (cancelled) return;
      setPrefs(next);
      saveLocal(kv, next);
      writeLangCookie(next.uiLanguage);
      setWelcome(!next.onboardingCompleted);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.lang = UI_LOCALE[prefs.uiLanguage];
  }, [prefs.uiLanguage]);

  const update = useCallback(
    (patch: Partial<Prefs>) => {
      setPrefs((p) => {
        const next = { ...p, ...patch };
        prefsRef.current = next;
        saveLocal(kvRef.current, next);
        if (patch.uiLanguage) writeLangCookie(next.uiLanguage);
        return next;
      });
      if (userRef.current) push();
    },
    [push],
  );

  const value = useMemo<PrefsContextValue>(
    () => ({
      prefs,
      ready,
      sync,
      t: (k, vars) => translate(prefs.uiLanguage, k, { name: prefs.assistantName, ...vars }),
      update,
      showWelcome: () => setWelcome(true),
      userId,
    }),
    [prefs, ready, sync, update, userId],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {welcome && (
        <WelcomeScreen
          initial={prefs.uiLanguage}
          onDone={(lang) => {
            update({ uiLanguage: lang, onboardingCompleted: true });
            setWelcome(false);
          }}
        />
      )}
    </Ctx.Provider>
  );
}
