import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { allowUnconfiguredPreview, checkSupabaseEnv } from "@/lib/env";

const AUTH_ROUTES = ["/login", "/register"];
const PUBLIC_PREFIXES = ["/auth/"];
export const DEFAULT_APP_ROUTE = "/home";

function isAuthRoute(pathname: string) {
  return AUTH_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));
}

function isPublicRoute(pathname: string) {
  return isAuthRoute(pathname) || PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
}

/** Redirect while preserving any refreshed auth cookies. */
function redirectWithCookies(request: NextRequest, from: NextResponse, pathname: string, next?: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  url.search = "";
  if (next) url.searchParams.set("next", next);
  const redirect = NextResponse.redirect(url);
  from.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  return redirect;
}

/**
 * Refreshes the Supabase session on every request and guards routes:
 * - signed-out users are sent to /login
 * - signed-in users are kept away from /login and /register
 */
export async function updateSession(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const status = checkSupabaseEnv();

  if (!status.ok) {
    // Local development without credentials: allow the shell to be previewed.
    if (allowUnconfiguredPreview || isPublicRoute(pathname)) return NextResponse.next();
    // Production without credentials: never expose app routes.
    return redirectWithCookies(request, NextResponse.next(), "/login");
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(status.env.url, status.env.key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
        Object.entries(headers ?? {}).forEach(([key, value]) =>
          response.headers.set(key, value),
        );
      },
    },
  });

  // Do not put logic between client creation and getUser(): it refreshes the session.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user && !isPublicRoute(pathname)) {
    const next = pathname === "/" ? undefined : pathname + request.nextUrl.search;
    return redirectWithCookies(request, response, "/login", next);
  }

  if (user && (isAuthRoute(pathname) || pathname === "/")) {
    return redirectWithCookies(request, response, DEFAULT_APP_ROUTE);
  }

  return response;
}
