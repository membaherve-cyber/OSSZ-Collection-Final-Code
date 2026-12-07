"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  cartItems,
  carts,
  orderItems,
  orders,
  productVariants,
  products,
  users,
} from "@/db/schema";
import { getCart, getSettings, listDeliveryZones } from "@/lib/store";
import { awardLoyaltyPointsForOrder } from "@/lib/offers";
import {
  CouponRedemptionConflictError,
  evaluateCartDiscounts,
  logCouponAttempt,
  reserveCouponRedemptionsTx,
} from "@/lib/discounts";
import { parseCodeList } from "@/lib/discount-types";
import {
  cookieFlags,
  createSession,
  getCurrentUser,
  hashPassword,
  signJsonPayload,
  verifyJsonPayload,
} from "@/lib/auth";
import { makeOrderNumber } from "@/lib/utils";
import { notifyOrderPlaced } from "@/lib/notify";

export type ActionState = { ok: boolean; message: string; redirectTo?: string };

const PENDING_ORDER_COOKIE = "ossz_pending_order";
const PROOF_URL_RE = /^\/uploads\/payment-proofs\/proof-[a-zA-Z0-9_-]+\.(jpg|png|webp)$/;
const ALLOWED_DELIVERY_METHODS = new Set(["douala_local", "national", "pickup"]);
const ALLOWED_PAYMENT_METHODS = new Set([
  "mobile_money_mtn",
  "mobile_money_orange",
  "orange_money",
  "mtn_momo",
  "card",
  "cash_on_delivery",
  "cod",
  "bank_transfer",
]);

export interface PendingOrderData {
  orderNumber: string;
  email: string;
  phone: string;
  customerName: string;
  deliveryMethod: string;
  zoneId: number;
  paymentMethod: string;
  city: string;
  area: string;
  street: string;
  notes: string;
  createAccount: boolean;
  /** Pre-hashed password — plaintext passwords are never persisted in cookies. */
  passwordHash: string;
  couponCode: string;
  couponCodes?: string[];
  issuedAt: number;
}

/**
 * Step 1: Validate customer details & promotions strictly on the server, then
 * save checkout metadata as an HMAC-signed pending order cookie.
 * Never trusts client-submitted discount or total values.
 */
