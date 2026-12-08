"use server";

import { and, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { randomBytes } from "node:crypto";
import { db } from "@/db";
import {
  addresses,
  appointments,
  cartItems,
  carts,
  categories,
  contactMessages,
  newsletterSignups,
  orderItems,
  orders,
  productImages,
  productVariants,
  products,
  users,
  wishlists,
  passwordResets,
} from "@/db/schema";
import {
  createSession,
  destroySession,
  getCurrentUser,
  hashPassword,
  peekGuestId,
  verifyPassword,
  type Role,
} from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  findUserByIdentifier,
  mergeGuestCart,
  resolvePostAuthTarget,
} from "@/lib/auth-helpers";
import { linkGuestDataToCustomer } from "@/lib/guest-conversion";
import {
  getCart,
  getCoupon,
  getOrCreateCartId,
  getSettings,
  listDeliveryZones,
} from "@/lib/store";
import { awardLoyaltyPointsForOrder, computeProductPromoPricing } from "@/lib/offers";
import {
  CouponRedemptionConflictError,
  evaluateCartDiscounts,
  logCouponAttempt,
  reserveCouponRedemptionsTx,
} from "@/lib/discounts";
import { normalizeCouponCode, parseCodeList } from "@/lib/discount-types";
import { makeOrderNumber, makeReference } from "@/lib/utils";
import { notifyAppointment, notifyOrderPlaced, sendEmail, queueWhatsApp } from "@/lib/notify";

export type ActionState = { ok: boolean; message: string; redirectTo?: string };

/* ------------------------------- Cart ------------------------------ */

export async function addToCart(variantId: number, quantity = 1) {
  const cleanVariantId = Math.trunc(Number(variantId));
  const cleanQty = Math.min(99, Math.max(1, Math.trunc(Number(quantity) || 0)));
  if (!Number.isInteger(cleanVariantId) || cleanVariantId <= 0) {
    return { ok: false, message: "Invalid item selected." };
  }
  const variant = (
    await db.select({ id: productVariants.id }).from(productVariants).where(eq(productVariants.id, cleanVariantId)).limit(1)
  )[0];
  if (!variant) {
    return { ok: false, message: "That variant is no longer available." };
  }

  const cartId = await getOrCreateCartId();
  const existing = await db
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cartId), eq(cartItems.variantId, cleanVariantId)))
    .limit(1);

  if (existing[0]) {
    const nextQty = Math.min(99, existing[0].quantity + cleanQty);
    await db
      .update(cartItems)
      .set({ quantity: nextQty })
      .where(and(eq(cartItems.id, existing[0].id), eq(cartItems.cartId, cartId)));
  } else {
    await db.insert(cartItems).values({ cartId, variantId: cleanVariantId, quantity: cleanQty });
  }
  await revalidateCartCoupons(cartId);
  revalidatePath("/cart");
  revalidatePath("/checkout");
  revalidatePath("/");
  return { ok: true, message: "Added to your cart." };
}

/**
 * Automatically revalidates applied coupon codes whenever cart contents change (§3).
 * Removes any coupon that no longer qualifies and persists a clear explanation in `carts.coupon_notice`.
 */
