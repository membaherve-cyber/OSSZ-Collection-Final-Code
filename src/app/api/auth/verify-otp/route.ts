import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import {
  SESSION_COOKIE,
  buildSessionToken,
  cookieFlags,
  isCrossSiteEnabled,
} from "@/lib/auth";
import { mergeGuestCart, resolvePostAuthTarget } from "@/lib/auth-helpers";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  isValidEmailTarget,
  isValidWhatsappTarget,
  normaliseOtpTarget,
  verifyOtp,
} from "@/lib/otp";
import { linkGuestDataToCustomer } from "@/lib/guest-conversion";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = checkRateLimit("otp-verify", ip, 30, 10 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { ok: false, message: "Too many attempts. Please wait a few minutes and try again." },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(rl.retryAfterSec) } },
      );
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const channel = String(body.channel ?? "email") === "whatsapp" ? "whatsapp" : "email";
    const purpose = (["register", "email_change", "phone_change"].includes(String(body.purpose))
      ? String(body.purpose)
      : "register") as "register" | "email_change" | "phone_change";
    const target = normaliseOtpTarget(channel, String(body.target ?? ""));
    const code = String(body.code ?? "").replace(/\s/g, "");
    const next = String(body.next ?? "/account");

    const validTarget = channel === "email" ? isValidEmailTarget(target) : isValidWhatsappTarget(target);
    if (!validTarget) {
      return NextResponse.json(
        { ok: false, message: "That destination doesn't look right." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const result = await verifyOtp({ channel, target, code, purpose });
    if (!result.ok) {
      const messages: Record<string, string> = {
        no_active_code: "That code is no longer valid. Request a new one.",
        expired: "That code expired. Request a new one.",
        too_many_attempts: "Too many wrong attempts. Request a new code.",
        mismatch: "That code doesn't match. Try again.",
      };
      return NextResponse.json(
        { ok: false, message: messages[result.reason] ?? "Verification failed. Try again.", reason: result.reason, attemptsLeft: result.attemptsLeft },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    // Activate the account
    const now = new Date();
    const updated = await db
      .update(users)
      .set(channel === "email" ? { emailVerifiedAt: now } : { phoneVerifiedAt: now })
      .where(
        channel === "email"
          ? eq(users.email, target)
          : eq(users.phone, target),
      )
      .returning();

    const user =
      updated[0] ??
      (
        await db
          .select()
          .from(users)
          .where(channel === "email" ? eq(users.email, target) : eq(users.phone, target))
          .limit(1)
      )[0];

    if (!user) {
      return NextResponse.json(
        { ok: false, message: "We couldn't find that account. Please register again." },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    await mergeGuestCart(user.id);
    const verifiedEmail = channel === "email" ? target : null;
    const verifiedPhone = channel === "whatsapp" ? target : null;
    await linkGuestDataToCustomer({ userId: user.id, verifiedEmail, verifiedPhoneDigits: verifiedPhone });

    const token = buildSessionToken(user.id);
    const flags = await cookieFlags();
    const redirectTo = resolvePostAuthTarget(next, user.role as "customer");

    const response = NextResponse.json(
      {
        ok: true,
        message: "Verified. Welcome to OSSZ Collections!",
        redirectTo,
        ...(isCrossSiteEnabled() ? { sessionToken: token } : {}),
        user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role as "customer" },
      },
      { headers: { "Cache-Control": "no-store" } },
    );

    response.cookies.set(SESSION_COOKIE, token, {
      httpOnly: true,
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
      sameSite: flags.sameSite,
      secure: flags.secure,
      ...(flags.partitioned ? { partitioned: true } : {}),
    });

    return response;
  } catch (error) {
    console.error("[ossz] /api/auth/verify-otp error:", error);
    return NextResponse.json(
      { ok: false, message: "Verification failed. Please try again." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
