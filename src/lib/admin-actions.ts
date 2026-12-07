"use server";

import { and, eq, ne } from "drizzle-orm";
import { revalidatePath, revalidateTag } from "next/cache";
import { db } from "@/db";
import {
  appointments,
  auditLog,
  collections,
  couponPromotionalMedia,
  coupons,
  deliveryZones,
  faqs,
  homeBlocks,
  journalPosts,
  lookbookItems,
  loyaltyTransactions,
  media,
  notifications,
  productImages,
  productVariants,
  products,
  orders,
  settings,
  users,
} from "@/db/schema";
import { canFulfilOrders, canManageCatalogue, getCurrentUser, hashPassword, isAdmin } from "@/lib/auth";
import { isSafeHttpUrl, isSafeMediaOrLinkUrl } from "@/lib/file-validation";
import fs from "node:fs/promises";
import path from "node:path";
import { cleanupUnusedImageKitAssets, isMediaUrlStillReferenced } from "@/lib/imagekit";
import { normalizeDisplayLocations } from "@/lib/promo-media-types";
import { parseVideoLink } from "@/lib/social-video";
import { ORDER_STATUSES, slugify } from "@/lib/utils";
import { notifyOrderStatus } from "@/lib/notify";
import { getSettings } from "@/lib/store";
import {
  LOYALTY_BENEFIT_TEMPLATES,
  awardLoyaltyPointsForOrder,
  sanitizePromoBadge,
} from "@/lib/offers";
import {
  markOrderRedemptionsRedeemed,
  releaseOrderRedemptions,
} from "@/lib/discounts";
import type { ActionState } from "@/lib/actions";

const VALID_ROLES = new Set(["customer", "uploader", "staff", "admin"]);
const VALID_ORDER_STATUSES = new Set<string>(ORDER_STATUSES);
const VALID_PAYMENT_STATUSES = new Set(["pending", "paid", "failed", "refunded", "awaiting_verification"]);
const VALID_APPOINTMENT_STATUSES = new Set(["requested", "confirmed", "completed", "cancelled", "no_show"]);
const VALID_COUPON_TYPES = new Set([
  "percentage",
  "fixed",
  "first_order",
  "free_delivery",
  "automatic",
]);
const VALID_DISCOUNT_MODES = new Set(["percentage", "fixed", "free_shipping", "tiered"]);
const VALID_COUPON_STATUSES = new Set(["draft", "active", "disabled"]);
const VALID_APPLIES_TO = new Set(["all", "products", "categories", "collections", "variants"]);
const VALID_CUSTOMER_ELIG = new Set(["all", "first_order", "registered", "returning", "specific"]);
const VALID_BANNER_PLACEMENTS = new Set(["homepage", "offers_page", "cart", "checkout"]);

function parseBannerPlacementsField(raw: FormDataEntryValue | null): string[] {
  if (!raw) return [];
  const str = String(raw).trim();
  if (!str) return [];
  try {
    const parsed = JSON.parse(str);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .map((v) => String(v ?? "").trim())
          .filter((v) => VALID_BANNER_PLACEMENTS.has(v)),
      ),
    );
  } catch {
    return [];
  }
}

function parseIdArrayField(raw: FormDataEntryValue | null): number[] {
  if (!raw) return [];
  const str = String(raw).trim();
  if (!str) return [];
  try {
    const parsed = JSON.parse(str);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<number>();
    const out: number[] = [];
    for (const v of parsed) {
      const n = Math.trunc(Number(v));
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function parseDeliveryMethodsField(raw: FormDataEntryValue | null): string[] {
  if (!raw) return [];
  const str = String(raw).trim();
  if (!str) return [];
  try {
    const parsed = JSON.parse(str);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .map((v) => String(v ?? "").trim())
          .filter((v) => VALID_DELIVERY_METHODS.has(v)),
      ),
    );
  } catch {
    return [];
  }
}

function parseTiersField(raw: FormDataEntryValue | null): Array<{
  minQty: number;
  minSubtotal: number;
  mode: "percentage" | "fixed";
  value: number;
}> {
  if (!raw) return [];
  const str = String(raw).trim();
  if (!str) return [];
  try {
    const parsed = JSON.parse(str);
    if (!Array.isArray(parsed)) return [];
    const out: Array<{
      minQty: number;
      minSubtotal: number;
      mode: "percentage" | "fixed";
      value: number;
    }> = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const minQty = Math.max(0, Math.trunc(Number(obj.minQty ?? 0) || 0));
      const minSubtotal = Math.max(0, Math.trunc(Number(obj.minSubtotal ?? 0) || 0));
      const mode = obj.mode === "fixed" ? "fixed" : "percentage";
      const valRaw = Number(obj.value ?? 0);
      if (!Number.isFinite(valRaw) || valRaw <= 0) continue;
      const clamped = mode === "percentage" ? Math.min(100, valRaw) : valRaw;
      out.push({ minQty, minSubtotal, mode, value: Math.round(clamped * 100) / 100 });
    }
    return out
      .sort((a, b) => a.minQty - b.minQty || a.minSubtotal - b.minSubtotal)
      .slice(0, 12);
  } catch {
    return [];
  }
}
const VALID_JOURNAL_STATUSES = new Set(["draft", "published"]);
const VALID_BLOCK_TYPES = new Set([
  "hero",
  "banner",
  "quote",
  "editorial",
  "lookbook",
  "feature",
  "announcement",
]);

function parseOptionalDate(raw: FormDataEntryValue | null): Date | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const ts = Date.parse(s);
  return Number.isNaN(ts) ? null : new Date(ts);
}
const VALID_DELIVERY_METHODS = new Set(["douala_local", "national", "pickup"]);

function posInt(raw: FormDataEntryValue | null): number {
  const n = Math.trunc(Number(raw ?? 0));
  return Number.isInteger(n) && n > 0 ? n : 0;
}

function nonNegInt(raw: FormDataEntryValue | null, fallback = 0): number {
  const n = Math.trunc(Number(raw ?? fallback));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

async function requireRole(check: "catalogue" | "orders" | "admin") {
  const user = await getCurrentUser();
  if (!user) throw new Error("Not signed in");
  const allowed =
    check === "catalogue"
      ? canManageCatalogue(user.role)
      : check === "orders"
        ? canFulfilOrders(user.role)
        : isAdmin(user.role);
  if (!allowed) throw new Error("You do not have permission for this action");
  return user;
}

async function log(actorId: number, actorEmail: string, action: string, detail: string) {
  await db.insert(auditLog).values({ actorId, actorEmail, action, detail });
}

/* ---------------------------- Orders ------------------------------- */

export async function trackOrderAction(formData: FormData) {
  const user = await requireRole("orders");
  const orderNumber = String(formData.get("orderNumber") ?? "").trim().toUpperCase();
  const status = String(formData.get("status") ?? "").trim();
  if (!orderNumber || !VALID_ORDER_STATUSES.has(status)) return;
  const order = (
    await db.select().from(orders).where(eq(orders.orderNumber, orderNumber)).limit(1)
  )[0];
  if (!order) return;
  await db.update(orders).set({ status, updatedAt: new Date() }).where(eq(orders.id, order.id));
  if (status === "delivered") {
    await markOrderRedemptionsRedeemed(order.id).catch(() => {});
    const settingsMap = await getSettings();
    await awardLoyaltyPointsForOrder(order.id, "delivered", settingsMap).catch(() => {});
  } else if (status === "cancelled" || status === "returned") {
    await releaseOrderRedemptions(order.id, `Order marked ${status}`).catch(() => {});
  }
  await notifyOrderStatus(order.id, status);
  await log(user.id, user.email, "order.quickTrack", `${orderNumber} → ${status}`);
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${order.id}`);
  revalidatePath("/admin/coupons");
  revalidatePath("/account/rewards");
  revalidatePath("/offers-rewards");
}

export async function updateOrderStatusAction(formData: FormData) {
  const user = await requireRole("orders");
  const id = posInt(formData.get("id"));
  const status = String(formData.get("status") ?? "").trim();
  if (!id || !VALID_ORDER_STATUSES.has(status)) return;
  await db.update(orders).set({ status, updatedAt: new Date() }).where(eq(orders.id, id));
  if (status === "delivered") {
    await markOrderRedemptionsRedeemed(id).catch(() => {});
    const settingsMap = await getSettings();
    await awardLoyaltyPointsForOrder(id, "delivered", settingsMap).catch(() => {});
  } else if (status === "cancelled" || status === "returned") {
    await releaseOrderRedemptions(id, `Order marked ${status}`).catch(() => {});
  }
  await notifyOrderStatus(id, status);
  await log(user.id, user.email, "order.status", `Order ${id} → ${status}`);
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${id}`);
  revalidatePath("/admin/coupons");
  revalidatePath("/account/rewards");
  revalidatePath("/offers-rewards");
}

export async function updatePaymentStatusAction(formData: FormData) {
  const user = await requireRole("orders");
  const id = posInt(formData.get("id"));
  const paymentStatus = String(formData.get("paymentStatus") ?? "").trim();
  if (!id || !VALID_PAYMENT_STATUSES.has(paymentStatus)) return;
  await db.update(orders).set({ paymentStatus, updatedAt: new Date() }).where(eq(orders.id, id));
  if (paymentStatus === "paid") {
    // Idempotent: marks reserved coupon allocations as 'redeemed' exactly once (§6)
    await markOrderRedemptionsRedeemed(id).catch(() => {});
    const settingsMap = await getSettings();
    await awardLoyaltyPointsForOrder(id, "paid", settingsMap).catch(() => {});
  } else if (paymentStatus === "failed" || paymentStatus === "refunded") {
    // Releases reservation/redemption immediately so allowance is returned (§6)
    await releaseOrderRedemptions(id, `Payment marked ${paymentStatus}`).catch(() => {});
  }
  await log(user.id, user.email, "order.payment", `Order ${id} → ${paymentStatus}`);
  revalidatePath(`/admin/orders/${id}`);
  revalidatePath("/admin/coupons");
  revalidatePath("/account/rewards");
  revalidatePath("/offers-rewards");
}

