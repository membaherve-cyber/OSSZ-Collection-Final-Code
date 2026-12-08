import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  createOtp,
  isValidEmailTarget,
  isValidWhatsappTarget,
  normaliseOtpTarget,
} from "@/lib/otp";
import { sendVerificationOtpEmail } from "@/lib/otp-mail";
import { sendWhatsAppOtp } from "@/lib/whatsapp";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = checkRateLimit("otp-resend", ip, 10, 15 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { ok: false, message: "Please wait a few minutes before requesting another code." },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(rl.retryAfterSec) } },
      );
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const channel = String(body.channel ?? "email") === "whatsapp" ? "whatsapp" : "email";
    const purpose = (["register", "email_change", "phone_change"].includes(String(body.purpose))
      ? String(body.purpose)
      : "register") as "register" | "email_change" | "phone_change";
    const target = normaliseOtpTarget(channel, String(body.target ?? ""));

    const validTarget = channel === "email" ? isValidEmailTarget(target) : isValidWhatsappTarget(target);
    if (!validTarget) {
      return NextResponse.json(
        { ok: false, message: "That destination doesn't look right." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    // Only resend to an account that actually exists in pending state
    const account = (
      await db
        .select()
        .from(users)
        .where(channel === "email" ? eq(users.email, target) : eq(users.phone, target))
        .limit(1)
    )[0];

    const pending = account && !(channel === "email" ? account.emailVerifiedAt : account.phoneVerifiedAt);
    if (!account || !pending) {
      // Don't reveal whether the account exists
      return NextResponse.json(
        { ok: true, message: "If the account is pending verification, we've sent a new code." },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const otp = await createOtp({ channel, target, purpose });
    if (!otp.ok) {
      return NextResponse.json(
        { ok: false, message: `Please wait ${otp.retryAfterSec}s before requesting another code.`, retryAfterSec: otp.retryAfterSec },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(otp.retryAfterSec) } },
      );
    }

    if (channel === "email") {
      const result = await sendVerificationOtpEmail({ to: target, code: otp.code, fullName: account.fullName });
      if (!result.ok) {
        return NextResponse.json(
          { ok: false, message: "We couldn't send the code to that email. Please try again later." },
          { status: 503, headers: { "Cache-Control": "no-store" } },
        );
      }
    } else {
      const result = await sendWhatsAppOtp({ targetDigits: target, code: otp.code });
      if (!result.ok) {
        return NextResponse.json(
          { ok: false, message: "We couldn't reach that WhatsApp number. Please try again later." },
          { status: 503, headers: { "Cache-Control": "no-store" } },
        );
      }
    }

    return NextResponse.json(
      { ok: true, message: `A new code is on its way to your ${channel === "email" ? "email" : "WhatsApp"}.` },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("[ossz] /api/auth/resend-otp error:", error);
    return NextResponse.json(
      { ok: false, message: "Could not resend the code. Please try again." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
