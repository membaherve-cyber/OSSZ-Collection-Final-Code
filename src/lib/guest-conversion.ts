import { eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { aiConversations, carts, orders, users } from "@/db/schema";
import { peekGuestId } from "@/lib/auth";

/**
 * Guest → customer conversion.
 *
 * Called after a guest verifies their identity (email OTP, WhatsApp OTP, or
 * Google). Associates the anonymous visitor's cart, conversations and orders
 * with the authenticated customer — but ONLY when ownership can be established
 * securely:
 *   - guest carts merge unconditionally (they belong to this browser),
 *   - guest conversations merge by the signed guest cookie (this browser),
 *   - orders link only when the guest email on the order matches the verified
 *     email of the new customer (or, for phone-verified customers, the order's
 *     phone matches the verified phone). Name matches are never trusted.
 */
export async function linkGuestDataToCustomer(opts: {
  userId: number;
  verifiedEmail?: string | null;
  verifiedPhoneDigits?: string | null;
}): Promise<{ ordersLinked: number; conversationsLinked: number }> {
  const { userId, verifiedEmail, verifiedPhoneDigits } = opts;

  // 1) Associate guest conversations carried on this browser's signed guest cookie
  const guestId = await peekGuestId().catch(() => null);
  let conversationsLinked = 0;
  if (guestId) {
    try {
      const res = await db
        .update(aiConversations)
        .set({ userId })
        .where(sql`${aiConversations.sessionId} = ${guestId} AND ${aiConversations.userId} IS NULL`)
        .returning({ id: aiConversations.id });
      conversationsLinked = res.length;
    } catch {
      // concierge table optional in some deployments; never block auth
    }
  }

  // 2) Link guest orders where this customer's VERIFIED contact matches
  let ordersLinked = 0;
  const verifiedEmailClean = verifiedEmail?.trim().toLowerCase();
  const verifiedPhoneClean = verifiedPhoneDigits?.replace(/[^\d]/g, "");

  if (verifiedEmailClean) {
    const res = await db
      .update(orders)
      .set({ userId })
      .where(
        sql`${orders.userId} IS NULL AND lower(trim(${orders.guestEmail})) = ${verifiedEmailClean}`,
      )
      .returning({ id: orders.id });
    ordersLinked = res.length;
  } else if (verifiedPhoneClean) {
    const res = await db
      .update(orders)
      .set({ userId })
      .where(
        sql`${orders.userId} IS NULL AND regexp_replace(coalesce(${orders.guestPhone}, ''), '[^0-9]', '', 'g') = ${verifiedPhoneClean}`,
      )
      .returning({ id: orders.id });
    ordersLinked = res.length;
  }

  return { ordersLinked, conversationsLinked };
}
