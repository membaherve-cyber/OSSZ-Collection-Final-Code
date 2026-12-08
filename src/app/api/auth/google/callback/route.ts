import { NextResponse } from "next/server";
import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, or } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import {
  SESSION_COOKIE,
  buildSessionToken,
  cookieFlags,
} from "@/lib/auth";
import { mergeGuestCart, resolvePostAuthTarget } from "@/lib/auth-helpers";
import { linkGuestDataToCustomer } from "@/lib/guest-conversion";

export const dynamic = "force-dynamic";

type GoogleTokenResponse = {
  access_token?: string;
  id_token?: string;
  error?: string;
};

type GoogleTokenInfo = {
  iss?: string;
  aud?: string;
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
  name?: string;
  picture?: string;
  exp?: string;
};

export async function GET(request: Request) {
  const fail = (message: string) =>
    NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(message)}`, request.url));

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const errorParam = url.searchParams.get("error");
  if (errorParam) return fail("Google sign-in was cancelled.");
  if (!code || !state) return fail("Google sign-in failed (missing parameters).");

  // 1) Validate state against signed, single-use cookie
  const cookieState = request.headers.get("cookie")?.match(/ossz_oauth_state=([^;]+)/)?.[1] ?? "";
  const [nonce, ts, sig] = state.split(".");
  const expectedSig = createHmac("sha256", process.env.SESSION_SECRET || "ossz-dev-secret")
    .update(`${nonce}.${ts}`)
    .digest("hex")
    .slice(0, 32);
  const ageMs = Date.now() - Number(ts);
  if (
    !nonce || !ts || !sig ||
    cookieState !== state ||
    !timingSafeEqualBit(expectedSig, sig) ||
    Number.isNaN(ageMs) || ageMs > 10 * 60_000 || ageMs < -60_000
  ) {
    return fail("Google sign-in expired. Please try again.");
  }

  const clientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || "").trim();
  const origin = `${url.protocol}//${url.host}`;
  const redirectUri = (process.env.GOOGLE_OAUTH_REDIRECT_URI || `${origin}/api/auth/google/callback`).trim();
  if (!clientId || !clientSecret) return fail("Google sign-in is not configured.");

  // 2) Exchange code for tokens
  let tokenResponse: GoogleTokenResponse;
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return fail("Google rejected the sign-in. Please try again.");
    tokenResponse = (await res.json()) as GoogleTokenResponse;
  } catch {
    return fail("Could not reach Google. Please check your connection and try again.");
  }
  if (!tokenResponse.id_token) return fail("Google did not return an identity token.");

  // 3) Verify the identity token (signature via Google's tokeninfo endpoint)
  let info: GoogleTokenInfo;
  try {
    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokenResponse.id_token)}`,
      { signal: AbortSignal.timeout(15_000) },
    );
    if (!res.ok) return fail("Could not verify your Google identity.");
    info = (await res.json()) as GoogleTokenInfo;
  } catch {
    return fail("Could not verify your Google identity.");
  }

  const emailVerified = String(info.email_verified) === "true";
  if (!info.email || !emailVerified || info.aud !== clientId) {
    return fail("Your Google account must have a verified email address.");
  }
  const email = info.email.toLowerCase();
  const fullName = String(info.name ?? email.split("@")[0] ?? "Customer").slice(0, 120);
  const googleId = String(info.sub ?? "").trim();
  const pictureUrl = String(info.picture ?? "");

  // 4) Find, link or create the account (transaction, no duplicate customers)
  let userId: number | null = null;
  try {
    userId = await db.transaction(async (tx) => {
      // a) Same Google account seen before
      if (googleId) {
        const byGoogle = (
          await tx.select().from(users).where(eq(users.googleId, googleId)).limit(1)
        )[0];
        if (byGoogle) {
          await tx
            .update(users)
            .set({ emailVerifiedAt: byGoogle.emailVerifiedAt ?? new Date(), isActive: byGoogle.isActive })
            .where(eq(users.id, byGoogle.id));
          return byGoogle.id;
        }
      }

      // b) Account exists with the SAME VERIFIED email -> secure linking
      const byEmail = (
        await tx.select().from(users).where(eq(users.email, email)).limit(1)
      )[0];
      if (byEmail) {
        await tx
          .update(users)
          .set({
            googleId: googleId || byEmail.googleId,
            emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date(),
            registrationMethod: byEmail.registrationMethod || "google",
          })
          .where(eq(users.id, byEmail.id));
        return byEmail.id;
      }

      // c) New account
      const inserted = await tx
        .insert(users)
        .values({
          email,
          fullName,
          role: "customer",
          googleId: googleId || null,
          emailVerifiedAt: new Date(),
          registrationMethod: "google",
          passwordHash: null,
        })
        .returning();
      return inserted[0]?.id ?? null;
    });
  } catch (err) {
    console.error("[ossz] google callback db error:", err);
    return fail("Could not create your account. Please try again.");
  }

  if (!userId) return fail("Could not create your account. Please try again.");

  // 5) Guest → customer conversion (cart, conversations, verified-orders)
  await mergeGuestCart(userId);
  await linkGuestDataToCustomer({ userId, verifiedEmail: email });

  // 6) Fresh session
  const userRow = (await db.select().from(users).where(eq(users.id, userId)).limit(1))[0];
  const token = buildSessionToken(userId);
  const flags = await cookieFlags();
  const redirectTo = resolvePostAuthTarget("/account", "customer");

  const response = NextResponse.redirect(new URL(redirectTo, origin));
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
    sameSite: flags.sameSite,
    secure: flags.secure,
    ...(flags.partitioned ? { partitioned: true } : {}),
  });
  response.cookies.set("ossz_oauth_state", "", { httpOnly: true, path: "/", maxAge: 0, sameSite: "lax", secure: origin.startsWith("https:") });
  if (pictureUrl) {
    // Store picture URL in a non-sensitive cookie the UI can read if needed
    response.cookies.set("ossz_google_picture", pictureUrl, {
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
      sameSite: flags.sameSite,
      secure: flags.secure,
      httpOnly: false,
    });
  }
  return response;
}

function timingSafeEqualBit(a: string, b: string): boolean {
  try {
    const ab = Buffer.from(a, "utf8");
    const bb = Buffer.from(b, "utf8");
    return ab.length === bb.length && timingSafeEqual(ab, bb);
  } catch {
    return false;
  }
}
