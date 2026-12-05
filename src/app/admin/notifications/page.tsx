import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { notifications, orders } from "@/db/schema";
import { guardPage } from "@/lib/guard";
import { isAdmin } from "@/lib/auth";
import {
  NotificationArchiveList,
  type ArchivedNotificationItem,
} from "@/components/admin/notification-archive-list";

export const dynamic = "force-dynamic";

/**
 * §12.2 & 6.1 — Customer Messages archive for order confirmations, delivery
 * updates, appointment notifications, and contact replies. Authorized
 * administrators can safely delete archived entries without affecting orders.
 */
export default async function NotificationsPage() {
  const user = await guardPage("orders");

  const rows = await db
    .select({ n: notifications, orderNumber: orders.orderNumber })
    .from(notifications)
    .leftJoin(orders, eq(notifications.orderId, orders.id))
    .orderBy(desc(notifications.createdAt))
    .limit(200);

  const queued = rows.filter((r) => r.n.status === "queued").length;

  const items: ArchivedNotificationItem[] = rows.map(({ n, orderNumber }) => ({
    id: n.id,
    orderId: n.orderId,
    orderNumber: orderNumber ?? null,
    appointmentId: n.appointmentId,
    contactMessageId: n.contactMessageId,
    messageType: n.messageType,
    channel: n.channel,
    recipient: n.recipient,
    subject: n.subject,
    body: n.body,
    status: n.status,
    isArchived: n.isArchived,
    error: n.error,
    createdAt: new Date(n.createdAt).toISOString(),
  }));

  return (
    <div className="space-y-6">
      <header className="border-b border-line/80 pb-5">
        <p className="eyebrow">Operations · Archive</p>
        <h1 className="display mt-1 text-3xl text-ink">Customer messages</h1>
        <p className="mt-2 text-sm text-ink-soft">
          Order confirmations and delivery updates archive.{" "}
          {queued > 0
            ? `${queued} waiting to be sent — tap “Send on WhatsApp” to deliver them by hand.`
            : "Everything has been delivered."}
        </p>
      </header>

      <NotificationArchiveList initialItems={items} canDelete={isAdmin(user.role)} />
    </div>
  );
}