export async function revalidateCartCoupons(cartId: number): Promise<string> {
  const cartRow = (await db.select().from(carts).where(eq(carts.id, cartId)).limit(1))[0];
  if (!cartRow) return "";
  const storedCodes = parseCodeList(cartRow.couponCode, cartRow.couponCodes);
  if (storedCodes.length === 0) return "";

  const rows = await db
    .select({
      itemId: cartItems.id,
      quantity: cartItems.quantity,
      variant: productVariants,
      product: products,
      categorySlug: categories.slug,
    })
    .from(cartItems)
    .innerJoin(productVariants, eq(cartItems.variantId, productVariants.id))
    .innerJoin(products, eq(productVariants.productId, products.id))
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .where(eq(cartItems.cartId, cartId));

  if (rows.length === 0) {
    await db
      .update(carts)
      .set({ couponCode: null, couponCodes: [], couponNotice: "" })
      .where(eq(carts.id, cartId));
    return "";
  }

  const now = new Date();
  const lines = rows.map((r) => {
    const regularUnit = r.variant.priceOverride ?? r.product.basePrice;
    const promo = computeProductPromoPricing(r.product, now);
    return {
      itemId: r.itemId,
      variantId: r.variant.id,
      productId: r.product.id,
      categoryId: r.product.categoryId ?? null,
      collectionId: r.product.collectionId ?? null,
      categorySlug: r.categorySlug ?? null,
      name: r.product.name,
      slug: r.product.slug,
      size: r.variant.size,
      colour: r.variant.colour,
      unitPrice: promo.isActive ? Math.min(regularUnit, promo.effectivePrice) : regularUnit,
      quantity: r.quantity,
    };
  });

  const [user, settings] = await Promise.all([getCurrentUser(), getSettings()]);
  const evaluated = await evaluateCartDiscounts({
    lines,
    couponCodes: storedCodes,
    customer: user ? { userId: user.id, email: user.email, phone: user.phone } : undefined,
    freeDeliveryThreshold: Number(settings.free_delivery_threshold) || 0,
    mode: user ? "checkout_strict" : "cart_preview",
    now,
  });

  if (evaluated.rejectedCodes.length === 0) {
    if (cartRow.couponNotice) {
      await db.update(carts).set({ couponNotice: "" }).where(eq(carts.id, cartId));
    }
    return "";
  }

  const rejectedSet = new Set(evaluated.rejectedCodes.map((r) => r.code));
  const kept = storedCodes.filter((c) => !rejectedSet.has(c));
  const notice = evaluated.rejectedCodes
    .map((r) => `Coupon ${r.code} was removed after your cart changed: ${r.reason}`)
    .join(" ");

  await db
    .update(carts)
    .set({
      couponCode: kept[0] ?? null,
      couponCodes: kept,
      couponNotice: notice.slice(0, 400),
    })
    .where(eq(carts.id, cartId));

  return notice;
}

export async function clearCartCouponNotice(): Promise<void> {
  const cart = await getCart();
  if (!cart.id) return;
  await db.update(carts).set({ couponNotice: "" }).where(eq(carts.id, cart.id));
  revalidatePath("/cart");
  revalidatePath("/checkout");
}

export async function updateCartLine(itemId: number, quantity: number) {
  const cleanId = Math.trunc(Number(itemId));
  const cleanQty = Math.trunc(Number(quantity));
  if (!Number.isInteger(cleanId) || cleanId <= 0 || !Number.isFinite(cleanQty)) {
    return { ok: false, message: "Invalid cart item." };
  }
  const cart = await getCart();
  if (!cart.id) return { ok: false, message: "Your cart is empty." };

  if (cleanQty <= 0) {
    await db.delete(cartItems).where(and(eq(cartItems.id, cleanId), eq(cartItems.cartId, cart.id)));
  } else {
    await db
      .update(cartItems)
      .set({ quantity: Math.min(99, cleanQty) })
      .where(and(eq(cartItems.id, cleanId), eq(cartItems.cartId, cart.id)));
  }
  const couponNotice = await revalidateCartCoupons(cart.id);
  revalidatePath("/cart");
  revalidatePath("/checkout");
  return { ok: true, message: couponNotice || "Cart updated.", couponNotice };
}

export async function removeCartLine(itemId: number) {
  const cleanId = Math.trunc(Number(itemId));
  if (!Number.isInteger(cleanId) || cleanId <= 0) {
    return { ok: false, message: "Invalid cart item." };
  }
  const cart = await getCart();
  if (!cart.id) return { ok: false, message: "Your cart is empty." };

  await db.delete(cartItems).where(and(eq(cartItems.id, cleanId), eq(cartItems.cartId, cart.id)));
  const couponNotice = await revalidateCartCoupons(cart.id);
  revalidatePath("/cart");
  revalidatePath("/checkout");
  return { ok: true, message: couponNotice || "Item removed.", couponNotice };
}

async function getActionRateLimitKey(userId: number | null, guestId: string | null): Promise<string> {
  let ip = "unknown";
  try {
    const h = await headers();
    const xff = h.get("x-forwarded-for");
    ip = xff ? (xff.split(",")[0]?.trim() || "unknown") : (h.get("x-real-ip")?.trim() || "unknown");
  } catch {
    ip = "unknown";
  }
  return `${ip}:${userId ?? guestId ?? "anon"}`;
}