/* --------------------------- Inventory ------------------------------ */

export async function updateStockAction(formData: FormData) {
  const user = await requireRole("orders");
  const id = posInt(formData.get("variantId"));
  if (!id) return;
  const stockQty = nonNegInt(formData.get("stockQty"), 0);
  await db.update(productVariants).set({ stockQty }).where(eq(productVariants.id, id));
  await log(user.id, user.email, "stock.adjust", `Variant ${id} → ${stockQty}`);
  revalidatePath("/admin/inventory");
  revalidatePath("/admin/products");
}

/* ---------------------------- Products ------------------------------ */

export async function saveProductAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireRole("catalogue");
  const id = posInt(formData.get("id"));
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, message: "Please give the piece a name." };

  const rawVideoUrl = String(formData.get("videoUrl") ?? "").trim();
  let normalizedVideoUrl = "";
  if (rawVideoUrl) {
    const parsedVideo = parseVideoLink(rawVideoUrl);
    if (!parsedVideo) {
      return {
        ok: false,
        message: "Product video must be an uploaded video or a valid YouTube, Facebook, Instagram, TikTok, or Vimeo link.",
      };
    }
    normalizedVideoUrl = parsedVideo.originalUrl;
  }

  // Capture existing URLs before mutation for Safe Replacement cleanup
  let prevImages: string[] = [];
  let prevVideoUrl = "";
  if (id) {
    const [existingProduct, existingImgs] = await Promise.all([
      db.select({ videoUrl: products.videoUrl }).from(products).where(eq(products.id, id)).limit(1),
      db.select({ url: productImages.url }).from(productImages).where(eq(productImages.productId, id)),
    ]);
    prevVideoUrl = existingProduct[0]?.videoUrl ?? "";
    prevImages = existingImgs.map((r) => r.url);
  }

  const values = {
    name,
    slug: String(formData.get("slug") || slugify(name)),
    description: String(formData.get("description") ?? ""),
    details: String(formData.get("details") ?? ""),
    careInstructions: String(formData.get("careInstructions") ?? ""),
    videoUrl: normalizedVideoUrl,
    basePrice: nonNegInt(formData.get("basePrice"), 0),
    ...(formData.has("promoManaged")
      ? (() => {
          const base = nonNegInt(formData.get("basePrice"), 0);
          const rawPromo = String(formData.get("promoPrice") ?? "").trim();
          const parsedPromo = rawPromo ? posInt(rawPromo) : 0;
          const promoPrice = parsedPromo > 0 && parsedPromo < base ? parsedPromo : null;
          return {
            promoPrice,
            promoBadge: promoPrice ? sanitizePromoBadge(String(formData.get("promoBadge") ?? "")) : "",
            promoStartsAt: promoPrice ? parseOptionalDate(formData.get("promoStartsAt")) : null,
            promoEndsAt: promoPrice ? parseOptionalDate(formData.get("promoEndsAt")) : null,
          };
        })()
      : {}),
    categoryId: posInt(formData.get("categoryId")) || null,
    collectionId: posInt(formData.get("collectionId")) || null,
    isPublished: formData.get("isPublished") === "on",
    isFeatured: formData.get("isFeatured") === "on",
    seoTitle: String(formData.get("seoTitle") ?? ""),
    seoDescription: String(formData.get("seoDescription") ?? ""),
  };

  let productId = id;
  if (id) {
    await db.update(products).set(values).where(eq(products.id, id));
  } else {
    const inserted = await db.insert(products).values(values).returning();
    productId = inserted[0].id;
  }

  const photosManaged = formData.get("photosManaged") === "1";
  const photos = String(formData.get("photos") ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => Boolean(line) && isSafeMediaOrLinkUrl(line));

  if (photosManaged || photos.length > 0) {
    await db.delete(productImages).where(eq(productImages.productId, productId));
    for (const [index, url] of photos.entries()) {
      await db.insert(productImages).values({ productId, url, altText: name, sortOrder: index });
    }
  }

  const sizes = String(formData.get("sizes") ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const colours = String(formData.get("colours") ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  if (sizes.length && colours.length) {
    const existing = await db.select().from(productVariants).where(eq(productVariants.productId, productId));
    for (const colour of colours) {
      for (const size of sizes) {
        const match = existing.find((v) => v.size === size && v.colour === colour);
        if (!match) {
          await db.insert(productVariants).values({
            productId,
            size,
            colour,
            sku: `${values.slug.slice(0, 8).toUpperCase()}-${size}-${colour.slice(0, 3).toUpperCase()}`,
            stockQty: nonNegInt(formData.get("initialStock"), 0),
          });
        }
      }
    }
  }

  // Safe Replacement Sequence step 5: clean up replaced ImageKit assets ONLY after DB save succeeded
  if (id) {
    const nextPhotoSet = new Set(photosManaged || photos.length > 0 ? photos : prevImages);
    const removedUrls = prevImages.filter((u) => !nextPhotoSet.has(u));
    if (prevVideoUrl && prevVideoUrl !== normalizedVideoUrl) {
      removedUrls.push(prevVideoUrl);
    }
    if (removedUrls.length > 0) {
      await cleanupUnusedImageKitAssets(removedUrls);
    }
  }

  await log(user.id, user.email, "product.save", `${values.name} (${productId})`);
  revalidateTag("catalogue", "max");
  revalidatePath("/admin/products");
  revalidatePath(`/admin/products/${productId}`);
  revalidatePath("/shop");
  revalidatePath(`/product/${values.slug}`);
  revalidatePath("/offers-rewards");
  return { ok: true, message: `“${values.name}” saved and live on the site.` };
}

export async function deleteProductAction(formData: FormData) {
  const user = await requireRole("catalogue");
  const id = posInt(formData.get("id"));
  if (!id) return;

  const [existingProduct, existingImgs] = await Promise.all([
    db.select({ videoUrl: products.videoUrl }).from(products).where(eq(products.id, id)).limit(1),
    db.select({ url: productImages.url }).from(productImages).where(eq(productImages.productId, id)),
  ]);
  const oldUrls = [
    ...existingImgs.map((r) => r.url),
    existingProduct[0]?.videoUrl ?? "",
  ].filter(Boolean);

  await db.delete(products).where(eq(products.id, id));
  await cleanupUnusedImageKitAssets(oldUrls);
  await log(user.id, user.email, "product.delete", `Product ${id}`);
  revalidateTag("catalogue", "max");
  revalidatePath("/admin/products");
  revalidatePath("/shop");
}

/* -------------------------- Collections ----------------------------- */

export async function saveCollectionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireRole("catalogue");
  const id = posInt(formData.get("id"));
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, message: "Please name the collection." };
  const coverImage = String(formData.get("coverImage") ?? "").trim();
  if (!isSafeMediaOrLinkUrl(coverImage)) {
    return { ok: false, message: "Cover image must be a relative path or an http(s) URL." };
  }
  const rawVideoUrl = String(formData.get("videoUrl") ?? "").trim();
  let videoUrl = "";
  if (rawVideoUrl) {
    const parsedVideo = parseVideoLink(rawVideoUrl);
    if (!parsedVideo) {
      return { ok: false, message: "Collection video must be an uploaded video or a valid YouTube, Facebook, Instagram, TikTok, or Vimeo link." };
    }
    videoUrl = parsedVideo.originalUrl;
  }

  let prevCover = "";
  let prevVideo = "";
  if (id) {
    const existing = (
      await db
        .select({ coverImage: collections.coverImage, videoUrl: collections.videoUrl })
        .from(collections)
        .where(eq(collections.id, id))
        .limit(1)
    )[0];
    prevCover = existing?.coverImage ?? "";
    prevVideo = existing?.videoUrl ?? "";
  }

  const values = {
    name,
    slug: String(formData.get("slug") || slugify(name)),
    description: String(formData.get("description") ?? ""),
    coverImage,
    videoUrl,
    season: String(formData.get("season") ?? ""),
    isFeatured: formData.get("isFeatured") === "on",
    isPublished: formData.get("isPublished") === "on",
  };
  if (id) await db.update(collections).set(values).where(eq(collections.id, id));
  else await db.insert(collections).values(values);

  if (id) {
    const oldUrls: string[] = [];
    if (prevCover && prevCover !== coverImage) oldUrls.push(prevCover);
    if (prevVideo && prevVideo !== videoUrl) oldUrls.push(prevVideo);
    if (oldUrls.length > 0) await cleanupUnusedImageKitAssets(oldUrls);
  }

  await log(user.id, user.email, "collection.save", name);
  revalidateTag("catalogue", "max");
  revalidatePath("/admin/collections");
  revalidatePath("/collections");
  revalidatePath(`/collections/${values.slug}`);
  revalidatePath("/");
  return { ok: true, message: `“${name}” saved.` };
}

/* --------------------------- Journal -------------------------------- */

