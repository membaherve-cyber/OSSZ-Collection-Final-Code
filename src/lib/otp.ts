import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, desc, eq, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { verificationOtps } from "@/db/schema";
import { checkRateLimit } from "@/lib/rate-limit";

const OTP_LENGTH = 6;
const OTP_TTL_MS = 5 * 60_000; // 5 minutes
const RESEND_COOLDOWN_MS = 60_000; // 60 seconds between dispatches
const SEND_LIMIT_PER_TARGET = 5; // per 15 minutes
const SEND_WINDOW_MS = 15 * 60_000;
const MAX_ATTEMPTS = 5;

function otpSecret(): string {
  return process.env.OTP_SECRET || process.env.SESSION_SECRET || "ossz-dev-otp-secret";
}

export function normaliseOtpTarget(channel: "email" | "whatsapp", raw: string): string {
  const value = String(raw ?? "").trim();
  if (channel === "email") return value.toLowerCase();
  // Keep digits only for phone numbers (country code without +)
  return value.replace(/[^\d]/g, "");
}

export function isValidEmailTarget(email: string): boolean {
  return /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,24}$/.test(email);
}

export function isValidWhatsappTarget(phoneDigits: string): boolean {
  // E.164 without leading +, 8–15 digits
  return /^\d{8,15}$/.test(phoneDigits);
}

function hashOtp(channel: string, target: string, code: string): string {
  return createHmac("sha256", otpSecret()).update(`${channel}:${target}:${code}`).digest("hex");
}

export type OtpCreateResult =
  | { ok: true; code: string; expiresAt: Date }
  | { ok: false; reason: "cooldown" | "rate_limited"; retryAfterSec: number };

/**
 * Creates a fresh OTP, invalidating any outstanding ones for the same
 * channel/target/purpose (only the newest code can ever verify). The code is
 * returned to the caller ONLY so it can be delivered over the chosen channel;
 * it is never stored anywhere except as an HMAC hash.
 */
export async function createOtp(opts: {
  channel: "email" | "whatsapp";
  target: string;
  purpose?: "register" | "email_change" | "phone_change";
}): Promise<OtpCreateResult> {
  const channel = opts.channel;
  const purpose = opts.purpose ?? "register";
  const target = normaliseOtpTarget(channel, opts.target);

  // Rate limit: sends per target and sends per IP handled by callers
  const sendRl = checkRateLimit(`otp-send:${channel}`, target, SEND_LIMIT_PER_TARGET, SEND_WINDOW_MS);
  if (!sendRl.allowed) {
    return { ok: false, reason: "rate_limited", retryAfterSec: sendRl.retryAfterSec };
  }

  // Enforce resend cooldown from the newest unconsumed OTP
  const latest = (
    await db
      .select()
      .from(verificationOtps)
      .where(and(eq(verificationOtps.channel, channel), eq(verificationOtps.target, target), eq(verificationOtps.purpose, purpose), isNull(verificationOtps.consumedAt)))
      .orderBy(desc(verificationOtps.createdAt))
      .limit(1)
  )[0];

  if (latest && Date.now() - new Date(latest.createdAt).getTime() < RESEND_COOLDOWN_MS) {
    const retryAfterSec = Math.ceil(
      (RESEND_COOLDOWN_MS - (Date.now() - new Date(latest.createdAt).getTime())) / 1000,
    );
    return { ok: false, reason: "cooldown", retryAfterSec };
  }

  // Invalidate outstanding codes for this target+purpose
  await db
    .update(verificationOtps)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(verificationOtps.channel, channel),
        eq(verificationOtps.target, target),
        eq(verificationOtps.purpose, purpose),
        isNull(verificationOtps.consumedAt),
      ),
    );

  const code = String(randomInt(0, 1_000_000)).padStart(OTP_LENGTH, "0");
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);

  await db.insert(verificationOtps).values({
    purpose,
    channel,
    target,
    codeHash: hashOtp(channel, target, code),
    attempts: 0,
    maxAttempts: MAX_ATTEMPTS,
    expiresAt,
  });

  return { ok: true, code, expiresAt };
}

export type OtpVerifyResult =
  | { ok: true }
  | { ok: false; reason: "no_active_code" | "expired" | "too_many_attempts" | "mismatch"; attemptsLeft?: number };

/**
 * Verifies a code. Marks the OTP consumed on success and consumes one attempt
 * per failure. Constant-time comparison against the stored HMAC.
 */
export async function verifyOtp(opts: {
  channel: "email" | "whatsapp";
  target: string;
  code: string;
  purpose?: "register" | "email_change" | "phone_change";
}): Promise<OtpVerifyResult> {
  const purpose = opts.purpose ?? "register";
  const target = normaliseOtpTarget(opts.channel, opts.target);
  const code = String(opts.code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return { ok: false, reason: "mismatch", attemptsLeft: 0 };

  const row = (
    await db
      .select()
      .from(verificationOtps)
      .where(
        and(
          eq(verificationOtps.channel, opts.channel),
          eq(verificationOtps.target, target),
          eq(verificationOtps.purpose, purpose),
          isNull(verificationOtps.consumedAt),
        ),
      )
      .orderBy(verificationOtps.createdAt)
      .limit(1)
  )[0];

  if (!row) return { ok: false, reason: "no_active_code" };

  // Expired?
  if (Date.now() > new Date(row.expiresAt).getTime()) {
    await db
      .update(verificationOtps)
      .set({ consumedAt: new Date() })
      .where(eq(verificationOtps.id, row.id));
    return { ok: false, reason: "expired" };
  }

  // Attempt budget exhausted?
  if (row.attempts >= row.maxAttempts) {
    return { ok: false, reason: "too_many_attempts", attemptsLeft: 0 };
  }

  const expected = Buffer.from(row.codeHash, "hex");
  const provided = Buffer.from(hashOtp(opts.channel, target, code), "hex");
  const match = expected.length === provided.length && timingSafeEqual(expected, provided);

  if (!match) {
    const nextAttempts = row.attempts + 1;
    await db
      .update(verificationOtps)
      .set({ attempts: nextAttempts })
      .where(eq(verificationOtps.id, row.id));
    return {
      ok: false,
      reason: nextAttempts >= row.maxAttempts ? "too_many_attempts" : "mismatch",
      attemptsLeft: Math.max(0, row.maxAttempts - nextAttempts),
    };
  }

  // Success — consume the OTP
  await db
    .update(verificationOtps)
    .set({ consumedAt: new Date(), attempts: row.attempts + 1 })
    .where(eq(verificationOtps.id, row.id));
  return { ok: true };
}

/** Housekeeping: purge expired OTPs older than 24h (called by cron or on-demand). */
export async function purgeOldOtps(): Promise<number> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60_000);
  const res = await db
    .delete(verificationOtps)
    .where(lt(verificationOtps.createdAt, cutoff))
    .returning({ id: verificationOtps.id });
  return res.length;
}
