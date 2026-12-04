"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import {
  orderItems,
  orders,
  productVariants,
  products,
  carts,
  cartItems,
  coupons,
  users,
} from "@/db/schema";
import { eq, sql } from "drizzle-orm";
import { computeDiscount, getCart, getCoupon, listDeliveryZones } from "@/lib/store";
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
import { cookies } from "next/headers";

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
  issuedAt: number;
}

/**
 * Step 1: Save checkout metadata as an HMAC-signed pending order cookie.
 * Does NOT create the order yet — that happens after proof of payment is uploaded.
 * Totals are always recomputed server-side from the live cart in Step 2.
 */
export async function createPendingOrderAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const cart = await getCart();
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

  const zones = await listDeliveryZones();
  const zone = zones.find((z) => z.id === zoneId) ?? zones.find((z) => z.method === deliveryMethod);
  let deliveryFee = deliveryMethod === "pickup" ? 0 : (zone?.fee ?? 6500);

  const subtotal = cart.subtotal;
  let discount = cart.couponCode ? await computeDiscount(cart.couponCode, subtotal) : 0;
  if (cart.couponCode) {
    const coupon = await getCoupon(cart.couponCode);
    const couponUsable =
      coupon &&
      coupon.isActive &&
      (!coupon.expiresAt || new Date(coupon.expiresAt) >= new Date()) &&
      (coupon.usageLimit === 0 || coupon.timesUsed < coupon.usageLimit);
    if (couponUsable && coupon.type === "free_delivery") {
      deliveryFee = 0;
    }
  }
  if (discount > subtotal) discount = subtotal;
  const total = Math.max(0, subtotal - discount + deliveryFee);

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
    couponCode: cart.couponCode ?? "",
    issuedAt: Date.now(),
  };

  const flags = await cookieFlags();
  const cookieStore = await cookies();
  cookieStore.set(PENDING_ORDER_COOKIE, signJsonPayload(pendingData), {
    httpOnly: true,
    sameSite: flags.sameSite,
    secure: flags.secure,
    ...(flags.partitioned ? { partitioned: true } : {}),
    maxAge: 60 * 30, // 30 minutes
    path: "/",
  });

  redirect(
    `/checkout/payment-proof?method=${encodeURIComponent(paymentMethod)}&total=${total}&order=${encodeURIComponent(orderNumber)}`,
  );
}

/**
 * Step 2: Finalize the order after the user has uploaded proof of payment.
 * Verifies the HMAC-signed pending cookie, recomputes pricing server-side from
 * the live cart/zones/coupons, persists the order, and clears the cart.
 */
export async function finalizeOrderAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const proofUrl = String(formData.get("proofUrl") ?? "").trim();
  if (!proofUrl || !PROOF_URL_RE.test(proofUrl)) {
    return { ok: false, message: "Please upload a valid proof of payment image before confirming." };
  }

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

  const user = await getCurrentUser();
  const cart = await getCart();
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

  const zones = await listDeliveryZones();
  const zone =
    zones.find((z) => z.id === pending.zoneId) ??
    zones.find((z) => z.method === pending.deliveryMethod);

  // Always recompute pricing server-side from the live cart & rules.
  const subtotal = cart.subtotal;
  const activeCouponCode = (cart.couponCode || pending.couponCode || "").trim().toUpperCase();
  let deliveryFee = pending.deliveryMethod === "pickup" ? 0 : (zone?.fee ?? 6500);
  let discount = 0;
  let appliedCouponId: number | null = null;
  let appliedCouponCode = "";

  if (activeCouponCode) {
    const coupon = await getCoupon(activeCouponCode);
    const usable =
      coupon &&
      coupon.isActive &&
      (!coupon.expiresAt || new Date(coupon.expiresAt) >= new Date()) &&
      (coupon.usageLimit === 0 || coupon.timesUsed < coupon.usageLimit);
    if (usable) {
      discount = await computeDiscount(activeCouponCode, subtotal);
      if (coupon.type === "free_delivery") {
        deliveryFee = 0;
      }
      appliedCouponId = coupon.id;
      appliedCouponCode = coupon.code;
    }
  }
  if (discount > subtotal) discount = subtotal;
  const total = Math.max(0, subtotal - discount + deliveryFee);

  let userId = user?.id ?? null;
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
      await createSession(created[0].id);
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

  const inserted = await db
    .insert(orders)
    .values({
      orderNumber: pending.orderNumber,
      userId,
      guestEmail: pending.email,
      guestPhone: pending.phone,
      customerName: pending.customerName,
      status: "placed",
      subtotal,
      discount,
      deliveryFee,
      total,
      couponCode: appliedCouponCode,
      paymentMethod: pending.paymentMethod,
      paymentStatus: "pending", // awaiting manual verification
      deliveryMethod: pending.deliveryMethod,
      deliveryZone: zone?.name ?? "In-store pickup",
      shippingSnapshot: shipping,
      paymentProofUrl: proofUrl,
    })
    .returning();

  const order = inserted[0];

  for (const line of cart.lines) {
    await db.insert(orderItems).values({
      orderId: order.id,
      variantId: line.variantId,
      productName: line.name,
      productSlug: line.slug,
      variantLabel: `${line.size} · ${line.colour}`,
      imageUrl: line.image,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
    });
    await db
      .update(productVariants)
      .set({ stockQty: sql`greatest(${productVariants.stockQty} - ${line.quantity}, 0)` })
      .where(eq(productVariants.id, line.variantId));
    await db
      .update(products)
      .set({ popularity: sql`${products.popularity} + ${line.quantity}` })
      .where(eq(products.id, line.productId));
  }

  if (appliedCouponId !== null) {
    await db
      .update(coupons)
      .set({ timesUsed: sql`${coupons.timesUsed} + 1` })
      .where(eq(coupons.id, appliedCouponId));
  }

  await db.delete(cartItems).where(eq(cartItems.cartId, cart.id));
  await db.update(carts).set({ couponCode: null }).where(eq(carts.id, cart.id));

  await notifyOrderPlaced(order.id);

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
  redirect(`/order/${pending.orderNumber}?email=${encodeURIComponent(pending.email)}`);
}
