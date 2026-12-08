import { sendEmail } from "@/lib/notify";

export type OtpMailResult =
  | { ok: true; provider: "smtp" | "resend" }
  | { ok: false; reason: "unconfigured" | "send_failed"; detail?: string };

/**
 * Sends the verification code by email. Unlike order notifications (which may
 * queue when no mail provider exists), an OTP MUST reach the customer — so a
 * queued/unconfigured result is treated as a hard failure, and the UI tells
 * the visitor clearly instead of pretending the code was sent.
 */
export async function sendVerificationOtpEmail(opts: {
  to: string;
  code: string;
  ttlMinutes?: number;
  fullName?: string;
}): Promise<OtpMailResult> {
  const ttl = opts.ttlMinutes ?? 5;
  const greeting = opts.fullName ? `Hello ${opts.fullName.split(" ")[0]},` : "Hello,";
  const subject = "Your OSSZ Collections verification code";
  const body = [
    greeting,
    "",
    `Your OSSZ Collections verification code is:  ${opts.code}`,
    "",
    `This code expires in ${ttl} minutes and can be used only once.`,
    "If you did not request this code, you can safely ignore this email — your account stays secure.",
    "",
    "OSSZ Collections — Ange Raphaël, behind University of Douala, Campus 1, Douala, Cameroon",
  ].join("\n");

  const result = await sendEmail({ to: opts.to, subject, body, messageType: "general" });

  if (!result.ok || result.provider === "queued") {
    return {
      ok: false,
      reason: result.provider === "queued" ? "unconfigured" : "send_failed",
      detail: result.error ?? "Email delivery is not configured on this server.",
    };
  }
  return { ok: true, provider: result.provider };
}