export async function saveJournalAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireRole("catalogue");
  const id = posInt(formData.get("id"));
  const title = String(formData.get("title") ?? "").trim();
  if (!title) return { ok: false, message: "Please give the entry a title." };
  const rawStatus = String(formData.get("status") ?? "draft").trim();
  const status = VALID_JOURNAL_STATUSES.has(rawStatus) ? rawStatus : "draft";
  const coverImage = String(formData.get("coverImage") ?? "").trim();
  if (!isSafeMediaOrLinkUrl(coverImage)) {
    return { ok: false, message: "Cover image must be a relative path or an http(s) URL." };
  }
  const rawVideoUrl = String(formData.get("videoUrl") ?? "").trim();
  let videoUrl = "";
  if (rawVideoUrl) {
    const parsedVideo = parseVideoLink(rawVideoUrl);
    if (!parsedVideo) {
      return { ok: false, message: "Article video must be an uploaded video or a valid YouTube, Facebook, Instagram, TikTok, or Vimeo link." };
    }
    videoUrl = parsedVideo.originalUrl;
  }

  let prevCover = "";
  let prevVideo = "";
  if (id) {
    const existing = (
      await db
        .select({ coverImage: journalPosts.coverImage, videoUrl: journalPosts.videoUrl })
        .from(journalPosts)
        .where(eq(journalPosts.id, id))
        .limit(1)
    )[0];
    prevCover = existing?.coverImage ?? "";
    prevVideo = existing?.videoUrl ?? "";
  }

  const values = {
    title,
    slug: String(formData.get("slug") || slugify(title)),
    excerpt: String(formData.get("excerpt") ?? ""),
    body: String(formData.get("body") ?? ""),
    coverImage,
    videoUrl,
    authorName: String(formData.get("authorName") || "OSSZ Studio"),
    status,
    publishedAt: status === "published" ? new Date() : null,
  };
  if (id) await db.update(journalPosts).set(values).where(eq(journalPosts.id, id));
  else await db.insert(journalPosts).values(values);

  if (id) {
    const oldUrls: string[] = [];
    if (prevCover && prevCover !== coverImage) oldUrls.push(prevCover);
    if (prevVideo && prevVideo !== videoUrl) oldUrls.push(prevVideo);
    if (oldUrls.length > 0) await cleanupUnusedImageKitAssets(oldUrls);
  }

  await log(user.id, user.email, "journal.save", title);
  revalidateTag("content", "max");
  revalidatePath("/admin/journal");
  revalidatePath("/journal");
  revalidatePath(`/journal/${values.slug}`);
  revalidatePath("/");
  return { ok: true, message: status === "published" ? `“${title}” is live.` : `Draft “${title}” saved.` };
}

/* -------------------------- Home blocks ------------------------------ */

export async function saveHomeBlockAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireRole("catalogue");
  const id = posInt(formData.get("id"));
  const rawType = String(formData.get("type") ?? "banner").trim();
  const imageUrl = String(formData.get("imageUrl") ?? "").trim();
  const ctaHref = String(formData.get("ctaHref") ?? "/shop").trim() || "/shop";
  if (!isSafeMediaOrLinkUrl(imageUrl) || !isSafeMediaOrLinkUrl(ctaHref)) {
    return { ok: false, message: "Image and CTA links must be relative paths or http(s) URLs." };
  }
  const rawVideoUrl = String(formData.get("videoUrl") ?? "").trim();
  let videoUrl = "";
  if (rawVideoUrl) {
    const parsedVideo = parseVideoLink(rawVideoUrl);
    if (!parsedVideo) {
      return { ok: false, message: "Block video must be an uploaded video or a valid YouTube, Facebook, Instagram, TikTok, or Vimeo link." };
    }
    videoUrl = parsedVideo.originalUrl;
  }

  let prevImage = "";
  let prevVideo = "";
  if (id) {
    const existing = (
      await db
        .select({ imageUrl: homeBlocks.imageUrl, videoUrl: homeBlocks.videoUrl })
        .from(homeBlocks)
        .where(eq(homeBlocks.id, id))
        .limit(1)
    )[0];
    prevImage = existing?.imageUrl ?? "";
    prevVideo = existing?.videoUrl ?? "";
  }

  const values = {
    type: VALID_BLOCK_TYPES.has(rawType) ? rawType : "banner",
    eyebrow: String(formData.get("eyebrow") ?? ""),
    heading: String(formData.get("heading") ?? ""),
    body: String(formData.get("body") ?? ""),
    imageUrl,
    videoUrl,
    ctaLabel: String(formData.get("ctaLabel") ?? ""),
    ctaHref,
    startsAt: parseOptionalDate(formData.get("startsAt")),
    expiresAt: parseOptionalDate(formData.get("expiresAt")),
    sortOrder: nonNegInt(formData.get("sortOrder"), 0),
    isPublished: formData.get("isPublished") === "on",
  };
  if (id) await db.update(homeBlocks).set(values).where(eq(homeBlocks.id, id));
  else await db.insert(homeBlocks).values(values);

  if (id) {
    const oldUrls: string[] = [];
    if (prevImage && prevImage !== imageUrl) oldUrls.push(prevImage);
    if (prevVideo && prevVideo !== videoUrl) oldUrls.push(prevVideo);
    if (oldUrls.length > 0) await cleanupUnusedImageKitAssets(oldUrls);
  }

  await log(user.id, user.email, "home.block.save", `${values.type}: ${values.heading}`);
  revalidatePath("/admin/homepage");
  revalidatePath("/offers-rewards");
  revalidatePath("/");
  return { ok: true, message: "Block saved — live storefront updated." };
}

export async function deleteHomeBlockAction(formData: FormData) {
  await requireRole("catalogue");
  const id = posInt(formData.get("id"));
  if (!id) return;
  const existing = (
    await db
      .select({
        imageUrl: homeBlocks.imageUrl,
        videoUrl: homeBlocks.videoUrl,
        slides: homeBlocks.slides,
      })
      .from(homeBlocks)
      .where(eq(homeBlocks.id, id))
      .limit(1)
  )[0];
  await db.delete(homeBlocks).where(eq(homeBlocks.id, id));
  if (existing) {
    const oldSlides = Array.isArray(existing.slides) ? existing.slides : [];
    await cleanupUnusedImageKitAssets([existing.imageUrl, existing.videoUrl, ...oldSlides]);
  }
  revalidatePath("/admin/homepage");
  revalidatePath("/offers-rewards");
  revalidatePath("/");
}

/**
 * Updates the ordered list of hero slideshow pictures stored on the `hero`
 * home_block without touching the transition engine or any other homepage blocks.
 * Safe Replacement Sequence: writes to PostgreSQL FIRST, and ONLY afterwards
 * deletes any removed ImageKit URLs that are no longer referenced anywhere.
 */
export async function saveHeroSlidesAction(
  urls: string[],
): Promise<{ ok: boolean; message: string; slides: string[] }> {
  const user = await requireRole("catalogue");

  const cleanUrls = Array.isArray(urls)
    ? urls
        .map((u) => String(u ?? "").trim())
        .filter((u) => Boolean(u) && isSafeMediaOrLinkUrl(u))
        .slice(0, 20)
    : [];

  const existingHero = (
    await db.select().from(homeBlocks).where(eq(homeBlocks.type, "hero")).limit(1)
  )[0];

  const prevSlides = Array.isArray(existingHero?.slides) ? existingHero.slides : [];
  const prevImageUrl = existingHero?.imageUrl ?? "";

  if (existingHero) {
    await db
      .update(homeBlocks)
      .set({
        slides: cleanUrls,
        imageUrl: cleanUrls[0] || existingHero.imageUrl,
      })
      .where(eq(homeBlocks.id, existingHero.id));
  } else {
    await db.insert(homeBlocks).values({
      type: "hero",
      eyebrow: "",
      heading: "OSSZ Collections",
      body: "",
      imageUrl: cleanUrls[0] || "",
      slides: cleanUrls,
      ctaLabel: "Discover our collections",
      ctaHref: "/collections",
      sortOrder: 0,
      isPublished: true,
    });
  }

  // Safe post-DB-save cleanup of any replaced or removed ImageKit hero photos
  const nextSet = new Set(cleanUrls);
  const candidateRemovals = [
    ...prevSlides.filter((u) => !nextSet.has(u)),
    ...(prevImageUrl && cleanUrls[0] && prevImageUrl !== cleanUrls[0] && !nextSet.has(prevImageUrl)
      ? [prevImageUrl]
      : []),
  ];
  if (candidateRemovals.length > 0) {
    await cleanupUnusedImageKitAssets(candidateRemovals);
  }

  await log(
    user.id,
    user.email,
    "home.hero.slides",
    cleanUrls.length > 0
      ? `Updated hero slideshow (${cleanUrls.length} slide${cleanUrls.length === 1 ? "" : "s"})`
      : "Reset hero slideshow to default photos",
  );
  revalidatePath("/admin/homepage");
  revalidatePath("/");

  return {
    ok: true,
    slides: cleanUrls,
    message:
      cleanUrls.length > 0
        ? `Hero slideshow saved (${cleanUrls.length} photo${cleanUrls.length === 1 ? "" : "s"}) — live on the homepage.`
        : "Hero slideshow reset to the original 4 photos.",
  };
}

/* ---------------------------- Lookbook ------------------------------- */

