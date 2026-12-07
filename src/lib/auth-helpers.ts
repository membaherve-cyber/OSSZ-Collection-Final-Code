import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { cartItems, carts, users } from "@/db/schema";
import { canEnterBackOffice, peekGuestId, type Role } from "@/lib/auth";
import { parseCodeList } from "@/lib/discount-types";

/**
 * Staff sign in with a short username, customers with their email address.
 * Both arrive in the same field, so resolve whichever matches.
 */
export async function findUserByIdentifier(identifier: string) {
  const id = identifier.trim().toLowerCase();
  if (!id) return null;
  const byUsername = (
    await db.select().from(users).where(eq(users.username, id)).limit(1)
  )[0];
  if (byUsername) return byUsername;
  return (await db.select().from(users).where(eq(users.email, id)).limit(1))[0] ?? null;
}

export async function mergeGuestCart(userId: number) {
  const guestId = await peekGuestId();
  if (!guestId) return;
  const guestCart = (await db.select().from(carts).where(eq(carts.sessionId, guestId)).limit(1))[0];
  if (!guestCart) return;
  const userCart = (await db.select().from(carts).where(eq(carts.userId, userId)).limit(1))[0];
  if (!userCart) {
    await db.update(carts).set({ userId, sessionId: null }).where(eq(carts.id, guestCart.id));
    return;
  }
  const guestLines = await db.select().from(cartItems).where(eq(cartItems.cartId, guestCart.id));
  for (const line of guestLines) {
    const match = (
      await db
        .select()
        .from(cartItems)
        .where(and(eq(cartItems.cartId, userCart.id), eq(cartItems.variantId, line.variantId)))
        .limit(1)
    )[0];
    if (match) {
      await db
        .update(cartItems)
        .set({ quantity: match.quantity + line.quantity })
        .where(eq(cartItems.id, match.id));
    } else {
      await db
        .insert(cartItems)
        .values({ cartId: userCart.id, variantId: line.variantId, quantity: line.quantity });
    }
  }
  const mergedCodes = Array.from(
    new Set([
      ...parseCodeList(userCart.couponCode, userCart.couponCodes),
      ...parseCodeList(guestCart.couponCode, guestCart.couponCodes),
    ]),
  ).slice(0, 5);
  if (mergedCodes.length > 0) {
    await db
      .update(carts)
      .set({ couponCode: mergedCodes[0] ?? null, couponCodes: mergedCodes })
      .where(eq(carts.id, userCart.id));
  }
  await db.delete(carts).where(eq(carts.id, guestCart.id));
}

/** Ensures post-login redirects stay on-origin and respect role access. */
export function resolvePostAuthTarget(rawNext: string, role: Role): string {
  const cleaned = rawNext.trim();
  const isSafeInternal =
    cleaned.startsWith("/") && !cleaned.startsWith("//") && !cleaned.startsWith("/\\");

  if (isSafeInternal) {
    if (cleaned.startsWith("/admin") && !canEnterBackOffice(role)) {
      return "/account";
    }
    return cleaned;
  }
  return canEnterBackOffice(role) ? "/admin" : "/account";
}
