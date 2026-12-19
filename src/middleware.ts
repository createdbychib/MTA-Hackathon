import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

// Edge-runtime middleware (Node.js middleware is not yet supported by the
// Cloudflare OpenNext adapter).
export async function middleware(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|wake/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
