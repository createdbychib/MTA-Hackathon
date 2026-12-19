import "server-only";
import { cache } from "react";
import type { PostgrestError, User } from "@supabase/supabase-js";
import { checkSupabaseEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Business, BusinessRole, Profile } from "@/types/database";

export type AccountProfile = Pick<Profile, "id" | "full_name" | "phone_number" | "preferred_language">;
export type AccountBusiness = Pick<Business, "id" | "business_name" | "business_type" | "currency">;

export type AccountContext =
  | { status: "unconfigured" }
  | { status: "signed_out" }
  | { status: "error"; message: string; setupHint: boolean }
  | { status: "needs_onboarding"; user: User; profile: AccountProfile | null }
  | { status: "ready"; user: User; profile: AccountProfile | null; business: AccountBusiness; role: BusinessRole };

/** Missing table/function ⇒ migrations probably haven't been applied. */
function isMissingSchema(error: PostgrestError): boolean {
  return error.code === "42P01" || error.code === "PGRST205" || error.code === "PGRST202";
}

function toError(error: PostgrestError): AccountContext {
  return {
    status: "error",
    setupHint: isMissingSchema(error),
    message: isMissingSchema(error)
      ? "MTA's database tables were not found."
      : "We couldn't load your account. Please try again.",
  };
}

/**
 * Resolves who the user is and which business they can act for.
 * Everything is read with the user's own session, so RLS decides what is visible.
 * Cached per request (layout + page share one lookup).
 */
export const getAccountContext = cache(async (): Promise<AccountContext> => {
  if (!checkSupabaseEnv().ok) return { status: "unconfigured" };

  const supabase = await createSupabaseServerClient();
  if (!supabase) return { status: "unconfigured" };

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) return { status: "signed_out" };
  const user = userData.user;

  const [profileResult, membershipResult] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, full_name, phone_number, preferred_language")
      .eq("id", user.id)
      .maybeSingle(),
    supabase
      .from("business_members")
      .select("role, created_at, business:businesses(id, business_name, business_type, currency)")
      .eq("user_id", user.id)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);

  if (profileResult.error) return toError(profileResult.error);
  if (membershipResult.error) return toError(membershipResult.error);

  // A missing profile is tolerated: create_business() creates it during onboarding.
  const profile = profileResult.data;
  const membership = membershipResult.data;

  if (!membership || !membership.business) {
    return { status: "needs_onboarding", user, profile };
  }

  return { status: "ready", user, profile, business: membership.business, role: membership.role };
});