export async function saveLookAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireRole("catalogue");
  const id = posInt(formData.get("id"));
  const requestedType = String(formData.get("mediaType") ?? "image").trim().toLowerCase();
  const rawImageUrl = String(formData.get("imageUrl") ?? "").trim();
  const rawVideoUrl = String(formData.get("videoUrl") ?? "").trim();
  const rawPosterUrl = String(formData.get("posterUrl") ?? "").trim();

  // Synchronously detect video/social links (never blocks on external oEmbed requests)
  const videoCandidate = rawVideoUrl || (requestedType === "video" ? rawImageUrl : "");
  const parsedVideo = videoCandidate ? parseVideoLink(videoCandidate) : null;
  const isVideo = requestedType === "video" || (Boolean(parsedVideo) && !rawImageUrl);

  let finalImageUrl = "";
  let finalVideoUrl: string | null = null;
  let finalPosterUrl: string | null = null;

  if (isVideo) {
    if (!parsedVideo) {
      return {
        ok: false,
        message:
          "Please upload an MP4/WebM/MOV video or paste a valid YouTube, Facebook, Instagram, TikTok, or Vimeo link.",
      };
    }
    if (rawPosterUrl && !isSafeMediaOrLinkUrl(rawPosterUrl)) {
      return { ok: false, message: "Poster image must be a valid image URL." };
    }
    finalVideoUrl = parsedVideo.originalUrl;
    finalPosterUrl = rawPosterUrl || parsedVideo.thumbnailUrl || null;
    finalImageUrl = finalPosterUrl || parsedVideo.originalUrl;
  } else {
    if (!rawImageUrl || !isSafeMediaOrLinkUrl(rawImageUrl)) {
      return { ok: false, message: "Please upload a lookbook image first." };
    }
    finalImageUrl = rawImageUrl;
  }

  let prevUrls: string[] = [];
  if (id) {
    const existing = (
      await db
        .select({
          imageUrl: lookbookItems.imageUrl,
          videoUrl: lookbookItems.videoUrl,
          posterUrl: lookbookItems.posterUrl,
        })
        .from(lookbookItems)
        .where(eq(lookbookItems.id, id))
        .limit(1)
    )[0];
    if (existing) {
      prevUrls = [existing.imageUrl, existing.videoUrl ?? "", existing.posterUrl ?? ""].filter(Boolean);
    }
  }

  const values = {
    title: String(formData.get("title") ?? "").trim(),
    caption: String(formData.get("caption") ?? "").trim(),
    imageUrl: finalImageUrl,
    mediaType: isVideo ? "video" : "image",
    videoUrl: finalVideoUrl,
    posterUrl: finalPosterUrl,
    durationSeconds: isVideo ? nonNegInt(formData.get("durationSeconds"), 0) || null : null,
    productSlug: String(formData.get("productSlug") ?? "").trim(),
    sortOrder: nonNegInt(formData.get("sortOrder"), 0),
  };

  if (id) {
    await db.update(lookbookItems).set(values).where(eq(lookbookItems.id, id));
  } else {
    await db.insert(lookbookItems).values(values);
  }

  if (id && prevUrls.length > 0) {
    const keep = new Set([finalImageUrl, finalVideoUrl ?? "", finalPosterUrl ?? ""].filter(Boolean));
    const removed = prevUrls.filter((u) => !keep.has(u));
    if (removed.length > 0) await cleanupUnusedImageKitAssets(removed);
  }

  await log(user.id, user.email, id ? "lookbook.update" : "lookbook.create", values.title || values.mediaType);
  revalidatePath("/admin/lookbook");
  revalidatePath("/lookbook");
  revalidatePath("/");
  return {
    ok: true,
    message: id
      ? "Lookbook item updated."
      : isVideo
        ? parsedVideo?.isDirectVideo
          ? "Video uploaded and added to the lookbook."
          : `${parsedVideo?.platformLabel ?? "Social"} video saved to the lookbook.`
        : "Look added to the lookbook.",
  };
}

export async function deleteLookAction(formData: FormData) {
  await requireRole("catalogue");
  const id = posInt(formData.get("id"));
  if (!id) return;
  const existing = (
    await db
      .select({
        imageUrl: lookbookItems.imageUrl,
        videoUrl: lookbookItems.videoUrl,
        posterUrl: lookbookItems.posterUrl,
      })
      .from(lookbookItems)
      .where(eq(lookbookItems.id, id))
      .limit(1)
  )[0];
  await db.delete(lookbookItems).where(eq(lookbookItems.id, id));
  if (existing) {
    await cleanupUnusedImageKitAssets([existing.imageUrl, existing.videoUrl, existing.posterUrl]);
  }
  revalidatePath("/admin/lookbook");
  revalidatePath("/lookbook");
  revalidatePath("/");
}

/* ----------------------------- Media --------------------------------- */

export async function addMediaAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireRole("catalogue");
  const url = String(formData.get("url") ?? "").trim();
  if (!isSafeHttpUrl(url)) return { ok: false, message: "Please paste a valid image link (https://…)." };
  await db.insert(media).values({
    url,
    altText: String(formData.get("altText") ?? ""),
    tags: String(formData.get("tags") ?? ""),
    uploadedBy: user.id,
  });
  revalidatePath("/admin/media");
  return { ok: true, message: "Photo added to the media library." };
}

export async function deleteMediaAction(formData: FormData) {
  await requireRole("catalogue");
  await db.delete(media).where(eq(media.id, Number(formData.get("id"))));
  revalidatePath("/admin/media");
}

/* ---------------------------- Coupons -------------------------------- */

export async function saveCouponAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireRole("admin");
  const editId = posInt(formData.get("id"));

  const rawType = String(formData.get("type") ?? "percentage").trim();
  const type = VALID_COUPON_TYPES.has(rawType) ? rawType : "percentage";
  const isAutomatic = type === "automatic" || formData.get("isAutomatic") === "true";

  const rawName = String(formData.get("name") ?? formData.get("title") ?? "").trim().slice(0, 120);
  const rawCodeInput = String(formData.get("code") ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "-")
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 64);

  let code = rawCodeInput;
  if (!code) {
    if (isAutomatic) {
      const slugBase = slugify(rawName || "PROMO")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "")
        .slice(0, 14);
      const rand = Math.random().toString(36).toUpperCase().slice(2, 6);
      code = `AUTO-${slugBase || "PROMO"}-${rand}`;
    } else {
      return { ok: false, message: "A unique coupon code is required." };
    }
  }
  const name = rawName || code;
  const title = rawName || "";
  const description = String(formData.get("description") ?? "").trim().slice(0, 500);

  const rawMode = String(formData.get("discountMode") ?? "").trim();
  let discountMode: string;
  if (type === "free_delivery") {
    discountMode = "free_shipping";
  } else if (type === "percentage") {
    discountMode = "percentage";
  } else if (type === "fixed") {
    discountMode = "fixed";
  } else if (type === "first_order") {
    discountMode = rawMode === "fixed" ? "fixed" : "percentage";
  } else {
    discountMode =
      VALID_DISCOUNT_MODES.has(rawMode) && rawMode !== "free_shipping" ? rawMode : "percentage";
  }

  const rawValueStr = String(formData.get("discountValue") ?? formData.get("value") ?? "0").trim();
  const parsedVal = Number(rawValueStr);
  let numericValue =
    Number.isFinite(parsedVal) && parsedVal >= 0 ? Math.round(parsedVal * 100) / 100 : 0;
  if (discountMode === "percentage" && numericValue > 100) {
    return { ok: false, message: "Percentage discount cannot exceed 100%." };
  }
  if (discountMode === "free_shipping") {
    numericValue = 0;
  }

  const rawStatus = String(formData.get("status") ?? "active").trim().toLowerCase();
  const status = VALID_COUPON_STATUSES.has(rawStatus) ? rawStatus : "active";
  const isActive = status === "active";

  const tiers = discountMode === "tiered" ? parseTiersField(formData.get("tiers")) : [];

  if (status !== "draft") {
    if ((discountMode === "percentage" || discountMode === "fixed") && numericValue <= 0) {
      return { ok: false, message: "Please enter a discount value greater than 0." };
    }
    if (discountMode === "tiered") {
      if (tiers.length === 0) {
        return {
          ok: false,
          message: "Add at least one buy-more-save-more tier (or save as Draft).",
        };
      }
      if (tiers.some((t) => t.minQty <= 0 && t.minSubtotal <= 0)) {
        return {
          ok: false,
          message: "Each tier must require a minimum quantity or minimum subtotal.",
        };
      }
    }
  }

  const currency = "XAF";
  const startsAt = parseOptionalDate(formData.get("startsAt"));
  const expiresAt = parseOptionalDate(formData.get("expiresAt"));
  if (startsAt && expiresAt && expiresAt.getTime() <= startsAt.getTime()) {
    return { ok: false, message: "Expiry date & time must be after the start date & time." };
  }

  const minSubtotal = nonNegInt(formData.get("minSubtotal"), 0);
  const minQuantity = nonNegInt(formData.get("minQuantity"), 0);
  const rawMax = String(formData.get("maxDiscount") ?? "").trim();
  const maxDiscount = rawMax !== "" && Number(rawMax) > 0 ? Math.round(Number(rawMax)) : null;

  const usageLimit = nonNegInt(formData.get("usageLimit"), 0);
  const rawPerCustomer = nonNegInt(formData.get("perCustomerLimit"), 0);

  const isStackable =
    formData.get("isStackable") === "true" || formData.get("isStackable") === "on";
  const priority = nonNegInt(formData.get("priority"), 0);

  const rawAppliesTo = String(formData.get("appliesTo") ?? "all").trim();
  const appliesTo = VALID_APPLIES_TO.has(rawAppliesTo) ? rawAppliesTo : "all";

  const eligibleProductIds = parseIdArrayField(formData.get("eligibleProductIds"));
  const eligibleCategoryIds = parseIdArrayField(formData.get("eligibleCategoryIds"));
  const eligibleCollectionIds = parseIdArrayField(formData.get("eligibleCollectionIds"));
  const eligibleVariantIds = parseIdArrayField(formData.get("eligibleVariantIds"));

  const excludedProductIds = parseIdArrayField(formData.get("excludedProductIds"));
  const excludedCategoryIds = parseIdArrayField(formData.get("excludedCategoryIds"));
  const excludedCollectionIds = parseIdArrayField(formData.get("excludedCollectionIds"));
  const eligibleDeliveryMethods =
    type === "free_delivery"
      ? parseDeliveryMethodsField(formData.get("eligibleDeliveryMethods"))
      : [];

  const rawCustElig = String(formData.get("customerEligibility") ?? "all").trim();
  const customerEligibility =
    type === "first_order"
      ? "first_order"
      : VALID_CUSTOMER_ELIG.has(rawCustElig)
        ? rawCustElig
        : "all";
  const eligibleCustomerIds =
    customerEligibility === "specific"
      ? parseIdArrayField(formData.get("eligibleCustomerIds"))
      : [];
  const customerEmail =
    customerEligibility === "specific"
      ? String(formData.get("customerEmail") ?? "").trim().toLowerCase().slice(0, 160)
      : "";
  const firstOrderOnly = type === "first_order" || customerEligibility === "first_order";
  const perCustomerLimit = firstOrderOnly ? 1 : rawPerCustomer;
  const isPublic =
    customerEligibility === "specific" || Boolean(customerEmail) || isAutomatic
      ? false
      : formData.get("isPublic") !== "false";

  const campaignName = String(formData.get("campaignName") ?? "").trim().slice(0, 120);
  const rawBannerUrl = String(formData.get("bannerImageUrl") ?? "").trim();
  if (rawBannerUrl && !isSafeMediaOrLinkUrl(rawBannerUrl)) {
    return { ok: false, message: "Promotional banner image must be an uploaded or valid image URL." };
  }
  const bannerImageUrl = rawBannerUrl;
  const bannerPlacements = bannerImageUrl
    ? parseBannerPlacementsField(formData.get("bannerPlacements"))
    : [];

  if (status !== "draft") {
    if (appliesTo === "products" && eligibleProductIds.length === 0) {
      return {
        ok: false,
        message: "Select at least one eligible product (or switch to All products).",
      };
    }
    if (appliesTo === "categories" && eligibleCategoryIds.length === 0) {
      return { ok: false, message: "Select at least one eligible category." };
    }
    if (appliesTo === "collections" && eligibleCollectionIds.length === 0) {
      return { ok: false, message: "Select at least one eligible collection." };
    }
    if (appliesTo === "variants" && eligibleVariantIds.length === 0) {
      return { ok: false, message: "Select at least one eligible product variant." };
    }
    if (customerEligibility === "specific" && eligibleCustomerIds.length === 0 && !customerEmail) {
      return { ok: false, message: "Select at least one customer account or enter an email." };
    }
  }

  const clash = await db
    .select({ id: coupons.id })
    .from(coupons)
    .where(editId ? and(eq(coupons.code, code), ne(coupons.id, editId)) : eq(coupons.code, code))
    .limit(1);

  if (clash[0]) {
    return {
      ok: false,
      message: `A promotion with code "${code}" already exists. Choose a unique code.`,
    };
  }

  const payload = {
    name,
    code,
    title,
    description,
    type,
    discountMode,
    value: Math.round(numericValue),
    discountValue: numericValue.toFixed(2),
    currency,
    isAutomatic,
    status,
    isActive,
    startsAt,
    expiresAt,
    minSubtotal,
    minQuantity,
    maxDiscount: discountMode === "percentage" || discountMode === "tiered" ? maxDiscount : null,
    usageLimit,
    perCustomerLimit,
    isStackable,
    priority,
    appliesTo,
    eligibleProductIds: appliesTo === "products" ? eligibleProductIds : [],
    eligibleCategoryIds: appliesTo === "categories" ? eligibleCategoryIds : [],
    eligibleCollectionIds: appliesTo === "collections" ? eligibleCollectionIds : [],
    eligibleVariantIds: appliesTo === "variants" ? eligibleVariantIds : [],
    excludedProductIds,
    excludedCategoryIds,
    excludedCollectionIds,
    eligibleDeliveryMethods,
    customerEligibility,
    eligibleCustomerIds,
    customerEmail,
    firstOrderOnly,
    isPublic,
    campaignName,
    bannerImageUrl,
    bannerPlacements,
    categorySlug: "",
    tiers,
    updatedAt: new Date(),
  };

  if (editId) {
    const existing = await db
      .select({ id: coupons.id, bannerImageUrl: coupons.bannerImageUrl })
      .from(coupons)
      .where(eq(coupons.id, editId))
      .limit(1);
    if (!existing[0]) {
      return { ok: false, message: "Promotion not found." };
    }
    const prevBanner = existing[0].bannerImageUrl ?? "";
    await db.update(coupons).set(payload).where(eq(coupons.id, editId));
    // Safe post-DB-save ImageKit cleanup: delete replaced banner ONLY after commit & reference check
    if (prevBanner && prevBanner !== bannerImageUrl) {
      await cleanupUnusedImageKitAssets([prevBanner]);
    }
    await log(user.id, user.email, "coupon.update", `${name} (${code}) [${status}]`);
  } else {
    await db.insert(coupons).values(payload);
    await log(user.id, user.email, "coupon.create", `${name} (${code}) [${status}]`);
  }

  // Sync inline Promotional Media list when managed inside the coupon Create/Edit drawer
  if (formData.has("promotionalMediaManaged")) {
    let savedCouponId = editId;
    if (!savedCouponId) {
      const inserted = (
        await db.select({ id: coupons.id }).from(coupons).where(eq(coupons.code, code)).limit(1)
      )[0];
      savedCouponId = inserted?.id ?? 0;
    }
    if (savedCouponId > 0) {
      await syncCouponPromotionalMediaList(
        savedCouponId,
        campaignName,
        String(formData.get("promotionalMedia") ?? "[]"),
      );
    }
  }

  revalidateAllPromoPaths();
  return {
    ok: true,
    message:
      status === "draft"
        ? `Draft "${name}" (${code}) saved.`
        : editId
          ? `Promotion "${name}" (${code}) updated.`
          : `Promotion "${name}" (${code}) created.`,
  };
}