export async function applyCoupon(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const code = normalizeCouponCode(String(formData.get("code") ?? ""));
  const cartId = await getOrCreateCartId();
  if (!code) {
    await db
      .update(carts)
      .set({ couponCode: null, couponCodes: [], couponNotice: "" })
      .where(eq(carts.id, cartId));
    revalidatePath("/cart");
    revalidatePath("/checkout");
    return { ok: true, message: "Coupon removed." };
  }

  const [cart, user, guestId, cartRow, coupon, zones, settings] = await Promise.all([
    getCart(),
    getCurrentUser(),
    peekGuestId(),
    db.select().from(carts).where(eq(carts.id, cartId)).limit(1).then((r) => r[0]),
    getCoupon(code),
    listDeliveryZones(),
    getSettings(),
  ]);

  const rawEmail = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 160);
  const rawPhone = String(formData.get("phone") ?? "").trim().slice(0, 40);

  // Rate-limit coupon validation attempts against brute-force code guessing (§11)
  const rlKey = await getActionRateLimitKey(user?.id ?? null, guestId);
  const rl = checkRateLimit("coupon-apply", rlKey, 20, 5 * 60_000);
  if (!rl.allowed) {
    const msg = "Too many coupon attempts. Please wait a few minutes and try again.";
    await logCouponAttempt({
      couponId: coupon?.id ?? null,
      attemptedCode: code,
      outcome: "failed",
      reasonCode: "rate_limited",
      reasonMessage: msg,
      userId: user?.id ?? null,
      sessionId: guestId,
      customerEmail: rawEmail || user?.email,
      customerPhone: rawPhone || user?.phone,
      cartSubtotal: cart.subtotal,
    });
    return { ok: false, message: msg };
  }

  if (!coupon) {
    const msg = "Invalid coupon code. Please check the spelling and try again.";
    await logCouponAttempt({
      couponId: null,
      attemptedCode: code,
      outcome: "failed",
      reasonCode: "invalid_code",
      reasonMessage: msg,
      userId: user?.id ?? null,
      sessionId: guestId,
      customerEmail: rawEmail || user?.email,
      customerPhone: rawPhone || user?.phone,
      cartSubtotal: cart.subtotal,
    });
    return { ok: false, message: msg };
  }

  if (coupon.isAutomatic || coupon.type === "automatic") {
    const msg =
      "This promotion applies automatically when qualifying items are in your cart — no code needed.";
    await logCouponAttempt({
      couponId: coupon.id,
      attemptedCode: code,
      outcome: "failed",
      reasonCode: "automatic_no_code",
      reasonMessage: msg,
      userId: user?.id ?? null,
      sessionId: guestId,
      customerEmail: rawEmail || user?.email,
      customerPhone: rawPhone || user?.phone,
      cartSubtotal: cart.subtotal,
    });
    return { ok: false, message: msg };
  }

  const existingCodes = parseCodeList(cartRow?.couponCode, cartRow?.couponCodes);
  if (existingCodes.includes(code)) {
    return { ok: false, message: `Code ${code} is already applied to your cart.` };
  }

  if (cart.lines.length === 0) {
    return { ok: false, message: "Add at least one item to your cart before applying a code." };
  }

  const rawDelivery = String(formData.get("deliveryMethod") ?? "").trim();
  const zoneId = Number(formData.get("zoneId") ?? 0);
  const selectedZone =
    zones.find((z) => z.id === zoneId) ??
    (rawDelivery ? zones.find((z) => z.method === rawDelivery) : zones.find((z) => z.fee > 0));
  const deliveryMethod = rawDelivery || selectedZone?.method || null;
  const baseDeliveryFee = deliveryMethod === "pickup" ? 0 : (selectedZone?.fee ?? 0);

  const hasCustomerHint = Boolean(user || rawEmail || rawPhone);
  const singleEval = await evaluateCartDiscounts({
    lines: cart.lines,
    couponCodes: [code],
    customer: {
      userId: user?.id ?? null,
      email: rawEmail || user?.email || null,
      phone: rawPhone || user?.phone || null,
    },
    deliveryMethod,
    baseDeliveryFee,
    freeDeliveryThreshold: Number(settings.free_delivery_threshold) || 0,
    mode: hasCustomerHint ? "checkout_strict" : "cart_preview",
  });

  const rejected = singleEval.rejectedCodes.find((r) => r.code === code);
  if (rejected) {
    await logCouponAttempt({
      couponId: coupon.id,
      attemptedCode: code,
      outcome: rejected.identityConflict ? "conflict" : "failed",
      reasonCode: rejected.reasonCode,
      reasonMessage: rejected.reason,
      userId: user?.id ?? null,
      sessionId: guestId,
      customerEmail: rawEmail || user?.email,
      customerPhone: rawPhone || user?.phone,
      cartSubtotal: cart.subtotal,
    });
    return { ok: false, message: rejected.reason };
  }

  // Enforce non-stackable vs stackable combination rules (§3 & §4)
  let nextCodes: string[] = [code];
  let replacedNote = "";

  if (existingCodes.length > 0) {
    if (coupon.isStackable) {
      const existingCoupons = await Promise.all(existingCodes.map((c) => getCoupon(c)));
      const allExistingStackable = existingCoupons.every((c) => c && c.isStackable);
      if (allExistingStackable) {
        nextCodes = [...existingCodes, code].slice(0, 5);
      } else {
        replacedNote = ` Cannot be combined with ${existingCodes.join(", ")} — replaced with ${code}.`;
      }
    } else {
      replacedNote = ` Cannot be combined with another promotion — replaced ${existingCodes.join(", ")} with ${code}.`;
    }
  }

  await db
    .update(carts)
    .set({ couponCode: nextCodes[0] ?? null, couponCodes: nextCodes, couponNotice: "" })
    .where(eq(carts.id, cartId));

  // Record 'applied' lifecycle event in analytics (does NOT consume redemption allowance!)
  await logCouponAttempt({
    couponId: coupon.id,
    attemptedCode: code,
    outcome: "applied",
    reasonCode: "",
    reasonMessage: nextCodes.length > 1 ? `Combined with ${existingCodes.join(", ")}` : "Applied to cart",
    userId: user?.id ?? null,
    sessionId: guestId,
    customerEmail: rawEmail || user?.email,
    customerPhone: rawPhone || user?.phone,
    cartSubtotal: cart.subtotal,
  });

  revalidatePath("/cart");
  revalidatePath("/checkout");

  const combinedEval = await evaluateCartDiscounts({
    lines: cart.lines,
    couponCodes: nextCodes,
    customer: {
      userId: user?.id ?? null,
      email: rawEmail || user?.email || null,
      phone: rawPhone || user?.phone || null,
    },
    deliveryMethod,
    baseDeliveryFee,
    freeDeliveryThreshold: Number(settings.free_delivery_threshold) || 0,
    mode: hasCustomerHint ? "checkout_strict" : "cart_preview",
  });

  const wasSuperseded = combinedEval.skippedPromotions.find((s) => s.code === code);
  if (wasSuperseded) {
    return {
      ok: true,
      message: `Code ${code} cannot be combined with the current automatic promotion — the higher-value discount remains applied.${replacedNote}`,
    };
  }
  if (combinedEval.pendingVerificationCodes.includes(code)) {
    return {
      ok: true,
      message: `Code ${code} applied — first-order eligibility will be verified at checkout using your email and phone.${replacedNote}`,
    };
  }
  return {
    ok: true,
    message:
      nextCodes.length > 1
        ? `Code ${code} combined with ${existingCodes.join(", ")}.`
        : `Code ${code} applied.${replacedNote}`,
  };
}

