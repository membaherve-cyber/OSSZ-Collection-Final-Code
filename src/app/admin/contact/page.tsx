import type { Metadata } from "next";
import { desc, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { contactMessages, notifications } from "@/db/schema";
import { guardPage } from "@/lib/guard";
import { isSmtpConfigured } from "@/lib/notify";
import {
  AdminContactInbox,
  type OutgoingReplyRecord,
} from "@/components/admin-contact-inbox";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Contact Messages — Admin" };

export default async function AdminContactPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await guardPage("orders");
  const params = await searchParams;

  const [messages, replyRows] = await Promise.all([
    db.select().from(contactMessages).orderBy(desc(contactMessages.createdAt)).limit(100),
    db
      .select()
      .from(notifications)
      .where(isNotNull(notifications.contactMessageId))
      .orderBy(desc(notifications.createdAt))
      .limit(200),
  ]);

  const repliesByMessageId: Record<number, OutgoingReplyRecord[]> = {};
  for (const r of replyRows) {
    if (!r.contactMessageId) continue;
    const list = repliesByMessageId[r.contactMessageId] ?? [];
    list.push({
      id: r.id,
      channel: r.channel,
      recipient: r.recipient,
      subject: r.subject,
      body: r.body,
      status: r.status,
      error: r.error,
      createdAt: new Date(r.createdAt).toISOString(),
    });
    repliesByMessageId[r.contactMessageId] = list;
  }

  const messageIdParam =
    (typeof params.messageId === "string" ? params.messageId : params.messageId?.[0]) ?? undefined;
  const okParam = params.ok === "1";
  const errorParam = params.error === "1";

  const unread = messages.filter((m) => !m.handled).length;
  const smtpReady = isSmtpConfigured();

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line/80 pb-5">
        <div>
          <p className="eyebrow">Messages from customers</p>
          <h1 className="display mt-1 text-3xl text-ink">Messages</h1>
          <p className="mt-1.5 text-sm text-ink-soft">
            {messages.length} message{messages.length !== 1 ? "s" : ""} · {unread} unread
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${
            smtpReady
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-line bg-paper text-muted"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${smtpReady ? "bg-emerald-600" : "bg-amber-500"}`}
            aria-hidden
          />
          {smtpReady ? "OSSZ SMTP connected" : "SMTP queued mode"}
        </span>
      </header>

      <AdminContactInbox
        messages={messages.map((m) => ({
          id: m.id,
          name: m.name,
          contact: m.contact,
          message: m.message,
          handled: m.handled,
          createdAt: new Date(m.createdAt).toISOString(),
        }))}
        initialRepliesByMessageId={repliesByMessageId}
        lastReplyMessageId={messageIdParam}
        lastReplyOk={okParam ? "1" : undefined}
        lastReplyError={errorParam ? "1" : undefined}
      />
    </div>
  );
}