export async function toggleCouponAction(formData: FormData): Promise<ActionState> {
  const user = await requireRole("admin");
  const id = posInt(formData.get("id"));
  if (!id) return { ok: false, message: "Invalid promotion id." };
  const row = (await db.select().from(coupons).where(eq(coupons.id, id)).limit(1))[0];
  if (!row) return { ok: false, message: "Promotion not found." };

  const nextActive = !row.isActive;
  const nextStatus = nextActive ? "active" : "disabled";
  await db
    .update(coupons)
    .set({ isActive: nextActive, status: nextStatus, updatedAt: new Date() })
    .where(eq(coupons.id, id));
  await log(user.id, user.email, "coupon.toggle", `${row.code} → ${nextStatus}`);
  revalidatePath("/admin/coupons");
  revalidatePath("/offers-rewards");
  revalidatePath("/account/rewards");
  revalidatePath("/cart");
  revalidatePath("/checkout");
  return {
    ok: true,
    message: nextActive ? `${row.code} activated.` : `${row.code} disabled.`,
  };
}

export async function duplicateCouponAction(id: number): Promise<ActionState> {
  const user = await requireRole("admin");
  const cleanId = Math.trunc(Number(id));
  if (!Number.isInteger(cleanId) || cleanId <= 0) {
    return { ok: false, message: "Invalid promotion id." };
  }
  const source = (await db.select().from(coupons).where(eq(coupons.id, cleanId)).limit(1))[0];
  if (!source) return { ok: false, message: "Promotion not found." };

  let candidateCode = "";
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const suffix = attempt === 1 ? "COPY" : `COPY${attempt}`;
    const base = source.code.slice(0, Math.max(1, 63 - suffix.length));
    const trial = `${base}-${suffix}`;
    const clash = await db
      .select({ id: coupons.id })
      .from(coupons)
      .where(eq(coupons.code, trial))
      .limit(1);
    if (!clash[0]) {
      candidateCode = trial;
      break;
    }
  }
  if (!candidateCode) {
    candidateCode = `${source.code.slice(0, 48)}-${Date.now().toString(36).toUpperCase()}`;
  }

  const copyName = `${source.name?.trim() || source.title?.trim() || source.code} (Copy)`.slice(
    0,
    120,
  );

  await db.insert(coupons).values({
    name: copyName,
    code: candidateCode,
    title: copyName,
    description: source.description,
    type: source.type,
    discountMode: source.discountMode,
    value: source.value,
    discountValue: source.discountValue,
    currency: source.currency,
    isAutomatic: source.isAutomatic,
    status: "draft",
    isActive: false,
    startsAt: source.startsAt,
    expiresAt: source.expiresAt,
    minSubtotal: source.minSubtotal,
    minQuantity: source.minQuantity,
    maxDiscount: source.maxDiscount,
    usageLimit: source.usageLimit,
    perCustomerLimit: source.perCustomerLimit,
    timesUsed: 0,
    isStackable: source.isStackable,
    priority: source.priority,
    appliesTo: source.appliesTo,
    eligibleProductIds: source.eligibleProductIds,
    eligibleCategoryIds: source.eligibleCategoryIds,
    eligibleCollectionIds: source.eligibleCollectionIds,
    eligibleVariantIds: source.eligibleVariantIds,
    excludedProductIds: source.excludedProductIds,
    excludedCategoryIds: source.excludedCategoryIds,
    excludedCollectionIds: source.excludedCollectionIds,
    eligibleDeliveryMethods: source.eligibleDeliveryMethods,
    customerEligibility: source.customerEligibility,
    eligibleCustomerIds: source.eligibleCustomerIds,
    customerEmail: source.customerEmail,
    firstOrderOnly: source.firstOrderOnly,
    isPublic: source.isPublic,
    campaignName: source.campaignName,
    bannerImageUrl: source.bannerImageUrl,
    bannerPlacements: source.bannerPlacements,
    categorySlug: source.categorySlug,
    tiers: source.tiers,
  });

  await log(user.id, user.email, "coupon.duplicate", `${source.code} → ${candidateCode} (draft)`);
  revalidatePath("/admin/coupons");
  return { ok: true, message: `Duplicated as draft "${copyName}" (${candidateCode}).` };
}

export async function deleteCouponAction(id: number): Promise<ActionState> {
  const user = await requireRole("admin");
  const cleanId = Math.trunc(Number(id));
  if (!Number.isInteger(cleanId) || cleanId <= 0) {
    return { ok: false, message: "Invalid promotion id." };
  }
  const existing = (
    await db
      .select({
        id: coupons.id,
        code: coupons.code,
        name: coupons.name,
        bannerImageUrl: coupons.bannerImageUrl,
      })
      .from(coupons)
      .where(eq(coupons.id, cleanId))
      .limit(1)
  )[0];
  if (!existing) return { ok: false, message: "Promotion not found." };

  const attachedMedia = await db
    .select({
      mediaUrl: couponPromotionalMedia.mediaUrl,
      posterUrl: couponPromotionalMedia.posterUrl,
    })
    .from(couponPromotionalMedia)
    .where(eq(couponPromotionalMedia.couponId, cleanId));

  await db.delete(coupons).where(eq(coupons.id, cleanId));

  const urlsToCheck = [
    existing.bannerImageUrl,
    ...attachedMedia.flatMap((m) => [m.mediaUrl, m.posterUrl]),
  ].filter(Boolean);
  await cleanupRemovedPromoUrls(urlsToCheck);

  await log(
    user.id,
    user.email,
    "coupon.delete",
    `${existing.name || existing.code} (${existing.code})`,
  );
  revalidateAllPromoPaths();
  return { ok: true, message: `Promotion ${existing.code} deleted.` };
}

/* --------------------- Promotional Media (Prompt 2) ------------------ */

