import { NextResponse, type NextRequest } from "next/server";

const SESSION_HEADER = "x-ossz-session";
const NEXT_PATH_HEADER = "x-ossz-next";
const SESSION_QUERY = "_os";
const TOKEN_PATTERN = /^\d+\.[a-f0-9]{16}\.[a-f0-9]{32}$/i;

function buildCleanNextPath(request: NextRequest): string {
  const cleanSearch = new URLSearchParams(request.nextUrl.searchParams);
  cleanSearch.delete(SESSION_QUERY);
  cleanSearch.delete("_rsc");
  const qs = cleanSearch.toString();
  return qs ? `${request.nextUrl.pathname}?${qs}` : request.nextUrl.pathname;
}

/**
 * Next.js 16 request proxy for cross-origin preview iframe compatibility and
 * exact post-login redirect preservation.
 *
 * 1. Attaches `x-ossz-next` containing the exact requested path + query string
 *    (minus internal `_os` / `_rsc` transport params) so protected layouts and
 *    page guards redirect to `/login?next=<exact-section>` instead of a
 *    hardcoded `/admin` dashboard URL.
 * 2. When `COOKIE_CROSS_SITE !== "0"` and an embedded preview iframe strips
 *    third-party cookies, forwards the HMAC-SHA256-signed, nonced session token
 *    from `x-ossz-session` or `?_os=<token>` via internal request header
 *    (always verified with `timingSafeEqual` in `src/lib/auth.ts`).
 *
 * Uses `NextResponse.next()` (never `rewrite`) so no `x-middleware-rewrite`
 * header is emitted on RSC navigations or Server Actions.
 */
export function proxy(request: NextRequest) {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(NEXT_PATH_HEADER, buildCleanNextPath(request));

  if (process.env.COOKIE_CROSS_SITE !== "0") {
    const headerToken = request.headers.get(SESSION_HEADER)?.trim() || null;
    // The `?_os=` URL transport leaks signed session tokens into browser history,
    // access logs and Referer headers. It is now OPT-IN: only forwarded when
    // ALLOW_QUERY_SESSION_TOKEN=1 is set for the embedded-preview use case.
    const queryEnabled = process.env.ALLOW_QUERY_SESSION_TOKEN === "1";
    const queryToken = queryEnabled
      ? request.nextUrl.searchParams.get(SESSION_QUERY)?.trim() || null
      : null;

    const validHeader = headerToken && TOKEN_PATTERN.test(headerToken) ? headerToken : null;
    const validQuery = queryToken && TOKEN_PATTERN.test(queryToken) ? queryToken : null;
    const candidate = validHeader || validQuery;

    if (candidate) {
      requestHeaders.set(SESSION_HEADER, candidate);
      requestHeaders.set("x-ossz-session-source", validHeader ? "header" : "query");
    } else {
      // Strip any malformed header before downstream handlers see it.
      requestHeaders.delete(SESSION_HEADER);
      requestHeaders.delete("x-ossz-session-source");
    }
  }

  return NextResponse.next({
    request: { headers: requestHeaders },
  });
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|api/hero-image|catalogue/|hero/|icons/|uploads/|favicon\\.ico|sw\\.js|manifest\\.webmanifest|logo-ossz\\.png|ossz-logo\\.jpeg|robots\\.txt|sitemap\\.xml).*)",
  ],
};