export async function removeCouponCode(codeToRemove?: string): Promise<ActionState> {
  const cartId = await getOrCreateCartId();
  const clean = codeToRemove ? normalizeCouponCode(codeToRemove) : "";
  if (!clean) {
    await db
      .update(carts)
      .set({ couponCode: null, couponCodes: [], couponNotice: "" })
      .where(eq(carts.id, cartId));
  } else {
    const cartRow = (await db.select().from(carts).where(eq(carts.id, cartId)).limit(1))[0];
    const remaining = parseCodeList(cartRow?.couponCode, cartRow?.couponCodes).filter(
      (c) => c !== clean,
    );
    await db
      .update(carts)
      .set({ couponCode: remaining[0] ?? null, couponCodes: remaining, couponNotice: "" })
      .where(eq(carts.id, cartId));
  }
  revalidatePath("/cart");
  revalidatePath("/checkout");
  return { ok: true, message: clean ? `Code ${clean} removed.` : "Coupons removed." };
}

/* ------------------------------ Auth ------------------------------- */

export async function registerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const fullName = String(formData.get("fullName") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  const next = String(formData.get("next") ?? "/account");

  if (!email || !password || password.length < 6) {
    return { ok: false, message: "Please enter an email and a password of at least 6 characters." };
  }
  const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing[0]) {
    return { ok: false, message: "An account with that email already exists. Please sign in." };
  }
  const inserted = await db
    .insert(users)
    .values({ email, phone, fullName, passwordHash: hashPassword(password), role: "customer" })
    .returning();
  await mergeGuestCart(inserted[0].id);
  await createSession(inserted[0].id);
  redirect(resolvePostAuthTarget(next, "customer"));
}