function revalidateAllPromoPaths() {
  revalidatePath("/");
  revalidatePath("/shop");
  revalidatePath("/collections");
  revalidatePath("/offers-rewards");
  revalidatePath("/cart");
  revalidatePath("/checkout");
  revalidatePath("/account/rewards");
  revalidatePath("/admin/coupons");
}

async function cleanupRemovedPromoUrls(urls: Array<string | null | undefined>) {
  const clean = Array.from(
    new Set(urls.map((u) => (typeof u === "string" ? u.trim() : "")).filter(Boolean)),
  );
  if (clean.length === 0) return;

  // 1. Clean up unreferenced ImageKit assets (checks all 11 DB references incl. shared campaigns)
  await cleanupUnusedImageKitAssets(clean);

  // 2. Clean up unreferenced local uploaded videos (/uploads/videos/...)
  for (const url of clean) {
    if (!/^\/uploads\/videos\/[a-zA-Z0-9._-]+$/.test(url)) continue;
    const stillUsed = await isMediaUrlStillReferenced(url);
    if (stillUsed) continue;
    const baseRoot =
      process.env.VERCEL === "1" ? "/tmp" : path.join(process.cwd(), "public");
    const target = path.join(baseRoot, url.replace(/^\/+/, ""));
    await fs.unlink(target).catch(() => {});
  }
}

type IncomingPromoMediaDraft = {
  id?: number | null;
  campaignName?: string;
  mediaType?: string;
  mediaUrl?: string;
  posterUrl?: string;
  imagekitFileId?: string;
  contentHash?: string;
  mimeType?: string;
  fileSize?: number;
  width?: number | null;
  height?: number | null;
  altText?: string;
  heading?: string;
  description?: string;
  displayLocations?: string[];
  showDesktop?: boolean;
  showMobile?: boolean;
  sortOrder?: number;
  priority?: number;
  startsAt?: string | null;
  expiresAt?: string | null;
  isActive?: boolean;
  destinationUrl?: string;
  ctaLabel?: string;
  ctaAction?: string;
  mutedAutoplay?: boolean;
  showControls?: boolean;
};

async function syncCouponPromotionalMediaList(
  couponId: number,
  fallbackCampaignName: string,
  rawJson: string,
) {
  let items: IncomingPromoMediaDraft[] = [];
  try {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed)) items = parsed.slice(0, 12);
  } catch {
    return;
  }

  const prevRows = await db
    .select()
    .from(couponPromotionalMedia)
    .where(eq(couponPromotionalMedia.couponId, couponId));
  const prevById = new Map(prevRows.map((r) => [r.id, r]));
  const retainedIds = new Set<number>();
  const now = new Date();

  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    const mediaUrl = String(it?.mediaUrl ?? "").trim();
    if (!mediaUrl || !isSafeMediaOrLinkUrl(mediaUrl)) continue;
    const posterUrl = String(it?.posterUrl ?? "").trim();
    const safePoster = posterUrl && isSafeMediaOrLinkUrl(posterUrl) ? posterUrl : "";
    const dest = String(it?.destinationUrl ?? "").trim();
    const safeDest = dest && isSafeMediaOrLinkUrl(dest) ? dest.slice(0, 300) : "";
    const mediaType = it?.mediaType === "video" ? "video" : "image";

    const startsTs = it?.startsAt ? Date.parse(String(it.startsAt)) : Number.NaN;
    const endsTs = it?.expiresAt ? Date.parse(String(it.expiresAt)) : Number.NaN;
    const startsAt = !Number.isNaN(startsTs) ? new Date(startsTs) : null;
    const expiresAt =
      !Number.isNaN(endsTs) && (!startsAt || endsTs > startsAt.getTime())
        ? new Date(endsTs)
        : null;

    const record = {
      couponId,
      campaignName: String(it?.campaignName ?? fallbackCampaignName ?? "").trim().slice(0, 120),
      mediaType,
      mediaUrl,
      posterUrl: safePoster,
      imagekitFileId: String(it?.imagekitFileId ?? "").trim().slice(0, 160),
      contentHash: String(it?.contentHash ?? "").trim().slice(0, 80),
      mimeType: String(it?.mimeType ?? "").trim().slice(0, 80),
      fileSize: Math.max(0, Math.trunc(Number(it?.fileSize ?? 0) || 0)),
      width:
        it?.width && Number.isFinite(Number(it.width)) && Number(it.width) > 0
          ? Math.trunc(Number(it.width))
          : null,
      height:
        it?.height && Number.isFinite(Number(it.height)) && Number(it.height) > 0
          ? Math.trunc(Number(it.height))
          : null,
      altText: String(it?.altText ?? "").trim().slice(0, 220),
      heading: String(it?.heading ?? "").trim().slice(0, 140),
      description: String(it?.description ?? "").trim().slice(0, 400),
      displayLocations: normalizeDisplayLocations(it?.displayLocations),
      showDesktop: it?.showDesktop !== false,
      showMobile: it?.showMobile !== false,
      sortOrder: Number.isFinite(Number(it?.sortOrder)) ? Math.max(0, Math.trunc(Number(it?.sortOrder))) : i,
      priority: Math.max(0, Math.trunc(Number(it?.priority ?? 0) || 0)),
      startsAt,
      expiresAt,
      isActive: it?.isActive !== false,
      destinationUrl: safeDest,
      ctaLabel: String(it?.ctaLabel ?? "").trim().slice(0, 60),
      ctaAction: it?.ctaAction === "apply_coupon" ? "apply_coupon" : "link",
      mutedAutoplay: mediaType === "video" && Boolean(it?.mutedAutoplay),
      showControls: mediaType === "video" ? it?.showControls !== false : true,
      updatedAt: now,
    };

    const existingId = it?.id && Number.isInteger(Number(it.id)) && Number(it.id) > 0 ? Number(it.id) : 0;
    if (existingId && prevById.has(existingId)) {
      retainedIds.add(existingId);
      await db
        .update(couponPromotionalMedia)
        .set(record)
        .where(
          and(
            eq(couponPromotionalMedia.id, existingId),
            eq(couponPromotionalMedia.couponId, couponId),
          ),
        );
    } else {
      await db.insert(couponPromotionalMedia).values(record);
    }
  }

  // Delete removed rows for this coupon
  const removedUrls: string[] = [];
  for (const prev of prevRows) {
    if (!retainedIds.has(prev.id)) {
      await db.delete(couponPromotionalMedia).where(eq(couponPromotionalMedia.id, prev.id));
      removedUrls.push(prev.mediaUrl, prev.posterUrl);
    } else {
      const updatedItem = items.find((x) => Number(x.id) === prev.id);
      if (updatedItem && updatedItem.mediaUrl && updatedItem.mediaUrl.trim() !== prev.mediaUrl) {
        removedUrls.push(prev.mediaUrl);
      }
      if (
        updatedItem &&
        typeof updatedItem.posterUrl === "string" &&
        updatedItem.posterUrl.trim() !== prev.posterUrl
      ) {
        removedUrls.push(prev.posterUrl);
      }
    }
  }

  // Mirror first image into legacy coupons.banner_image_url for backwards compatibility
  const firstImg = items.find(
    (x) => (x.mediaType ?? "image") === "image" && x.mediaUrl && isSafeMediaOrLinkUrl(x.mediaUrl),
  );
  await db
    .update(coupons)
    .set({
      bannerImageUrl: firstImg?.mediaUrl?.trim() ?? "",
      bannerPlacements: firstImg ? normalizeDisplayLocations(firstImg.displayLocations) : [],
    })
    .where(eq(coupons.id, couponId));

  // Post-DB-commit safe cleanup (never deletes shared ImageKit assets)
  if (removedUrls.length > 0) {
    await cleanupRemovedPromoUrls(removedUrls);
  }
}