export async function createPendingOrderAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const [user, cart, zones, settings] = await Promise.all([
    getCurrentUser(),
    getCart(),
    listDeliveryZones(),
    getSettings(),
  ]);
  if (!cart.id || cart.lines.length === 0) {
    return { ok: false, message: "Your cart is empty." };
  }

  const email = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 160);
  const phone = String(formData.get("phone") ?? "").trim().slice(0, 40);
  const customerName = String(formData.get("customerName") ?? "").trim().slice(0, 120);
  const rawDelivery = String(formData.get("deliveryMethod") ?? "national").trim();
  const deliveryMethod = ALLOWED_DELIVERY_METHODS.has(rawDelivery) ? rawDelivery : "national";
  const zoneId = Number(formData.get("zoneId") ?? 0);
  const rawPayment = String(formData.get("paymentMethod") ?? "mobile_money_mtn").trim();
  const paymentMethod = ALLOWED_PAYMENT_METHODS.has(rawPayment) ? rawPayment : "mobile_money_mtn";
  const createAccount = formData.get("createAccount") === "on";
  const password = String(formData.get("password") ?? "");

  if (!customerName) {
    return { ok: false, message: "Please provide your name." };
  }
  if (!email && !phone) {
    return {
      ok: false,
      message: "Please provide either an email address or a phone number so we can reach you.",
    };
  }
  if (createAccount && (!email || password.length < 6)) {
    return {
      ok: false,
      message: "To create an account, enter an email address and a password of at least 6 characters.",
    };
  }

  const zone = zones.find((z) => z.id === zoneId) ?? zones.find((z) => z.method === deliveryMethod);
  const baseDeliveryFee = deliveryMethod === "pickup" ? 0 : (zone?.fee ?? 6500);

  const pricing = await evaluateCartDiscounts({
    lines: cart.lines,
    couponCodes: cart.couponCodes,
    customer: {
      userId: user?.id ?? null,
      email: email || user?.email || null,
      phone: phone || user?.phone || null,
      isCreatingAccount: createAccount,
    },
    deliveryMethod,
    baseDeliveryFee,
    freeDeliveryThreshold: Number(settings.free_delivery_threshold) || 0,
    mode: "checkout_strict",
  });

  const blockingRejection = pricing.rejectedCodes.find(
    (r) =>
      !(
        deliveryMethod === "pickup" &&
        r.reason.toLowerCase().includes("free shipping applies only")
      ),
  );
  if (blockingRejection) {
    await logCouponAttempt({
      couponId: blockingRejection.couponId ?? null,
      attemptedCode: blockingRejection.code,
      outcome: blockingRejection.identityConflict ? "conflict" : "failed",
      reasonCode: blockingRejection.reasonCode,
      reasonMessage: blockingRejection.reason,
      userId: user?.id ?? null,
      customerEmail: email || user?.email,
      customerPhone: phone || user?.phone,
      cartSubtotal: cart.subtotal,
    });
    return {
      ok: false,
      message: `Coupon ${blockingRejection.code} cannot be applied: ${blockingRejection.reason} Remove the code in Order review to continue.`,
    };
  }

  const orderNumber = makeOrderNumber();

  const pendingData: PendingOrderData = {
    orderNumber,
    email,
    phone,
    customerName,
    deliveryMethod,
    zoneId: Number.isInteger(zoneId) && zoneId > 0 ? zoneId : 0,
    paymentMethod,
    city: String(formData.get("city") ?? "Douala").trim().slice(0, 80),
    area: String(formData.get("area") ?? "").trim().slice(0, 120),
    street: String(formData.get("street") ?? "").trim().slice(0, 200),
    notes: String(formData.get("notes") ?? "").trim().slice(0, 500),
    createAccount,
    passwordHash: createAccount && password.length >= 6 ? hashPassword(password) : "",
    couponCode: cart.couponCodes[0] ?? "",
    couponCodes: cart.couponCodes,
    issuedAt: Date.now(),
  };

  const flags = await cookieFlags();
  const cookieStore = await cookies();
  cookieStore.set(PENDING_ORDER_COOKIE, signJsonPayload(pendingData), {
    httpOnly: true,
    sameSite: flags.sameSite,
    secure: flags.secure,
    ...(flags.partitioned ? { partitioned: true } : {}),
    maxAge: 60 * 30,
    path: "/",
  });

  redirect(
    `/checkout/payment-proof?method=${encodeURIComponent(paymentMethod)}&order=${encodeURIComponent(orderNumber)}`,
  );
}

/**
 * Step 2: Finalize the order after the user uploads proof of payment.
 * Verifies HMAC-signed pending cookie, guards idempotency against duplicate
 * checkout submissions, atomically re-evaluates promotions inside a DB
 * transaction, persists order & coupon redemptions (preventing duplicate use),
 * decrements stock, clears cart, and awards configured loyalty points.
 */