export async function loginAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const identifier = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const next = String(formData.get("next") ?? "");
  const user = await findUserByIdentifier(identifier);
  const passwordOk = user?.passwordHash ? verifyPassword(password, user.passwordHash) : false;
  if (!user || !passwordOk) {
    return { ok: false, message: "Those details did not match our records." };
  }
  const channel = user.registrationMethod === "whatsapp" ? "whatsapp" : user.registrationMethod === "email" ? "email" : null;
  const unverified =
    channel &&
    ((channel === "email" && !user.emailVerifiedAt) || (channel === "whatsapp" && !user.phoneVerifiedAt));
  if (unverified) {
    const target = channel === "email" ? (user.email.endsWith("@whatsapp.ossz") ? "" : user.email) : (user.phone ?? "");
    const qs = new URLSearchParams({ channel, target, next: next || "/account" });
    redirect(`/verify-otp?${qs.toString()}`);
  }
  if (!user.isActive) {
    return { ok: false, message: "This account has been deactivated. Contact OSSZ Collections if you need help." };
  }
  await mergeGuestCart(user.id);
  await linkGuestDataToCustomer({
    userId: user.id,
    verifiedEmail: user.email,
    verifiedPhoneDigits: user.phone,
  });
  await createSession(user.id);
  redirect(resolvePostAuthTarget(next, user.role as Role));
}

export async function logoutAction() {
  await destroySession();
  redirect("/");
}

export async function updateProfileAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Please sign in." };
  const fullName = String(formData.get("fullName") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const patch: Record<string, string> = { fullName, phone };
  if (password) {
    if (password.length < 6) return { ok: false, message: "Password must be at least 6 characters." };
    patch.passwordHash = hashPassword(password);
  }
  await db.update(users).set(patch).where(eq(users.id, user.id));
  revalidatePath("/account/profile");
  return { ok: true, message: "Your details have been saved." };
}

/* ---------------------------- Addresses ---------------------------- */

export async function saveAddressAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Please sign in." };
  const id = Number(formData.get("id") ?? 0);
  const values = {
    userId: user.id,
    label: String(formData.get("label") ?? "Home"),
    fullName: String(formData.get("fullName") ?? ""),
    phone: String(formData.get("phone") ?? ""),
    city: String(formData.get("city") ?? "Douala"),
    area: String(formData.get("area") ?? ""),
    street: String(formData.get("street") ?? ""),
    notes: String(formData.get("notes") ?? ""),
  };
  if (!values.fullName || !values.phone) {
    return { ok: false, message: "A name and phone number are required." };
  }
  if (id) {
    await db.update(addresses).set(values).where(and(eq(addresses.id, id), eq(addresses.userId, user.id)));
  } else {
    await db.insert(addresses).values(values);
  }
  revalidatePath("/account/addresses");
  return { ok: true, message: "Address saved." };
}

export async function deleteAddressAction(formData: FormData) {
  const user = await getCurrentUser();
  if (!user) return;
  const id = Number(formData.get("id") ?? 0);
  await db.delete(addresses).where(and(eq(addresses.id, id), eq(addresses.userId, user.id)));
  revalidatePath("/account/addresses");
}

/* ---------------------------- Wishlist ----------------------------- */

export async function toggleWishlist(productId: number): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Please sign in to save pieces to your wishlist." };
  const existing = await db
    .select()
    .from(wishlists)
    .where(and(eq(wishlists.userId, user.id), eq(wishlists.productId, productId)))
    .limit(1);
  if (existing[0]) {
    await db.delete(wishlists).where(eq(wishlists.id, existing[0].id));
    revalidatePath("/account/wishlist");
    return { ok: true, message: "Removed from your wishlist." };
  }
  await db.insert(wishlists).values({ userId: user.id, productId });
  revalidatePath("/account/wishlist");
  return { ok: true, message: "Saved to your wishlist." };
}

/* ---------------------------- Checkout ----------------------------- */

