import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { checkSupabaseEnv } from "@/lib/env";

let browserClient: SupabaseClient<Database> | null = null;

/**
 * Browser Supabase client (singleton). Sessions are stored in cookies so the
 * middleware and server components see the same session.
 * Returns null when Supabase is not configured.
 */
export function getSupabaseBrowserClient(): SupabaseClient<Database> | null {
  const status = checkSupabaseEnv();
  if (!status.ok) return null;
  if (!browserClient) {
    browserClient = createBrowserClient<Database>(status.env.url, status.env.key);
  }
  return browserClient;
}
