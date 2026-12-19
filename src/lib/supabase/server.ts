import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { checkSupabaseEnv } from "@/lib/env";
import type { Database } from "@/types/database";

/**
 * Server Supabase client for Server Components, Route Handlers and Server
 * Actions. Uses the signed-in user's session (RLS applies) — never the
 * service-role key. Returns null when Supabase is not configured.
 */
export async function createSupabaseServerClient(): Promise<SupabaseClient<Database> | null> {
  const status = checkSupabaseEnv();
  if (!status.ok) return null;

  const cookieStore = await cookies();

  return createServerClient<Database>(status.env.url, status.env.key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options),
          );
        } catch {
          // Called from a Server Component, where cookies are read-only.
          // The middleware refreshes the session, so this is safe to ignore.
        }
      },
    },
  });
}

/** Returns the verified user (checked against Supabase Auth), or null. */
export async function getCurrentUser(): Promise<User | null> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getUser();
  if (error) return null;
  return data.user;
}