export async function placeOrderAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await getCurrentUser();
  const cart = await getCart();
  if (!cart.id || cart.lines.length === 0) {
    return { ok: false, message: "Your cart is empty." };
  }

  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const phone = String(formData.get("phone") ?? "").trim();
  const customerName = String(formData.get("customerName") ?? "").trim();
  const deliveryMethod = String(formData.get("deliveryMethod") ?? "national");
  const zoneId = Number(formData.get("zoneId") ?? 0);
  const paymentMethod = String(formData.get("paymentMethod") ?? "mobile_money_mtn");
  const createAccount = formData.get("createAccount") === "on";
  const password = String(formData.get("password") ?? "");

  if (!customerName) {
    return { ok: false, message: "Please provide your name." };
  }
  if (!email && !phone) {
    return { ok: false, message: "Please provide either an email address or a phone number so we can reach you." };
  }

  const [zones, settings] = await Promise.all([listDeliveryZones(), getSettings()]);
  const zone = zones.find((z) => z.id === zoneId) ?? zones.find((z) => z.method === deliveryMethod);
  const baseDeliveryFee = deliveryMethod === "pickup" ? 0 : (zone?.fee ?? 6500);

  let userId = user?.id ?? null;
  let createdNewUserId: number | null = null;
  if (!user && createAccount && email && password.length >= 6) {
    const exists = (await db.select().from(users).where(eq(users.email, email)).limit(1))[0];
    if (!exists) {
      const created = await db
        .insert(users)
        .values({
          email,
          phone,
          fullName: customerName,
          passwordHash: hashPassword(password),
          role: "customer",
        })
        .returning();
      userId = created[0].id;
      createdNewUserId = created[0].id;
    }
  }

  const shipping = {
    fullName: customerName,
    phone,
    city: String(formData.get("city") ?? "Douala"),
    area: String(formData.get("area") ?? ""),
    street: String(formData.get("street") ?? ""),
    notes: String(formData.get("notes") ?? ""),
    zone: zone?.name ?? "In-store pickup",
  };

  const orderNumber = makeOrderNumber();
  const cartId = cart.id;

  let createdOrderId: number;
  try {
    createdOrderId = await db.transaction(async (tx) => {
      const pricing = await evaluateCartDiscounts({
        lines: cart.lines,
        couponCodes: cart.couponCodes,
        customer: {
          userId,
          email,
          phone,
          isCreatingAccount: createAccount,
        },
        deliveryMethod,
        baseDeliveryFee,
        freeDeliveryThreshold: Number(settings.free_delivery_threshold) || 0,
        mode: "checkout_strict",
        executor: tx,
      });

      const appliedCouponLabel = pricing.appliedPromotions
        .map((p) => (p.isAutomatic ? p.name : p.code))
        .join(", ");
      const primaryPromo =
        pricing.appliedPromotions.find((p) => !p.isAutomatic) ?? pricing.appliedPromotions[0];
      const initialPaymentStatus = paymentMethod === "cash_on_delivery" ? "pending" : "paid";
      const hasAnyPromo = pricing.appliedPromotions.some(
        (p) => p.discountAmount > 0 || p.shippingDiscount > 0,
      );
      const initialRedemptionStatus = !hasAnyPromo
        ? "none"
        : initialPaymentStatus === "paid"
          ? "redeemed"
          : "reserved";

      const inserted = await tx
        .insert(orders)
        .values({
          orderNumber,
          userId,
          guestEmail: email,
          guestPhone: phone,
          customerName,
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
          redemptionStatus: initialRedemptionStatus,
          appliedPromotions: pricing.appliedPromotions,
          paymentMethod,
          paymentStatus: initialPaymentStatus,
          deliveryMethod,
          deliveryZone: zone?.name ?? "In-store pickup",
          shippingSnapshot: shipping,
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
          orderNumber,
          userId,
          email,
          phone,
          subtotal: pricing.subtotal,
          total: pricing.total,
          appliedPromotions: pricing.appliedPromotions,
          initialStatus: initialPaymentStatus === "paid" ? "redeemed" : "reserved",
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

  revalidatePath("/cart");
  revalidatePath("/checkout");
  revalidatePath("/admin/coupons");
  revalidatePath("/offers-rewards");
  revalidatePath("/account/rewards");
  redirect(`/order/${orderNumber}?email=${encodeURIComponent(email)}`);
}

/* -------------------------- Appointments --------------------------- */

export async function bookAppointmentAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await getCurrentUser();
  const name = String(formData.get("name") ?? "").trim();
  const contact = String(formData.get("contact") ?? "").trim();
  const service = String(formData.get("service") ?? "Styling session");
  const date = String(formData.get("date") ?? "");
  const time = String(formData.get("time") ?? "");
  const notes = String(formData.get("notes") ?? "");

  if (!name || !contact || !date || !time) {
    return { ok: false, message: "Please complete your name, contact, date and time." };
  }
  const start = new Date(`${date}T${time}:00`);
  if (Number.isNaN(start.getTime())) {
    return { ok: false, message: "That date and time could not be read." };
  }
  if (start.getTime() < Date.now()) {
    return { ok: false, message: "Please choose a time in the future." };
  }
  const end = new Date(start.getTime() + 60 * 60 * 1000);

  const clash = await db
    .select()
    .from(appointments)
    .where(and(eq(appointments.slotStart, start), eq(appointments.status, "confirmed")))
    .limit(1);
  if (clash[0]) {
    return { ok: false, message: "That slot has just been taken — please choose another time." };
  }

  const reference = makeReference("APT");
  const inserted = await db.insert(appointments).values({
    reference,
    userId: user?.id ?? null,
    guestName: name,
    guestContact: contact,
    service,
    slotStart: start,
    slotEnd: end,
    status: "requested",
    notes,
  }).returning();
  await notifyAppointment({
    appointmentId: inserted[0]?.id ?? 0,
    contact,
    name,
    reference,
    when: start.toLocaleString("en-GB"),
    kind: "requested",
  });

  revalidatePath("/appointments");
  revalidatePath("/account/appointments");
  return { ok: true, message: `Thank you, ${name}. Your request ${reference} has been received — our stylist will confirm shortly.` };
}

export async function cancelAppointmentAction(formData: FormData) {
  const user = await getCurrentUser();
  const id = Number(formData.get("id") ?? 0);
  if (!user) return;
  await db
    .update(appointments)
    .set({ status: "cancelled" })
    .where(and(eq(appointments.id, id), eq(appointments.userId, user.id)));
  revalidatePath("/account/appointments");
}

/* ------------------------ Newsletter / contact ---------------------- */

export async function newsletterAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (!email.includes("@")) return { ok: false, message: "Please enter a valid email address." };
  await db.insert(newsletterSignups).values({ email }).onConflictDoNothing();
  return { ok: true, message: "Thank you — you are on the list." };
}

export async function contactAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const name = String(formData.get("name") ?? "").trim();
  const contact = String(formData.get("contact") ?? "").trim();
  const message = String(formData.get("message") ?? "").trim();
  if (!name || !contact || !message) {
    return { ok: false, message: "Please complete every field so we can reply." };
  }

  const inserted = await db.insert(contactMessages).values({ name, contact, message }).returning();
  const row = inserted[0];

  // Forward to OSSZ team email
  await sendEmail({
    to: "info@osszcollection.com",
    subject: `New message from ${name} — ${contact}`,
    body: `New customer message received.\n\nName: ${name}\nContact: ${contact}\nMessage:\n${message}\n\nReply in the backoffice: https://osszcollections.cm/admin/contact`,
    appointmentId: null,
    orderId: row.id,
  });

  return { ok: true, message: "Thank you for writing to us. We reply within one business day." };
}

export async function sendMessageReplyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const messageId = Number(formData.get("messageId") ?? "0");
  const reply = String(formData.get("reply") ?? "").trim();

  if (!messageId || !reply) {
    return { ok: false, message: "Please select a message and write a reply." };
  }

  const msg = (
    await db.select().from(contactMessages).where(eq(contactMessages.id, messageId)).limit(1)
  )[0];
  if (!msg) {
    return { ok: false, message: "That message could not be found." };
  }

  // Mark as handled
  await db.update(contactMessages).set({ handled: true }).where(eq(contactMessages.id, messageId));

  // Send reply via email if contact has email
  if (msg.contact.includes("@")) {
    await sendEmail({
      to: msg.contact,
      subject: `OSSZ Collections — regarding your message`,
      body: `Dear ${msg.name},\n\nThank you for reaching out to OSSZ Collections.\n\n${reply}\n\nWith warm regards,\nOSSZ Collections\nAnge Raphaël, behind University of Douala, Campus 1, Douala, Cameroon\n\nhttps://osszcollection.com`,
      orderId: null,
      appointmentId: null,
    });
  }

  // Queue WhatsApp message for staff to send if phone number
  if (msg.contact.replace(/\D/g, "").length >= 7) {
    await queueWhatsApp({
      to: msg.contact,
      body: `Hello ${msg.name}, thank you for your message. ${reply}`,
      orderId: null,
      appointmentId: null,
    });
  }

  return { ok: true, message: `Your reply has been sent to ${msg.name}.` };
}