export async function finalizeOrderAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(PENDING_ORDER_COOKIE)?.value;
  if (!raw) {
    return {
      ok: false,
      message: "Your checkout session has expired. Please go back to the cart and try again.",
    };
  }

  const pending = verifyJsonPayload<PendingOrderData>(raw);
  if (!pending || !pending.orderNumber || Date.now() - pending.issuedAt > 1000 * 60 * 35) {
    return {
      ok: false,
      message: "Your checkout session expired or could not be verified. Please start again.",
    };
  }

  const isCod = pending.paymentMethod === "cash_on_delivery" || pending.paymentMethod === "cod";
  const proofUrl = String(formData.get("proofUrl") ?? "").trim();
  if (!isCod && (!proofUrl || !PROOF_URL_RE.test(proofUrl))) {
    return { ok: false, message: "Please upload a valid proof of payment image before confirming." };
  }
  if (proofUrl && !PROOF_URL_RE.test(proofUrl)) {
    return { ok: false, message: "Invalid payment proof file reference." };
  }

  // Idempotency guard: prevent duplicate orders / double discount redemptions across requests
  const existingOrder = (
    await db
      .select({ id: orders.id, orderNumber: orders.orderNumber })
      .from(orders)
      .where(eq(orders.orderNumber, pending.orderNumber))
      .limit(1)
  )[0];
  if (existingOrder) {
    const flags = await cookieFlags();
    cookieStore.set(PENDING_ORDER_COOKIE, "", {
      httpOnly: true,
      path: "/",
      maxAge: 0,
      sameSite: flags.sameSite,
      secure: flags.secure,
      ...(flags.partitioned ? { partitioned: true } : {}),
    });
    redirect(`/order/${existingOrder.orderNumber}?email=${encodeURIComponent(pending.email)}`);
  }

  const [user, cart, zones, settings] = await Promise.all([
    getCurrentUser(),
    getCart(),
    listDeliveryZones(),
    getSettings(),
  ]);

  if (!cart.id || cart.lines.length === 0) {
    const flags = await cookieFlags();
    cookieStore.set(PENDING_ORDER_COOKIE, "", {
      httpOnly: true,
      path: "/",
      maxAge: 0,
      sameSite: flags.sameSite,
      secure: flags.secure,
      ...(flags.partitioned ? { partitioned: true } : {}),
    });
    return { ok: false, message: "Your cart is empty." };
  }

  const zone =
    zones.find((z) => z.id === pending.zoneId) ??
    zones.find((z) => z.method === pending.deliveryMethod);
  const baseDeliveryFee = pending.deliveryMethod === "pickup" ? 0 : (zone?.fee ?? 6500);
  const couponCodes =
    cart.couponCodes.length > 0
      ? cart.couponCodes
      : parseCodeList(pending.couponCode, pending.couponCodes);

  let userId = user?.id ?? null;
  let createdNewUserId: number | null = null;
  if (!user && pending.createAccount && pending.email && pending.passwordHash) {
    const exists = (await db.select().from(users).where(eq(users.email, pending.email)).limit(1))[0];
    if (!exists) {
      const created = await db
        .insert(users)
        .values({
          email: pending.email,
          phone: pending.phone,
          fullName: pending.customerName,
          passwordHash: pending.passwordHash,
          role: "customer",
        })
        .returning();
      userId = created[0].id;
      createdNewUserId = created[0].id;
    }
  }

  const shipping = {
    fullName: pending.customerName,
    phone: pending.phone,
    city: pending.city,
    area: pending.area,
    street: pending.street,
    notes: pending.notes,
    zone: zone?.name ?? "In-store pickup",
  };

  const cartId = cart.id;
  let createdOrderId: number;

  try {
    createdOrderId = await db.transaction(async (tx) => {
      const dup = (
        await tx
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.orderNumber, pending.orderNumber))
          .limit(1)
      )[0];
      if (dup) return dup.id;

      // Authoritative 5-step server-side calculation inside transaction
      const pricing = await evaluateCartDiscounts({
        lines: cart.lines,
        couponCodes,
        customer: {
          userId,
          email: pending.email || user?.email || null,
          phone: pending.phone || user?.phone || null,
          isCreatingAccount: pending.createAccount,
        },
        deliveryMethod: pending.deliveryMethod,
        baseDeliveryFee,
        freeDeliveryThreshold: Number(settings.free_delivery_threshold) || 0,
        mode: "checkout_strict",
        executor: tx,
      });

      // Strict final server-side revalidation before reserving & creating order (§5)
      const finalRejection = pricing.rejectedCodes.find(
        (r) =>
          !(
            pending.deliveryMethod === "pickup" &&
            r.reason.toLowerCase().includes("free shipping applies only")
          ),
      );
      if (finalRejection) {
        throw new CouponRedemptionConflictError(
          `Coupon ${finalRejection.code} is no longer eligible: ${finalRejection.reason} Please return to checkout to review your updated total.`,
          finalRejection.reasonCode,
        );
      }

      const appliedCouponLabel = pricing.appliedPromotions
        .map((p) => (p.isAutomatic ? p.name : p.code))
        .join(", ");
      const primaryPromo =
        pricing.appliedPromotions.find((p) => !p.isAutomatic) ?? pricing.appliedPromotions[0];
      const hasAnyPromo = pricing.appliedPromotions.some(
        (p) => p.discountAmount > 0 || p.shippingDiscount > 0,
      );

      // Manually verified payments reserve allocations; finalized as 'redeemed' once staff confirms payment (§6)
      const inserted = await tx
        .insert(orders)
        .values({
          orderNumber: pending.orderNumber,
          userId,
          guestEmail: pending.email,
          guestPhone: pending.phone,
          customerName: pending.customerName,
          status: "placed",
          subtotal: pricing.subtotal,
          discount: pricing.productDiscount,
          discountedSubtotal: pricing.discountedSubtotal,
          shippingDiscount: pricing.shippingDiscount,
          deliveryFee: pricing.deliveryFee,
          total: pricing.total,
          couponId: primaryPromo?.couponId ?? null,
          couponCode: appliedCouponLabel,
          couponType: primaryPromo?.type ?? "",
          redemptionStatus: hasAnyPromo ? "reserved" : "none",
          appliedPromotions: pricing.appliedPromotions,
          paymentMethod: pending.paymentMethod,
          paymentStatus: "pending",
          deliveryMethod: pending.deliveryMethod,
          deliveryZone: zone?.name ?? "In-store pickup",
          shippingSnapshot: shipping,
          paymentProofUrl: proofUrl || null,
        })
        .returning();

      const order = inserted[0];

      for (const line of cart.lines) {
        await tx.insert(orderItems).values({
          orderId: order.id,
          variantId: line.variantId,
          productName: line.name,
          productSlug: line.slug,
          variantLabel: `${line.size} · ${line.colour}`,
          imageUrl: line.image,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
        });
        await tx
          .update(productVariants)
          .set({ stockQty: sql`greatest(${productVariants.stockQty} - ${line.quantity}, 0)` })
          .where(eq(productVariants.id, line.variantId));
        await tx
          .update(products)
          .set({ popularity: sql`${products.popularity} + ${line.quantity}` })
          .where(eq(products.id, line.productId));
      }

      if (hasAnyPromo) {
        await reserveCouponRedemptionsTx(tx, {
          orderId: order.id,
          orderNumber: pending.orderNumber,
          userId,
          email: pending.email || user?.email || "",
          phone: pending.phone || user?.phone || "",
          subtotal: pricing.subtotal,
          total: pricing.total,
          appliedPromotions: pricing.appliedPromotions,
          initialStatus: "reserved",
          identityConflict: pricing.identityConflict,
        });
      }

      await tx.delete(cartItems).where(eq(cartItems.cartId, cartId));
      await tx
        .update(carts)
        .set({ couponCode: null, couponCodes: [], couponNotice: "" })
        .where(eq(carts.id, cartId));

      return order.id;
    });
  } catch (err) {
    if (err instanceof CouponRedemptionConflictError) {
      return { ok: false, message: err.message };
    }
    throw err;
  }

  if (createdNewUserId !== null) {
    await createSession(createdNewUserId);
  }

  await awardLoyaltyPointsForOrder(createdOrderId, "placed", settings).catch(() => {});
  await notifyOrderPlaced(createdOrderId);

  const flags = await cookieFlags();
  cookieStore.set(PENDING_ORDER_COOKIE, "", {
    httpOnly: true,
    path: "/",
    maxAge: 0,
    sameSite: flags.sameSite,
    secure: flags.secure,
    ...(flags.partitioned ? { partitioned: true } : {}),
  });

  revalidatePath("/cart");
  revalidatePath("/checkout");
  revalidatePath("/admin/coupons");
  revalidatePath("/admin/orders");
  revalidatePath("/offers-rewards");
  revalidatePath("/account/rewards");
  redirect(`/order/${pending.orderNumber}?email=${encodeURIComponent(pending.email)}`);
}