/** Create or edit/replace a single promotional media asset directly from the Media Overview tab. */
export async function savePromoMediaAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireRole("admin");
  const editId = posInt(formData.get("id"));
  const couponId = posInt(formData.get("couponId"));
  if (!couponId) return { ok: false, message: "Select an associated coupon or campaign." };

  const parentCoupon = (
    await db
      .select({ id: coupons.id, code: coupons.code, campaignName: coupons.campaignName })
      .from(coupons)
      .where(eq(coupons.id, couponId))
      .limit(1)
  )[0];
  if (!parentCoupon) return { ok: false, message: "Associated coupon was not found." };

  const mediaType = formData.get("mediaType") === "video" ? "video" : "image";
  const mediaUrl = String(formData.get("mediaUrl") ?? "").trim();
  if (!mediaUrl || !isSafeMediaOrLinkUrl(mediaUrl)) {
    return { ok: false, message: "Please upload a valid promotional image or video before saving." };
  }
  const rawPoster = String(formData.get("posterUrl") ?? "").trim();
  const posterUrl = rawPoster && isSafeMediaOrLinkUrl(rawPoster) ? rawPoster : "";
  const rawDest = String(formData.get("destinationUrl") ?? "").trim();
  if (rawDest && !isSafeMediaOrLinkUrl(rawDest)) {
    return { ok: false, message: "Destination URL must be a site path (e.g. /shop) or https:// link." };
  }

  const startsAt = parseOptionalDate(formData.get("startsAt"));
  const expiresAt = parseOptionalDate(formData.get("expiresAt"));
  if (startsAt && expiresAt && expiresAt.getTime() <= startsAt.getTime()) {
    return { ok: false, message: "Media expiry date & time must be after the start date & time." };
  }

  let parsedLocations: unknown = ["do_not_display"];
  try {
    parsedLocations = JSON.parse(String(formData.get("displayLocations") ?? '["do_not_display"]'));
  } catch {
    parsedLocations = ["do_not_display"];
  }
  const displayLocations = normalizeDisplayLocations(parsedLocations);

  const showDesktop = formData.get("showDesktop") !== "false";
  const showMobile = formData.get("showMobile") !== "false";
  if (!showDesktop && !showMobile) {
    return { ok: false, message: "Enable visibility on at least Desktop or Mobile." };
  }

  const record = {
    couponId,
    campaignName: String(formData.get("campaignName") ?? parentCoupon.campaignName ?? "")
      .trim()
      .slice(0, 120),
    mediaType,
    mediaUrl,
    posterUrl,
    imagekitFileId: String(formData.get("imagekitFileId") ?? "").trim().slice(0, 160),
    contentHash: String(formData.get("contentHash") ?? "").trim().slice(0, 80),
    mimeType: String(formData.get("mimeType") ?? "").trim().slice(0, 80),
    fileSize: nonNegInt(formData.get("fileSize"), 0),
    width: posInt(formData.get("width")) || null,
    height: posInt(formData.get("height")) || null,
    altText: String(formData.get("altText") ?? "").trim().slice(0, 220),
    heading: String(formData.get("heading") ?? "").trim().slice(0, 140),
    description: String(formData.get("description") ?? "").trim().slice(0, 400),
    displayLocations,
    showDesktop,
    showMobile,
    sortOrder: nonNegInt(formData.get("sortOrder"), 0),
    priority: nonNegInt(formData.get("priority"), 0),
    startsAt,
    expiresAt,
    isActive: formData.get("isActive") !== "false",
    destinationUrl: rawDest.slice(0, 300),
    ctaLabel: String(formData.get("ctaLabel") ?? "").trim().slice(0, 60),
    ctaAction: formData.get("ctaAction") === "apply_coupon" ? "apply_coupon" : "link",
    mutedAutoplay: mediaType === "video" && formData.get("mutedAutoplay") === "true",
    showControls: mediaType === "video" ? formData.get("showControls") !== "false" : true,
    updatedAt: new Date(),
  };

  if (editId) {
    const prev = (
      await db
        .select({
          id: couponPromotionalMedia.id,
          mediaUrl: couponPromotionalMedia.mediaUrl,
          posterUrl: couponPromotionalMedia.posterUrl,
        })
        .from(couponPromotionalMedia)
        .where(eq(couponPromotionalMedia.id, editId))
        .limit(1)
    )[0];
    if (!prev) return { ok: false, message: "Promotional media record not found." };

    await db.update(couponPromotionalMedia).set(record).where(eq(couponPromotionalMedia.id, editId));

    const replaced: string[] = [];
    if (prev.mediaUrl && prev.mediaUrl !== mediaUrl) replaced.push(prev.mediaUrl);
    if (prev.posterUrl && prev.posterUrl !== posterUrl) replaced.push(prev.posterUrl);
    if (replaced.length > 0) await cleanupRemovedPromoUrls(replaced);

    await log(user.id, user.email, "coupon.media.update", `${parentCoupon.code} media #${editId}`);
  } else {
    await db.insert(couponPromotionalMedia).values(record);
    await log(user.id, user.email, "coupon.media.create", `${parentCoupon.code} (${mediaType})`);
  }

  revalidateAllPromoPaths();
  return {
    ok: true,
    message: editId
      ? `Promotional media updated for ${parentCoupon.code}.`
      : `Promotional media added for ${parentCoupon.code}.`,
  };
}

export async function togglePromoMediaAction(id: number): Promise<ActionState> {
  const user = await requireRole("admin");
  const cleanId = Math.trunc(Number(id));
  if (!Number.isInteger(cleanId) || cleanId <= 0) {
    return { ok: false, message: "Invalid media record." };
  }
  const existing = (
    await db
      .select({ id: couponPromotionalMedia.id, isActive: couponPromotionalMedia.isActive })
      .from(couponPromotionalMedia)
      .where(eq(couponPromotionalMedia.id, cleanId))
      .limit(1)
  )[0];
  if (!existing) return { ok: false, message: "Promotional media record not found." };

  const nextActive = !existing.isActive;
  await db
    .update(couponPromotionalMedia)
    .set({ isActive: nextActive, updatedAt: new Date() })
    .where(eq(couponPromotionalMedia.id, cleanId));
  await log(user.id, user.email, "coupon.media.toggle", `Media #${cleanId} → ${nextActive ? "active" : "inactive"}`);
  revalidateAllPromoPaths();
  return { ok: true, message: nextActive ? "Promotional media activated." : "Promotional media hidden." };
}

export async function deletePromoMediaAction(id: number): Promise<ActionState> {
  const user = await requireRole("admin");
  const cleanId = Math.trunc(Number(id));
  if (!Number.isInteger(cleanId) || cleanId <= 0) {
    return { ok: false, message: "Invalid media record." };
  }
  const existing = (
    await db
      .select({
        id: couponPromotionalMedia.id,
        couponId: couponPromotionalMedia.couponId,
        mediaUrl: couponPromotionalMedia.mediaUrl,
        posterUrl: couponPromotionalMedia.posterUrl,
      })
      .from(couponPromotionalMedia)
      .where(eq(couponPromotionalMedia.id, cleanId))
      .limit(1)
  )[0];
  if (!existing) return { ok: false, message: "Promotional media record not found." };

  await db.delete(couponPromotionalMedia).where(eq(couponPromotionalMedia.id, cleanId));
  // Safely clears storage ONLY if zero other active campaigns/records still reference the URL
  await cleanupRemovedPromoUrls([existing.mediaUrl, existing.posterUrl]);
  await log(user.id, user.email, "coupon.media.delete", `Media #${cleanId}`);
  revalidateAllPromoPaths();
  return { ok: true, message: "Promotional media removed." };
}

/* ------------------------ Loyalty Program ---------------------------- */

export async function saveLoyaltySettingsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireRole("admin");
  const enabled = formData.get("loyalty_enabled") === "on";
  const programName = String(formData.get("loyalty_program_name") ?? "OSSZ Rewards")
    .trim()
    .slice(0, 80);
  const pointsPerUnit = nonNegInt(formData.get("loyalty_points_per_unit"), 0);
  const spendUnitXaf = nonNegInt(formData.get("loyalty_spend_unit_xaf"), 0);
  const pointValueXaf = nonNegInt(formData.get("loyalty_point_value_xaf"), 0);
  const minRedeemPoints = nonNegInt(formData.get("loyalty_min_redeem_points"), 0);
  const rawAwardOn = String(formData.get("loyalty_award_on") ?? "delivered").trim();
  const awardOn =
    rawAwardOn === "paid" || rawAwardOn === "placed" ? rawAwardOn : "delivered";
  const eligibilityNote = String(formData.get("loyalty_eligibility_note") ?? "")
    .trim()
    .slice(0, 400);
  const redemptionNote = String(formData.get("loyalty_redemption_note") ?? "")
    .trim()
    .slice(0, 400);

  if (enabled && pointsPerUnit > 0 && spendUnitXaf <= 0) {
    return {
      ok: false,
      message: "Enter a spend unit (in FCFA) greater than 0 when setting points earned.",
    };
  }

  // Parse active benefits strictly from explicit admin toggles
  const benefits = LOYALTY_BENEFIT_TEMPLATES.map((tpl) => ({
    key: tpl.key,
    active: formData.get(`benefit_active_${tpl.key}`) === "on",
    title:
      String(formData.get(`benefit_title_${tpl.key}`) ?? "").trim().slice(0, 80) ||
      tpl.defaultTitle,
    description: String(formData.get(`benefit_desc_${tpl.key}`) ?? "")
      .trim()
      .slice(0, 220),
  }));

  // Optional newline-separated tiers format: "Tier Name | minPoints | Short note"
  const rawTiers = String(formData.get("loyalty_tiers_text") ?? "").trim();
  const tiers = rawTiers
    ? rawTiers
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [namePart, ptsPart, ...rest] = line.split("|").map((p) => p.trim());
          return {
            name: (namePart ?? "").slice(0, 60),
            minPoints: Math.max(0, Math.trunc(Number(ptsPart ?? 0) || 0)),
            note: rest.join(" · ").slice(0, 180),
          };
        })
        .filter((t) => Boolean(t.name))
        .sort((a, b) => a.minPoints - b.minPoints)
        .slice(0, 8)
    : [];

  const entries: Array<[string, string]> = [
    ["loyalty_enabled", enabled ? "true" : "false"],
    ["loyalty_program_name", programName || "OSSZ Rewards"],
    ["loyalty_points_per_unit", String(pointsPerUnit)],
    ["loyalty_spend_unit_xaf", String(spendUnitXaf)],
    ["loyalty_point_value_xaf", String(pointValueXaf)],
    ["loyalty_min_redeem_points", String(minRedeemPoints)],
    ["loyalty_award_on", awardOn],
    ["loyalty_eligibility_note", eligibilityNote],
    ["loyalty_redemption_note", redemptionNote],
    ["loyalty_benefits_json", JSON.stringify(benefits)],
    ["loyalty_tiers_json", JSON.stringify(tiers)],
  ];

  for (const [key, value] of entries) {
    await db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } });
  }

  await log(
    user.id,
    user.email,
    "loyalty.settings.save",
    enabled ? `Enabled (${programName})` : "Disabled",
  );
  revalidateTag("settings", "max");
  revalidatePath("/admin/coupons");
  revalidatePath("/offers-rewards");
  revalidatePath("/account");
  revalidatePath("/account/rewards");
  return { ok: true, message: "Loyalty program configuration saved." };
}

