import { NextResponse, type NextRequest } from "next/server";

/**
 * Session token transport for browsers that refuse cookies in a third-party
 * context (the embedded preview frame).
 *
 * When a request arrives carrying `?st=`, and no session cookie made it through
 * to us, we forward the token to the application as an internal request header.
 * This is the only place that has to know the token lives in the URL — the
 * application reads one header and cannot tell the difference.
 *
 * The header is set on the *request* only; it is never echoed back to the
 * browser.
 */
export function middleware(req: NextRequest) {
  const st = req.nextUrl.searchParams.get("st");
  if (!st) return NextResponse.next();

  const hasCookie = req.cookies.has("ossz_session");
  if (hasCookie) return NextResponse.next();

  const headers = new Headers(req.headers);
  headers.set("x-ossz-session", st);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Everything except build output and static assets.
  matcher: ["/((?!_next/static|_next/image|favicon\\.png|icons/|sw\\.js|manifest\\.webmanifest).*)"],
};
