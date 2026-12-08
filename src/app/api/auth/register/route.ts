import { NextResponse } from "next/server";
import { eq, or } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import {
  SESSION_COOKIE,
  buildSessionToken,
  cookieFlags,
  hashPassword,
  isCrossSiteEnabled,
} from "@/lib/auth";
import { mergeGuestCart, resolvePostAuthTarget } from "@/lib/auth-helpers";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  createOtp,
  isValidEmailTarget,
  isValidWhatsappTarget,
  normaliseOtpTarget,
} from "@/lib/otp";
import { sendVerificationOtpEmail } from "@/lib/otp-mail";
import { isWhatsAppConfigured, sendWhatsAppOtp } from "@/lib/whatsapp";
import { linkGuestDataToCustomer } from "@/lib/guest-conversion";

export const dynamic = "force-dynamic";

/**
 * Customer registration with Email or WhatsApp OTP.
 * Creates the account in a pending (unverified) state, then dispatches a
 * one-time passcode. The account is activated + signed in only after the OTP
 * is verified at /api/auth/verify-otp.
 */
export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = checkRateLimit("auth-register", ip, 12, 15 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { ok: false, message: "Too many registration attempts. Please try again shortly." },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(rl.retryAfterSec) } },
      );
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const method = String(body.method ?? "email").toLowerCase();
    const fullName = String(body.fullName ?? "").trim().slice(0, 120);
    const password = String(body.password ?? "");
    const next = String(body.next ?? "/account");

    if (!fullName || password.length < 6) {
      return NextResponse.json(
        { ok: false, message: "Please provide your name and a password of at least 6 characters." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    let role: "customer" = "customer";
    const channel = method === "whatsapp" ? "whatsapp" : "email";
    let target = "";

    if (channel === "email") {
      target = normaliseOtpTarget("email", String(body.email ?? ""));
      if (!isValidEmailTarget(target)) {
        return NextResponse.json(
          { ok: false, message: "Please enter a valid email address." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
    } else {
      const countryCode = String(body.countryCode ?? "+237").replace(/[^\d+]/g, "");
      const number = String(body.phone ?? "").replace(/[^\d]/g, "");
      target = normaliseOtpTarget("whatsapp", `${countryCode.replace("+", "")}${number}`);
      if (!isValidWhatsappTarget(target)) {
        return NextResponse.json(
          { ok: false, message: "Please enter a valid WhatsApp number (digits only)." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
    }

    const existing = await db
      .select({ id: users.id, emailVerifiedAt: users.emailVerifiedAt, phoneVerifiedAt: users.phoneVerifiedAt })
      .from(users)
      .where(channel === "email" ? eq(users.email, target) : eq(users.phone, target))
      .limit(1);

    if (existing[0]) {
      // Already registered & verified -> don't leak which accounts exist.
      const verified = channel === "email" ? existing[0].emailVerifiedAt : existing[0].phoneVerifiedAt;
      if (verified) {
        return NextResponse.json(
          { ok: false, message: "An account with those details already exists. Please sign in." },
          { status: 409, headers: { "Cache-Control": "no-store" } },
        );
      }
      // Pending account exists -> resend the code instead of failing.
      const resent = await createOtp({ channel, target, purpose: "register" });
      if (!resent.ok) {
        return NextResponse.json(
          { ok: false, message: `Please wait ${resent.retryAfterSec}s before requesting another code.` },
          { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(resent.retryAfterSec) } },
        );
      }
      const delivered = await deliverOtp(channel, target, resent.code, fullName);
      if (!delivered.ok) {
        return deliveryErrorResponse(delivered);
      }
      return NextResponse.json(
        { ok: true, needsVerification: true, channel, target, next, message: "We sent a new code to your " + (channel === "email" ? "email" : "WhatsApp") + "." },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const inserted = await db
      .insert(users)
      .values({
        email: channel === "email" ? target : `${target}@whatsapp.ossz`,
        phone: channel === "whatsapp" ? target : String(body.phone ?? "").replace(/[^\d+]/g, "").slice(0, 32) || null,
        fullName,
        passwordHash: hashPassword(password),
        role,
        registrationMethod: channel,
      })
      .returning();

    const created = inserted[0];

    // Merge guest cart now so it survives verification
    await mergeGuestCart(created.id);

    const otp = await createOtp({ channel, target, purpose: "register" });
    if (!otp.ok) {
      return NextResponse.json(
        { ok: false, message: `Please wait ${otp.retryAfterSec}s before trying again.` },
        { status: 429, headers: { "Cache-Control": "no-store" } },
      );
    }

    const delivered = await deliverOtp(channel, target, otp.code, fullName);
    if (!delivered.ok) {
      return deliveryErrorResponse(delivered);
    }

    return NextResponse.json(
      {
        ok: true,
        needsVerification: true,
        channel,
        target,
        next,
        message:
          channel === "email"
            ? "We sent a 6-digit code to your email. Enter it to activate your account."
            : "We sent a 6-digit code to your WhatsApp. Enter it to activate your account.",
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("[ossz] /api/auth/register error:", error);
    return NextResponse.json(
      { ok: false, message: "Could not create your account. Please try again." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function deliverOtp(
  channel: "email" | "whatsapp",
  target: string,
  code: string,
  fullName: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (channel === "email") {
    const result = await sendVerificationOtpEmail({ to: target, code, fullName });
    return result.ok
      ? { ok: true }
      : { ok: false, message: "We couldn't send the code to that email address. Check the address and try again." };
  }
  const result = await sendWhatsAppOtp({ targetDigits: target, code });
  if (result.ok) return { ok: true };
  if (result.reason === "unconfigured") {
    return { ok: false, message: "WhatsApp verification is temporarily unavailable. Please use email instead." };
  }
  return { ok: false, message: "We couldn't reach that WhatsApp number. Check the number and try again." };
}

function deliveryErrorResponse(delivered: { ok: false; message: string }) {
  return NextResponse.json(
    { ok: false, message: delivered.message },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