/* --------------------------- Order lookup --------------------------- */

export async function lookupOrder(orderNumber: string, contact: string) {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.orderNumber, orderNumber.trim().toUpperCase()))
    .limit(1);
  const order = rows[0];
  if (!order) return null;
  const cleanContact = contact.trim().toLowerCase();
  const orderEmail = order.guestEmail.trim().toLowerCase();
  const inputPhone = contact.replace(/\D/g, "");
  const orderPhone = order.guestPhone.replace(/\D/g, "");

  const emailMatches = orderEmail.length > 0 && cleanContact.includes("@") && orderEmail === cleanContact;
  const phoneMatches = orderPhone.length >= 6 && inputPhone.length >= 6 && orderPhone === inputPhone;
  if (!emailMatches && !phoneMatches) return null;
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  return { order, items };
}

export async function getProductImage(productId: number) {
  const rows = await db
    .select()
    .from(productImages)
    .where(eq(productImages.productId, productId))
    .limit(1);
  return rows[0]?.url ?? "";
}

/**
 * Authenticates without redirecting, so the Buy-now panel can sign a visitor in
 * without navigating away from their selection.
 */
export async function inlineLoginAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const identifier = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!identifier || !password) {
    return { ok: false, message: "Please enter your email and password." };
  }
  const user = await findUserByIdentifier(identifier);
  const passwordOk = user?.passwordHash ? verifyPassword(password, user.passwordHash) : false;
  if (!user || !passwordOk) {
    return { ok: false, message: "Those details did not match our records." };
  }
  await mergeGuestCart(user.id);
  await createSession(user.id);
  revalidatePath("/");
  return { ok: true, message: user.fullName || user.email };
}

