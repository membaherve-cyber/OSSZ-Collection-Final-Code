import { randomBytes } from "node:crypto";
import ImageKit, { toFile } from "@imagekit/nodejs";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  collections,
  couponPromotionalMedia,
  coupons,
  homeBlocks,
  imagekitAssets,
  journalPosts,
  lookbookItems,
  media,
  productImages,
  products,
} from "@/db/schema";
import { deriveImageKitVideoPoster } from "@/lib/social-video";

/**
 * Server-only ImageKit SDK integration for OSSZ Collections.
 *
 * - Keeps IMAGEKIT_PRIVATE_KEY strictly server-side (never returned to clients or logs).
 * - Organizes uploads into `/ossz/{section}/` with unique filenames.
 * - Transfers files directly in memory to ImageKit — zero permanent disk storage
 *   on Namecheap shared hosting.
 * - Tracks uploaded URL -> fileId in `imagekit_assets` so replaced/deleted media
 *   is cleaned up ONLY after DB persistence succeeds and zero other records still
 *   reference the URL.
 */

export const ALLOWED_IMAGEKIT_FOLDERS = [
  "products",
  "lookbook",
  "collections",
  "journal",
  "homepage-blocks",
  "promotions",
] as const;

export type ImageKitFolder = (typeof ALLOWED_IMAGEKIT_FOLDERS)[number];

export function isImageKitFolder(value: string): value is ImageKitFolder {
  return (ALLOWED_IMAGEKIT_FOLDERS as readonly string[]).includes(value);
}

export type ImageKitUploadResult = {
  url: string;
  fileId: string;
  name: string;
  folder: string;
  mediaType: "image" | "video";
  posterUrl: string | null;
  width: number | null;
  height: number | null;
  size: number;
  storage: "imagekit";
};

let cachedClient: ImageKit | null = null;
let cachedPrivateKey = "";

export function isImageKitConfigured(): boolean {
  return Boolean(process.env.IMAGEKIT_PRIVATE_KEY?.trim());
}

function getClient(): ImageKit {
  const privateKey = process.env.IMAGEKIT_PRIVATE_KEY?.trim() ?? "";
  if (!privateKey) {
    throw new Error("ImageKit is not configured on this server (missing IMAGEKIT_PRIVATE_KEY).");
  }
  if (!cachedClient || cachedPrivateKey !== privateKey) {
    cachedClient = new ImageKit({
      privateKey,
      maxRetries: 1,
    });
    cachedPrivateKey = privateKey;
  }
  return cachedClient;
}

function sanitizeBaseName(originalName: string): string {
  const withoutExt = originalName.replace(/\.[^/.]+$/, "");
  const clean = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return clean || "media";
}

export async function uploadBufferToImageKit(params: {
  buffer: Buffer;
  originalName: string;
  ext: string;
  mimeType: string;
  folder: ImageKitFolder;
  mediaType: "image" | "video";
}): Promise<ImageKitUploadResult> {
  const client = getClient();
  const folderPath = `/ossz/${params.folder}/`;
  const uniqueName = `${Date.now()}-${randomBytes(4).toString("hex")}-${sanitizeBaseName(params.originalName)}${params.ext}`;

  const uploadable = await toFile(params.buffer, uniqueName, {
    type: params.mimeType,
  });

  const timeoutMs = params.mediaType === "video" ? 110_000 : 45_000;

  const uploaded = await client.files.upload(
    {
      file: uploadable,
      fileName: uniqueName,
      folder: folderPath,
      useUniqueFileName: true,
      tags: ["ossz", params.folder, params.mediaType],
    },
    { timeout: timeoutMs },
  );

  const deliveryUrl = uploaded.url?.trim() ?? "";
  const fileId = uploaded.fileId?.trim() ?? "";
  if (!deliveryUrl || !fileId) {
    throw new Error("ImageKit returned an incomplete upload response.");
  }

  // Persist URL -> fileId mapping for safe replacement cleanup later
  try {
    await db
      .insert(imagekitAssets)
      .values({
        url: deliveryUrl,
        fileId,
        folder: folderPath,
        mediaType: params.mediaType,
      })
      .onConflictDoUpdate({
        target: imagekitAssets.url,
        set: { fileId, folder: folderPath, mediaType: params.mediaType },
      });
  } catch (err) {
    console.warn("[ossz] Could not record imagekit_assets metadata:", (err as Error).message);
  }

  const posterUrl =
    params.mediaType === "video"
      ? uploaded.thumbnailUrl || deriveImageKitVideoPoster(deliveryUrl)
      : null;

  return {
    url: deliveryUrl,
    fileId,
    name: uploaded.name || uniqueName,
    folder: folderPath,
    mediaType: params.mediaType,
    posterUrl,
    width: typeof uploaded.width === "number" ? uploaded.width : null,
    height: typeof uploaded.height === "number" ? uploaded.height : null,
    size: typeof uploaded.size === "number" ? uploaded.size : params.buffer.length,
    storage: "imagekit",
  };
}

/**
 * Checks whether a given media URL is still referenced by ANY table in the DB.
 * Guarantees safe replacement never deletes an asset used by another record.
 */
