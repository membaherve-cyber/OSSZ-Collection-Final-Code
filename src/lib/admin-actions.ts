"use server";

import { and, eq, ne } from "drizzle-orm";
import { revalidatePath, revalidateTag } from "next/cache";
import { db } from "@/db";
import {
  appointments,
  auditLog,
  collections,
  coupons,
  deliveryZones,
  faqs,
  homeBlocks,
  journalPosts,
  lookbookItems,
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
import { cleanupUnusedImageKitAssets } from "@/lib/imagekit";
import { parseVideoLink } from "@/lib/social-video";
import { ORDER_STATUSES, slugify } from "@/lib/utils";
import { notifyOrderStatus } from "@/lib/notify";
import type { ActionState } from "@/lib/actions";

const VALID_ROLES = new Set(["customer", "uploader", "staff", "admin"]);
const VALID_ORDER_STATUSES = new Set<string>(ORDER_STATUSES);
const VALID_PAYMENT_STATUSES = new Set(["pending", "paid", "failed", "refunded", "awaiting_verification"]);
const VALID_APPOINTMENT_STATUSES = new Set(["requested", "confirmed", "completed", "cancelled", "no_show"]);
const VALID_COUPON_TYPES = new Set(["percentage", "fixed", "free_delivery"]);
const VALID_JOURNAL_STATUSES = new Set(["draft", "published"]);
const VALID_BLOCK_TYPES = new Set(["hero", "banner", "quote", "editorial", "lookbook", "feature"]);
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
  await notifyOrderStatus(order.id, status);
  await log(user.id, user.email, "order.quickTrack", `${orderNumber} → ${status}`);
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${order.id}`);
}

export async function updateOrderStatusAction(formData: FormData) {
  const user = await requireRole("orders");
  const id = posInt(formData.get("id"));
  const status = String(formData.get("status") ?? "").trim();
  if (!id || !VALID_ORDER_STATUSES.has(status)) return;
  await db.update(orders).set({ status, updatedAt: new Date() }).where(eq(orders.id, id));
  await notifyOrderStatus(id, status);
  await log(user.id, user.email, "order.status", `Order ${id} → ${status}`);
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${id}`);
}

export async function updatePaymentStatusAction(formData: FormData) {
  const user = await requireRole("orders");
  const id = posInt(formData.get("id"));
  const paymentStatus = String(formData.get("paymentStatus") ?? "").trim();
  if (!id || !VALID_PAYMENT_STATUSES.has(paymentStatus)) return;
  await db.update(orders).set({ paymentStatus, updatedAt: new Date() }).where(eq(orders.id, id));
  await log(user.id, user.email, "order.payment", `Order ${id} → ${paymentStatus}`);
  revalidatePath(`/admin/orders/${id}`);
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

  await log(user.id, user.email, "home.block.save", values.heading);
  revalidatePath("/admin/homepage");
  revalidatePath("/");
  return { ok: true, message: "Homepage updated — view the live site to see it." };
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
  const code = String(formData.get("code") ?? "").trim().toUpperCase().slice(0, 64);
  if (!code) return { ok: false, message: "A code is required." };
  const rawType = String(formData.get("type") ?? "percentage").trim();
  const type = VALID_COUPON_TYPES.has(rawType) ? rawType : "percentage";
  const rawValue = nonNegInt(formData.get("value"), 0);
  const value = type === "percentage" ? Math.min(100, rawValue) : rawValue;
  const usageLimit = nonNegInt(formData.get("usageLimit"), 0);
  const expires = String(formData.get("expiresAt") ?? "").trim();
  const expiresAt = expires && !Number.isNaN(Date.parse(expires)) ? new Date(expires) : null;
  await db
    .insert(coupons)
    .values({
      code,
      type,
      value,
      usageLimit,
      expiresAt,
      isActive: true,
    })
    .onConflictDoUpdate({
      target: coupons.code,
      set: {
        type,
        value,
        usageLimit,
        expiresAt,
      },
    });
  await log(user.id, user.email, "coupon.save", code);
  revalidatePath("/admin/coupons");
  return { ok: true, message: `Code ${code} saved.` };
}

export async function toggleCouponAction(formData: FormData) {
  await requireRole("admin");
  const id = posInt(formData.get("id"));
  if (!id) return;
  const active = formData.get("isActive") === "true";
  await db.update(coupons).set({ isActive: !active }).where(eq(coupons.id, id));
  revalidatePath("/admin/coupons");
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
