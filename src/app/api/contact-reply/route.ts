import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contactMessages } from "@/db/schema";
import { canFulfilOrders, getCurrentUser } from "@/lib/auth";
import { queueWhatsApp, sendEmail } from "@/lib/notify";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Authentication required" }, { status: 401 });
  }
  if (!canFulfilOrders(user.role)) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request payload" }, { status: 400 });
  }

  const messageId = Number(formData.get("messageId") ?? "0");
  const reply = String(formData.get("reply") ?? "").trim();
  const rawSubject = String(formData.get("subject") ?? "").trim();
  const rawRecipient = String(formData.get("recipient") ?? "").trim();

  if (!Number.isInteger(messageId) || messageId <= 0 || !reply) {
    return NextResponse.json(
      { ok: false, error: "Please enter a reply message before sending." },
      { status: 400 },
    );
  }
  if (reply.length > 5000) {
    return NextResponse.json(
      { ok: false, error: "Reply is too long (maximum 5,000 characters)." },
      { status: 400 },
    );
  }

  const msg = (
    await db.select().from(contactMessages).where(eq(contactMessages.id, messageId)).limit(1)
  )[0];
  if (!msg) {
    return NextResponse.json({ ok: false, error: "Original message not found." }, { status: 404 });
  }

  const recipient = rawRecipient || msg.contact.trim();
  const subject = rawSubject.slice(0, 180) || "Re: Your message to OSSZ Collections";

  const hasEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient);
  const hasPhone = recipient.replace(/\D/g, "").length >= 7;

  if (!hasEmail && !hasPhone) {
    return NextResponse.json(
      { ok: false, error: "Recipient does not contain a valid email address or phone number." },
      { status: 400 },
    );
  }

  const emailBody = `Dear ${msg.name},\n\n${reply}\n\nWith warm regards,\nOSSZ Collections\nAnge Raphaël, behind University of Douala, Campus 1, Douala, Cameroon\nhttps://osszcollection.com`;

  let emailResult: Awaited<ReturnType<typeof sendEmail>> | null = null;
  let waQueued = false;

  if (hasEmail) {
    emailResult = await sendEmail({
      to: recipient,
      subject,
      body: emailBody,
      orderId: null,
      appointmentId: null,
      contactMessageId: msg.id,
      messageType: "contact_reply",
    });
  }

  if (hasPhone) {
    await queueWhatsApp({
      to: recipient,
      subject,
      body: `Hello ${msg.name}, thank you for contacting OSSZ Collections.\n\n${reply}`,
      orderId: null,
      appointmentId: null,
      contactMessageId: msg.id,
      messageType: "contact_reply",
    });
    waQueued = true;
  }

  // If email sending actively failed via SMTP/Resend, preserve original message as unhandled
  if (emailResult && emailResult.status === "failed" && !waQueued) {
    return NextResponse.json(
      {
        ok: false,
        status: "failed",
        error: emailResult.error || "Email delivery failed. The original message has been preserved.",
        replyRecord: {
          id: emailResult.notificationId ?? Date.now(),
          channel: "email",
          recipient,
          subject,
          body: emailBody,
          status: "failed",
          error: emailResult.error || "Delivery failed",
          createdAt: new Date().toISOString(),
        },
      },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Mark original message as handled only after delivery or queuing succeeded
  await db.update(contactMessages).set({ handled: true }).where(eq(contactMessages.id, messageId));

  const effectiveStatus = emailResult ? emailResult.status : "queued";
  const channel = hasEmail ? "email" : "whatsapp";
  const infoText =
    emailResult?.status === "sent"
      ? "Reply sent successfully via OSSZ email."
      : emailResult?.queued
        ? "SMTP is not configured yet — reply saved and queued in Customer Messages."
        : "Reply queued for WhatsApp delivery.";

  return NextResponse.json(
    {
      ok: true,
      status: effectiveStatus,
      provider: emailResult?.provider ?? "queued",
      message: infoText,
      replyRecord: {
        id: emailResult?.notificationId ?? Date.now(),
        channel,
        recipient,
        subject,
        body: hasEmail ? emailBody : reply,
        status: effectiveStatus,
        error: "",
        createdAt: new Date().toISOString(),
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