/* --------------------------- Password reset -------------------------- */

/**
 * §4.2 — request a reset link. Always reports success so the form cannot be
 * used to discover which email addresses have accounts.
 */
export async function requestPasswordResetAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const generic = {
    ok: true,
    message: "If that address has an account, a reset link is on its way.",
  };
  if (!email.includes("@")) return { ok: false, message: "Please enter a valid email address." };

  const user = (await db.select().from(users).where(eq(users.email, email)).limit(1))[0];
  if (!user) return generic;

  const token = randomBytes(24).toString("hex");
  await db.insert(passwordResets).values({
    userId: user.id,
    token,
    expiresAt: new Date(Date.now() + 1000 * 60 * 60),
  });

  await sendEmail({
    to: email,
    subject: "Reset your OSSZ Collections password",
    body: `Dear ${user.fullName || "customer"},\n\nYou may set a new password using the link below. It is valid for one hour.\n\nhttps://osszcollections.cm/reset-password?token=${token}\n\nIf you did not ask for this, you may safely ignore this message.\n\nWith warm regards,\nOSSZ Collections`,
  });

  return generic;
}

/** §4.2 — complete the reset with a valid, unused, unexpired token. */
export async function completePasswordResetAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const token = String(formData.get("token") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!token || token.length < 32) {
    return { ok: false, message: "That link is invalid. Please request a new one." };
  }
  if (password.length < 6) {
    return { ok: false, message: "Please choose a password of at least 6 characters." };
  }

  const row = (
    await db.select().from(passwordResets).where(eq(passwordResets.token, token)).limit(1)
  )[0];
  if (!row || row.usedAt || new Date(row.expiresAt) < new Date()) {
    return { ok: false, message: "That link has expired. Please request a new one." };
  }

  const consumed = await db
    .update(passwordResets)
    .set({ usedAt: new Date() })
    .where(and(eq(passwordResets.id, row.id), isNull(passwordResets.usedAt)))
    .returning({ id: passwordResets.id });
  if (!consumed[0]) {
    return { ok: false, message: "That link has already been used. Please request a new one." };
  }

  await db.update(users).set({ passwordHash: hashPassword(password) }).where(eq(users.id, row.userId));
  return { ok: true, message: "Your password has been changed. You may now sign in." };
}