export async function isMediaUrlStillReferenced(url: string): Promise<boolean> {
  const target = url.trim();
  if (!target) return false;

  const [pi, prod, col, jp, hb, lbImg, lbVid, lbPost, med] = await Promise.all([
    db.select({ id: productImages.id }).from(productImages).where(eq(productImages.url, target)).limit(1),
    db.select({ id: products.id }).from(products).where(eq(products.videoUrl, target)).limit(1),
    db.select({ id: collections.id }).from(collections).where(eq(collections.coverImage, target)).limit(1),
    db.select({ id: journalPosts.id }).from(journalPosts).where(eq(journalPosts.coverImage, target)).limit(1),
    db.select({ id: homeBlocks.id }).from(homeBlocks).where(eq(homeBlocks.imageUrl, target)).limit(1),
    db.select({ id: lookbookItems.id }).from(lookbookItems).where(eq(lookbookItems.imageUrl, target)).limit(1),
    db.select({ id: lookbookItems.id }).from(lookbookItems).where(eq(lookbookItems.videoUrl, target)).limit(1),
    db.select({ id: lookbookItems.id }).from(lookbookItems).where(eq(lookbookItems.posterUrl, target)).limit(1),
    db.select({ id: media.id }).from(media).where(eq(media.url, target)).limit(1),
  ]);

  if (
    pi.length > 0 ||
    prod.length > 0 ||
    col.length > 0 ||
    jp.length > 0 ||
    hb.length > 0 ||
    lbImg.length > 0 ||
    lbVid.length > 0 ||
    lbPost.length > 0 ||
    med.length > 0
  ) {
    return true;
  }

  // Also check video_url columns, home_blocks.slides JSONB array, coupons.bannerImageUrl,
  // and coupon_promotional_media (media_url & poster_url) so shared assets are never deleted.
  const [colVid, jpVid, hbVid, hbSlides, couponBanner, promoMedia, promoPoster] = await Promise.all([
    db.select({ id: collections.id }).from(collections).where(eq(collections.videoUrl, target)).limit(1),
    db.select({ id: journalPosts.id }).from(journalPosts).where(eq(journalPosts.videoUrl, target)).limit(1),
    db.select({ id: homeBlocks.id }).from(homeBlocks).where(eq(homeBlocks.videoUrl, target)).limit(1),
    db
      .select({ id: homeBlocks.id })
      .from(homeBlocks)
      .where(sql`${homeBlocks.slides} @> ${JSON.stringify([target])}::jsonb`)
      .limit(1),
    db.select({ id: coupons.id }).from(coupons).where(eq(coupons.bannerImageUrl, target)).limit(1),
    db
      .select({ id: couponPromotionalMedia.id })
      .from(couponPromotionalMedia)
      .where(eq(couponPromotionalMedia.mediaUrl, target))
      .limit(1),
    db
      .select({ id: couponPromotionalMedia.id })
      .from(couponPromotionalMedia)
      .where(eq(couponPromotionalMedia.posterUrl, target))
      .limit(1),
  ]);

  return (
    colVid.length > 0 ||
    jpVid.length > 0 ||
    hbVid.length > 0 ||
    hbSlides.length > 0 ||
    couponBanner.length > 0 ||
    promoMedia.length > 0 ||
    promoPoster.length > 0
  );
}

/**
 * Verifies an uploaded ImageKit delivery URL is reachable over HTTPS before
 * confirming upload completion and removing any local temporary staged copy.
 */
export async function verifyImageKitUrlAccessible(url: string): Promise<boolean> {
  if (!url || !url.startsWith("https://ik.imagekit.io/")) return false;
  try {
    const head = await fetch(url, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
    if (head.ok) return true;
    // Some CDN edges disallow HEAD; confirm with a 1-byte Range GET
    if (head.status === 405 || head.status === 403) {
      const get = await fetch(url, {
        method: "GET",
        headers: { Range: "bytes=0-0" },
        redirect: "follow",
        signal: AbortSignal.timeout(8000),
      });
      return get.ok || get.status === 206;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Safe post-DB-persistence cleanup (Spec §4):
 * Only deletes old ImageKit assets AFTER the database update/delete has
 * succeeded AND verified that zero remaining DB records reference those URLs.
 */
export async function cleanupUnusedImageKitAssets(
  candidateUrls: Array<string | null | undefined>,
): Promise<number> {
  if (!isImageKitConfigured()) return 0;

  const uniqueUrls = Array.from(
    new Set(
      candidateUrls
        .map((u) => (typeof u === "string" ? u.trim() : ""))
        .filter((u) => u.startsWith("https://ik.imagekit.io/")),
    ),
  );
  if (uniqueUrls.length === 0) return 0;

  let tracked: Array<{ id: number; url: string; fileId: string }> = [];
  try {
    tracked = await db
      .select({
        id: imagekitAssets.id,
        url: imagekitAssets.url,
        fileId: imagekitAssets.fileId,
      })
      .from(imagekitAssets)
      .where(inArray(imagekitAssets.url, uniqueUrls));
  } catch {
    return 0;
  }

  if (tracked.length === 0) return 0;

  const client = getClient();
  let deletedCount = 0;

  for (const asset of tracked) {
    try {
      const referenced = await isMediaUrlStillReferenced(asset.url);
      if (referenced) continue;

      await client.files.delete(asset.fileId, { timeout: 10_000 });
      await db.delete(imagekitAssets).where(eq(imagekitAssets.id, asset.id));
      deletedCount += 1;
    } catch (err) {
      // Never fail a completed DB save if ImageKit cleanup encounters a transient issue
      const msg = err instanceof Error ? err.message : String(err);
      if (/404|not found/i.test(msg)) {
        await db.delete(imagekitAssets).where(eq(imagekitAssets.id, asset.id)).catch(() => {});
      } else {
        console.warn("[ossz] ImageKit post-save cleanup skipped:", msg.slice(0, 180));
      }
    }
  }

  return deletedCount;
}
