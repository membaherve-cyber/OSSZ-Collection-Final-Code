import { NextResponse } from "next/server";
import { createHmac, randomBytes } from "node:crypto";

export const dynamic = "force-dynamic";

/**
 * Starts Google OAuth 2.0 (authorization-code flow).
 * Requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (server-side only).
 * If absent, returns a clear "not configured" response instead of crashing.
 */
export async function GET(request: Request) {
  const clientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) {
    return NextResponse.json(
      {
        ok: false,
        code: "google_not_configured",
        message: "Google sign-in is not available yet. Please register with email or WhatsApp.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const url = new URL(request.url);
  const origin = `${url.protocol}//${url.host}`;
  const redirectUri = (process.env.GOOGLE_OAUTH_REDIRECT_URI || `${origin}/api/auth/google/callback`).trim();

  // One-time state nonce, HMAC-signed so it cannot be forged or replayed elsewhere
  const nonce = randomBytes(16).toString("hex");
  const statePayload = `${nonce}.${Date.now()}`;
  const state = `${statePayload}.${createHmac("sha256", process.env.SESSION_SECRET || "ossz-dev-secret").update(statePayload).digest("hex").slice(0, 32)}`;

  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  auth.searchParams.set("client_id", clientId);
  auth.searchParams.set("redirect_uri", redirectUri);
  auth.searchParams.set("response_type", "code");
  auth.searchParams.set("scope", "openid email profile");
  auth.searchParams.set("state", state);
  auth.searchParams.set("access_type", "online");
  auth.searchParams.set("prompt", "select_account");

  const response = NextResponse.redirect(auth.toString());
  response.cookies.set("ossz_oauth_state", state, {
    httpOnly: true,
    path: "/",
    maxAge: 600,
    sameSite: "lax",
    secure: url.protocol === "https:",
  });
  return response;
}