export async function adjustLoyaltyPointsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const adminUser = await requireRole("admin");
  const targetUserId = posInt(formData.get("userId"));
  const rawPoints = Math.trunc(Number(formData.get("points") ?? 0));
  const rawType = String(formData.get("type") ?? "adjustment").trim();
  const type =
    rawType === "earn" || rawType === "redeem" || rawType === "bonus"
      ? rawType
      : "adjustment";
  const description = String(formData.get("description") ?? "")
    .trim()
    .slice(0, 200);

  if (!targetUserId) {
    return { ok: false, message: "Select a customer account." };
  }
  if (!Number.isFinite(rawPoints) || rawPoints === 0) {
    return { ok: false, message: "Enter a non-zero points amount." };
  }

  const target = (
    await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.id, targetUserId))
      .limit(1)
  )[0];
  if (!target) {
    return { ok: false, message: "Customer account not found." };
  }

  const signedPoints = type === "redeem" ? -Math.abs(rawPoints) : rawPoints;
  await db.insert(loyaltyTransactions).values({
    userId: target.id,
    orderId: null,
    points: signedPoints,
    type,
    description: description || (type === "redeem" ? "Points redeemed" : "Manual studio adjustment"),
  });

  await log(
    adminUser.id,
    adminUser.email,
    "loyalty.points.adjust",
    `${target.email}: ${signedPoints > 0 ? `+${signedPoints}` : signedPoints} pts (${type})`,
  );
  revalidatePath("/admin/coupons");
  revalidatePath("/offers-rewards");
  revalidatePath("/account");
  revalidatePath("/account/rewards");
  return {
    ok: true,
    message: `Recorded ${signedPoints > 0 ? `+${signedPoints}` : signedPoints} points for ${target.email}.`,
  };
}

/* --------------------------- Appointments ---------------------------- */

export async function setAppointmentStatusAction(formData: FormData) {
  const user = await requireRole("orders");
  const id = posInt(formData.get("id"));
  const status = String(formData.get("status") ?? "").trim();
  if (!id || !VALID_APPOINTMENT_STATUSES.has(status)) return;
  await db.update(appointments).set({ status }).where(eq(appointments.id, id));
  await log(user.id, user.email, "appointment.status", `Appointment ${id} → ${status}`);
  revalidatePath("/admin/appointments");
}

/* ----------------------------- Settings ------------------------------ */

export async function saveSettingsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireRole("admin");
  const keys = [
    "whatsapp_number",
    "store_address",
    "business_hours",
    "concierge_greeting",
    "contact_email",
    "free_delivery_threshold",
  ];
  for (const key of keys) {
    const value = String(formData.get(key) ?? "");
    await db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } });
  }
  for (const key of ["cod_enabled", "mobile_money_enabled", "card_enabled"]) {
    const value = formData.get(key) === "on" ? "true" : "false";
    await db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } });
  }
  await log(user.id, user.email, "settings.save", "Business settings updated");
  revalidateTag("settings", "max");
  revalidatePath("/admin/settings");
  revalidatePath("/");
  return { ok: true, message: "Settings saved across the site." };
}

export async function saveZoneAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireRole("admin");
  const id = posInt(formData.get("id"));
  const rawMethod = String(formData.get("method") ?? "douala_local").trim();
  const values = {
    name: String(formData.get("name") ?? "").trim(),
    method: VALID_DELIVERY_METHODS.has(rawMethod) ? rawMethod : "douala_local",
    fee: nonNegInt(formData.get("fee"), 0),
    etaLabel: String(formData.get("etaLabel") ?? "").trim(),
    isActive: true,
  };
  if (!values.name) return { ok: false, message: "Please name the zone." };
  if (id) await db.update(deliveryZones).set(values).where(eq(deliveryZones.id, id));
  else await db.insert(deliveryZones).values(values);
  revalidateTag("settings", "max");
  revalidatePath("/admin/settings");
  revalidatePath("/checkout");
  return { ok: true, message: "Delivery zone saved." };
}

export async function saveFaqAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireRole("admin");
  const question = String(formData.get("question") ?? "").trim();
  if (!question) return { ok: false, message: "A question is required." };
  await db.insert(faqs).values({
    category: String(formData.get("category") ?? "General"),
    question,
    answer: String(formData.get("answer") ?? ""),
    sortOrder: Number(formData.get("sortOrder") ?? 99),
  });
  revalidateTag("content", "max");
  revalidatePath("/admin/settings");
  revalidatePath("/faq");
  return { ok: true, message: "FAQ entry added — the concierge can now use it." };
}

/* ------------------------------ Staff -------------------------------- */

export async function saveStaffAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireRole("admin");
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const role = String(formData.get("role") ?? "staff").trim();
  const fullName = String(formData.get("fullName") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!email || !email.includes("@")) return { ok: false, message: "A valid email is required." };
  if (!VALID_ROLES.has(role)) return { ok: false, message: "Invalid role selected." };

  const existing = (await db.select().from(users).where(eq(users.email, email)).limit(1))[0];
  if (existing) {
    if (existing.id === user.id && role !== "admin") {
      return { ok: false, message: "You cannot remove your own administrator role." };
    }
    const patch: { role: string; fullName: string; passwordHash?: string } = {
      role,
      fullName: fullName || existing.fullName,
    };
    if (password) {
      if (password.length < 6) {
        return { ok: false, message: "Password must be at least 6 characters." };
      }
      patch.passwordHash = hashPassword(password);
    }
    await db.update(users).set(patch).where(eq(users.id, existing.id));
  } else {
    if (password.length < 6) return { ok: false, message: "New accounts need a password of 6+ characters." };
    await db.insert(users).values({ email, fullName, role, passwordHash: hashPassword(password) });
  }
  await log(user.id, user.email, "staff.save", `${email} → ${role}${password ? " (password updated)" : ""}`);
  revalidatePath("/admin/staff");
  revalidatePath("/admin");
  return {
    ok: true,
    message: password && existing
      ? `${email} updated (${role}) with a new password.`
      : `${email} is now a ${role}.`,
  };
}

/**
 * Edit an existing staff account's profile details, username, email, role, and
 * optional password while enforcing uniqueness (excluding the current account)
 * and preventing unauthorized privilege escalation or admin self-demotion.
 */
export async function updateStaffAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireRole("admin");
  const id = posInt(formData.get("id"));
  if (!id) return { ok: false, message: "Invalid staff account identifier." };

  const existing = (await db.select().from(users).where(eq(users.id, id)).limit(1))[0];
  if (!existing) return { ok: false, message: "Staff account not found." };

  const fullName = String(formData.get("fullName") ?? "").trim().slice(0, 120);
  const email = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 160);
  const rawUsername = String(formData.get("username") ?? "").trim().toLowerCase();
  const phone = String(formData.get("phone") ?? "").trim().slice(0, 40);
  const role = String(formData.get("role") ?? existing.role).trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, message: "Please enter a valid email address." };
  }
  if (!VALID_ROLES.has(role)) {
    return { ok: false, message: "Selected role is not recognised." };
  }
  if (rawUsername && !/^[a-z0-9._-]{2,40}$/.test(rawUsername)) {
    return {
      ok: false,
      message: "Username must be 2–40 characters using letters, numbers, dots, hyphens, or underscores.",
    };
  }
  if (existing.id === actor.id && role !== "admin") {
    return { ok: false, message: "You cannot remove your own administrator role." };
  }
  if (password && password.length < 6) {
    return { ok: false, message: "New password must be at least 6 characters (or leave blank to keep current)." };
  }

  // Enforce email uniqueness excluding the current account
  const emailConflict = (
    await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email), ne(users.id, id)))
      .limit(1)
  )[0];
  if (emailConflict) {
    return { ok: false, message: "Another account is already using that email address." };
  }

  // Enforce username uniqueness excluding the current account
  const normalizedUsername = rawUsername || null;
  if (normalizedUsername) {
    const usernameConflict = (
      await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.username, normalizedUsername), ne(users.id, id)))
        .limit(1)
    )[0];
    if (usernameConflict) {
      return { ok: false, message: "Another account is already using that username." };
    }
  }

  const patch: {
    fullName: string;
    email: string;
    username: string | null;
    phone: string | null;
    role: string;
    passwordHash?: string;
  } = {
    fullName: fullName || existing.fullName,
    email,
    username: normalizedUsername,
    phone: phone || null,
    role,
  };

  if (password) {
    patch.passwordHash = hashPassword(password);
  }

  await db.update(users).set(patch).where(eq(users.id, id));
  await log(
    actor.id,
    actor.email,
    "staff.edit",
    `#${id} ${email}${normalizedUsername ? ` (${normalizedUsername})` : ""} → ${role}${password ? " + password updated" : ""}`,
  );
  revalidatePath("/admin/staff");
  revalidatePath("/admin");
  return {
    ok: true,
    message: `Account for ${patch.fullName || email} updated successfully.`,
  };
}

/* --------------------- Customer Messages Archive ---------------------- */

/**
 * Safely deletes a single archived customer notification entry.
 * Restricted strictly to authorized administrators; never cancels orders,
 * alters order status, or affects outbound delivery logic.
 */
export async function deleteNotificationAction(
  idRaw: number,
): Promise<{ ok: boolean; message: string }> {
  const actor = await requireRole("admin");
  const id = Number.isInteger(idRaw) && idRaw > 0 ? idRaw : 0;
  if (!id) return { ok: false, message: "Invalid message identifier." };

  const existing = (
    await db
      .select({ id: notifications.id, recipient: notifications.recipient, channel: notifications.channel })
      .from(notifications)
      .where(eq(notifications.id, id))
      .limit(1)
  )[0];
  if (!existing) {
    return { ok: false, message: "That archived message could not be found." };
  }

  await db.delete(notifications).where(eq(notifications.id, id));
  await log(
    actor.id,
    actor.email,
    "notification.delete",
    `Deleted archived ${existing.channel} message #${id} (${existing.recipient})`,
  );
  revalidatePath("/admin/notifications");
  return { ok: true, message: "Message permanently deleted from archive." };
}

/** Marks or unmarks a notification as archived without deleting it. */
export async function toggleArchiveNotificationAction(
  idRaw: number,
  archived: boolean,
): Promise<{ ok: boolean; message: string }> {
  const actor = await requireRole("orders");
  const id = Number.isInteger(idRaw) && idRaw > 0 ? idRaw : 0;
  if (!id) return { ok: false, message: "Invalid message identifier." };

  await db
    .update(notifications)
    .set({ isArchived: Boolean(archived) })
    .where(eq(notifications.id, id));
  await log(
    actor.id,
    actor.email,
    archived ? "notification.archive" : "notification.unarchive",
    `Message #${id}`,
  );
  revalidatePath("/admin/notifications");
  return {
    ok: true,
    message: archived ? "Message moved to archive." : "Message restored to active list.",
  };
}
