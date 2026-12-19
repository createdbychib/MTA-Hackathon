/**
 * Public Supabase configuration for the browser and server.
 *
 * Only the project URL and the publishable (or legacy anon) key belong here.
 * Secret keys (sb_secret_… / service_role) and the Gemini API key must NEVER
 * be exposed through NEXT_PUBLIC_* variables — they live in Supabase Edge
 * Function secrets only.
 */
export type SupabaseEnv = {
  url: string;
  key: string;
};

export type SupabaseEnvStatus =
  | { ok: true; env: SupabaseEnv }
  | { ok: false; reason: string };

function looksLikeSecretKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  // Legacy JWT-style keys: reject anything whose role claim is service_role.
  const parts = key.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(
        atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")),
      ) as { role?: unknown };
      return payload.role === "service_role";
    } catch {
      return false;
    }
  }
  return false;
}

export function checkSupabaseEnv(): SupabaseEnvStatus {
  // Referenced literally so Next.js can inline them at build time.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = (
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  )?.trim();

  if (!url || !key) {
    return {
      ok: false,
      reason:
        "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY) in .env.local.",
    };
  }

  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("bad protocol");
  } catch {
    return { ok: false, reason: "NEXT_PUBLIC_SUPABASE_URL is not a valid URL." };
  }

  if (looksLikeSecretKey(key)) {
    return {
      ok: false,
      reason:
        "A Supabase secret/service-role key was supplied as a public key. Use the publishable (or anon) key instead.",
    };
  }

  return { ok: true, env: { url, key } };
}

/** True when the app may run without Supabase (local development preview only). */
export const allowUnconfiguredPreview = process.env.NODE_ENV === "development";
