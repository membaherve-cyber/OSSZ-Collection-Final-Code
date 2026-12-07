import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { couponPromotionalMedia } from "@/db/schema";
import { canManageCatalogue, getCurrentUser } from "@/lib/auth";
import { detectImageType, detectVideoType } from "@/lib/file-validation";
import {
  isImageKitConfigured,
  isImageKitFolder,
  uploadBufferToImageKit,
  verifyImageKitUrlAccessible,
  type ImageKitFolder,
} from "@/lib/imagekit";
import { saveUpload } from "@/lib/media-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_IMAGE_MB = 15;
const MAX_VIDEO_MB = 50;

const ALLOWED_IMAGE_EXTS = new Set([".jpg", ".png", ".webp"]);
const ALLOWED_PROMO_IMAGE_EXTS = new Set([".jpg", ".png", ".webp", ".gif"]);
const ALLOWED_VIDEO_EXTS = new Set([".mp4", ".webm", ".mov"]);
const ALLOWED_PROMO_VIDEO_EXTS = new Set([".mp4", ".webm"]);

const RETRY_ID_RE = /^promo-[0-9]+-[a-f0-9]{16}$/;
const STAGING_DIR = path.join(os.tmpdir(), "ossz-promo-staging");

type StagedMeta = {
  userId: number;
  originalName: string;
  ext: string;
  mimeType: string;
  mediaType: "image" | "video";
  contentHash: string;
  size: number;
  createdAt: number;
};

async function stageTempFile(
  buffer: Buffer,
  meta: Omit<StagedMeta, "createdAt">,
): Promise<{ retryId: string; dataPath: string; metaPath: string }> {
  await fs.mkdir(STAGING_DIR, { recursive: true });
  const retryId = `promo-${Date.now()}-${randomBytes(8).toString("hex")}`;
  const dataPath = path.join(STAGING_DIR, `${retryId}.bin`);
  const metaPath = path.join(STAGING_DIR, `${retryId}.json`);
  await fs.writeFile(dataPath, buffer);
  await fs.writeFile(
    metaPath,
    JSON.stringify({ ...meta, createdAt: Date.now() } satisfies StagedMeta),
    "utf8",
  );
  return { retryId, dataPath, metaPath };
}

async function loadStagedTempFile(
  retryId: string,
  userId: number,
): Promise<{ buffer: Buffer; meta: StagedMeta; dataPath: string; metaPath: string } | null> {
  if (!RETRY_ID_RE.test(retryId)) return null;
  const dataPath = path.join(STAGING_DIR, `${retryId}.bin`);
  const metaPath = path.join(STAGING_DIR, `${retryId}.json`);
  try {
    const metaRaw = await fs.readFile(metaPath, "utf8");
    const meta = JSON.parse(metaRaw) as StagedMeta;
    if (meta.userId !== userId) return null;
    // Expire abandoned temp files older than 2 hours
    if (Date.now() - meta.createdAt > 2 * 60 * 60_000) {
      await removeStagedTempFile(dataPath, metaPath);
      return null;
    }
    const buffer = await fs.readFile(dataPath);
    if (buffer.length === 0) return null;
    return { buffer, meta, dataPath, metaPath };
  } catch {
    return null;
  }
}

async function removeStagedTempFile(dataPath: string, metaPath: string): Promise<boolean> {
  try {
    await fs.unlink(dataPath).catch(() => {});
    await fs.unlink(metaPath).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * POST /api/admin/upload-media
 * multipart/form-data:
 *   - file: JPEG / PNG / WebP (+ GIF for promotions) image (max 15 MB)
 *           OR MP4 / WebM (+ MOV for catalogue) video (max 50 MB)
 *   - folder: "products" | "lookbook" | "collections" | "journal" | "homepage-blocks" | "promotions"
 *   - kind: "image" | "video" | "auto" (optional; defaults to "auto")
 *   - retryId: optional staging token to retry a failed promotional ImageKit upload
 *
 * For promotional images (folder="promotions"):
 *   1. Validates binary magic bytes & rejects executables/unsupported formats.
 *   2. Checks SHA-256 content hash to avoid duplicate ImageKit uploads.
 *   3. Stages a local temporary file first.
 *   4. Uploads original image directly to ImageKit (/ossz/promotions/).
 *   5. Stores permanent URL & fileId in `imagekit_assets` and verifies URL accessibility.
 *   6. Deletes local temporary image ONLY after confirmation + accessibility check succeed.
 *   On failure, preserves the local temp image and returns `retryId` for immediate retry.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { ok: false, error: "Please sign in to upload media." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!canManageCatalogue(user.role)) {
    return NextResponse.json(
      { ok: false, error: "You do not have permission to upload media." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid multipart form upload." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const rawFolder = String(form.get("folder") ?? "products").trim().toLowerCase();
  const rawKind = String(form.get("kind") ?? "auto").trim().toLowerCase();
  const rawRetryId = String(form.get("retryId") ?? "").trim();

  if (!isImageKitFolder(rawFolder)) {
    return NextResponse.json(
      { ok: false, error: "Unsupported upload section folder." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  const folder: ImageKitFolder = rawFolder;
  const isPromoFolder = folder === "promotions";

  // Handle retry of a previously staged promotional image/video after transient failure
  if (rawRetryId && isPromoFolder) {
    const staged = await loadStagedTempFile(rawRetryId, user.id);
    if (!staged) {
      return NextResponse.json(
        {
          ok: false,
          error: "The temporary staged file could not be found or expired. Please select the file again.",
        },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (staged.meta.mediaType === "image" && !isImageKitConfigured()) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "ImageKit credentials are not configured on this server (missing IMAGEKIT_PRIVATE_KEY). Local temporary file retained for retry.",
          retryId: rawRetryId,
          tempRetained: true,
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    try {
      const result = await uploadBufferToImageKit({
        buffer: staged.buffer,
        originalName: staged.meta.originalName,
        ext: staged.meta.ext,
        mimeType: staged.meta.mimeType,
        folder,
        mediaType: staged.meta.mediaType,
      });

      const accessible = await verifyImageKitUrlAccessible(result.url);
      if (!accessible) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "ImageKit uploaded the file, but accessibility verification timed out. Temporary file kept — please retry.",
            retryId: rawRetryId,
            tempRetained: true,
          },
          { status: 502, headers: { "Cache-Control": "no-store" } },
        );
      }

      const tempDeleted = await removeStagedTempFile(staged.dataPath, staged.metaPath);
      return NextResponse.json(
        {
          ok: true,
          url: result.url,
          fileId: result.fileId,
          name: result.name,
          folder: result.folder,
          mediaType: result.mediaType,
          mimeType: staged.meta.mimeType,
          posterUrl: result.posterUrl,
          width: result.width,
          height: result.height,
          size: result.size,
          contentHash: staged.meta.contentHash,
          deduplicated: false,
          verified: true,
          tempDeleted,
          storage: "imagekit" as const,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (err) {
      console.error("[ossz] ImageKit retry failed:", err instanceof Error ? err.message : String(err));
      return NextResponse.json(
        {
          ok: false,
          error:
            "ImageKit upload retry failed. Your temporary file is still retained — please retry.",
          retryId: rawRetryId,
          tempRetained: true,
        },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json(
      { ok: false, error: "No file selected or file is empty." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
    return NextResponse.json(
      { ok: false, error: `File is too large. Maximum size is ${MAX_VIDEO_MB} MB for videos.` },
      { status: 413, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Reject executable or dangerous extensions upfront (magic bytes also enforced below)
  const lowerName = (file.name || "").toLowerCase();
  if (/\.(exe|sh|bat|cmd|php|js|mjs|cjs|ts|html|htm|svg|jsp|asp|py|rb|pl|dll|so|msi)$/i.test(lowerName)) {
    return NextResponse.json(
      { ok: false, error: "Executable and script files are strictly forbidden." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length === 0) {
    return NextResponse.json(
      { ok: false, error: "Uploaded file is empty." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const imageExtSet = isPromoFolder ? ALLOWED_PROMO_IMAGE_EXTS : ALLOWED_IMAGE_EXTS;
  const videoExtSet = isPromoFolder ? ALLOWED_PROMO_VIDEO_EXTS : ALLOWED_VIDEO_EXTS;

  const detectedImage = detectImageType(buffer);
  const validImage = detectedImage && imageExtSet.has(detectedImage.ext) ? detectedImage : null;

  const detectedVideo = !validImage ? detectVideoType(buffer) : null;
  const validVideo = detectedVideo && videoExtSet.has(detectedVideo.ext) ? detectedVideo : null;

  const imgHint = isPromoFolder ? "JPG, PNG, WebP, or GIF" : "JPEG, PNG, or WebP";
  const vidHint = isPromoFolder ? "MP4 or WebM" : "MP4, WebM, or MOV";

  if (rawKind === "image") {
    if (!validImage) {
      return NextResponse.json(
        { ok: false, error: `Unsupported image format. Please upload a valid ${imgHint} image.` },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (buffer.length > MAX_IMAGE_MB * 1024 * 1024) {
      return NextResponse.json(
        { ok: false, error: `Image exceeds the ${MAX_IMAGE_MB} MB limit.` },
        { status: 413, headers: { "Cache-Control": "no-store" } },
      );
    }
  } else if (rawKind === "video") {
    if (!validVideo) {
      return NextResponse.json(
        { ok: false, error: `Unsupported video format. Please upload a valid ${vidHint} video.` },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
  } else {
    if (!validImage && !validVideo) {
      return NextResponse.json(
        {
          ok: false,
          error: `Unsupported file format. Accepted images: ${imgHint}. Accepted videos: ${vidHint}.`,
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (validImage && buffer.length > MAX_IMAGE_MB * 1024 * 1024) {
      return NextResponse.json(
        { ok: false, error: `Image exceeds the ${MAX_IMAGE_MB} MB limit.` },
        { status: 413, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  const chosen = validImage
    ? { mediaType: "image" as const, ext: validImage.ext, mimeType: validImage.mime }
    : { mediaType: "video" as const, ext: validVideo!.ext, mimeType: validVideo!.mime };

  // Promotional media path: SHA-256 deduplication + staged temp file + ImageKit accessibility verification
  if (isPromoFolder) {
    const contentHash = createHash("sha256").update(buffer).digest("hex");

    // Avoid duplicate uploads when the exact file already exists in promotional media
    const existingDup = (
      await db
        .select({
          mediaUrl: couponPromotionalMedia.mediaUrl,
          imagekitFileId: couponPromotionalMedia.imagekitFileId,
          posterUrl: couponPromotionalMedia.posterUrl,
          width: couponPromotionalMedia.width,
          height: couponPromotionalMedia.height,
          fileSize: couponPromotionalMedia.fileSize,
          mediaType: couponPromotionalMedia.mediaType,
          mimeType: couponPromotionalMedia.mimeType,
        })
        .from(couponPromotionalMedia)
        .where(eq(couponPromotionalMedia.contentHash, contentHash))
        .limit(1)
    )[0];

    if (
      existingDup &&
      existingDup.mediaType === chosen.mediaType &&
      existingDup.mediaUrl &&
      (chosen.mediaType === "video" || existingDup.mediaUrl.startsWith("https://ik.imagekit.io/"))
    ) {
      return NextResponse.json(
        {
          ok: true,
          url: existingDup.mediaUrl,
          fileId: existingDup.imagekitFileId,
          name: file.name || `upload${chosen.ext}`,
          folder: `/ossz/${folder}`,
          mediaType: chosen.mediaType,
          mimeType: existingDup.mimeType || chosen.mimeType,
          posterUrl: existingDup.posterUrl || null,
          width: existingDup.width,
          height: existingDup.height,
          size: existingDup.fileSize || buffer.length,
          contentHash,
          deduplicated: true,
          verified: true,
          tempDeleted: true,
          storage: existingDup.mediaUrl.startsWith("https://ik.imagekit.io/")
            ? ("imagekit" as const)
            : ("local" as const),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    // Promotional videos: prefer ImageKit when configured; otherwise use existing media-storage.ts
    if (chosen.mediaType === "video" && !isImageKitConfigured()) {
      const stored = await saveUpload("videos", file.name || `promo${chosen.ext}`, buffer);
      return NextResponse.json(
        {
          ok: true,
          url: stored.url,
          fileId: "",
          name: path.basename(stored.filePath),
          folder: "/uploads/videos",
          mediaType: "video" as const,
          mimeType: chosen.mimeType,
          posterUrl: null,
          width: null,
          height: null,
          size: buffer.length,
          contentHash,
          deduplicated: false,
          verified: true,
          tempDeleted: true,
          storage: "local" as const,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    // Step 1: Write local temporary staged image/video so a failed upload can be retried cleanly
    const staged = await stageTempFile(buffer, {
      userId: user.id,
      originalName: file.name || `promo${chosen.ext}`,
      ext: chosen.ext,
      mimeType: chosen.mimeType,
      mediaType: chosen.mediaType,
      contentHash,
      size: buffer.length,
    });

    // Images MUST use ImageKit only (never introduce a second image storage mechanism!)
    if (!isImageKitConfigured()) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "ImageKit is not configured on this server (missing IMAGEKIT_PRIVATE_KEY). The temporary image was kept intact so you can retry once configured.",
          retryId: staged.retryId,
          tempRetained: true,
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    try {
      // Steps 2, 3 & 4: Upload directly to ImageKit, await confirmation, persist fileId in imagekit_assets
      const result = await uploadBufferToImageKit({
        buffer,
        originalName: file.name || `promo${chosen.ext}`,
        ext: chosen.ext,
        mimeType: chosen.mimeType,
        folder,
        mediaType: chosen.mediaType,
      });

      // Step 5: Verify uploaded ImageKit asset is accessible
      const accessible = await verifyImageKitUrlAccessible(result.url);
      if (!accessible) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "ImageKit confirmed upload, but asset accessibility verification failed. Local temporary file retained — click Retry to try again.",
            retryId: staged.retryId,
            tempRetained: true,
          },
          { status: 502, headers: { "Cache-Control": "no-store" } },
        );
      }

      // Step 6: Only after successful confirmation + verification, delete the local temporary image
      const tempDeleted = await removeStagedTempFile(staged.dataPath, staged.metaPath);

      return NextResponse.json(
        {
          ok: true,
          url: result.url,
          fileId: result.fileId,
          name: result.name,
          folder: result.folder,
          mediaType: result.mediaType,
          mimeType: chosen.mimeType,
          posterUrl: result.posterUrl,
          width: result.width,
          height: result.height,
          size: result.size,
          contentHash,
          deduplicated: false,
          verified: true,
          tempDeleted,
          storage: "imagekit" as const,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (err) {
      console.error(
        "[ossz] Promotional media ImageKit upload failed:",
        err instanceof Error ? err.message : String(err),
      );
      // Do NOT delete the local temporary image on failure — return retryId!
      return NextResponse.json(
        {
          ok: false,
          error:
            "Could not upload promotional media to ImageKit. The temporary file was kept intact — click Retry to try again.",
          retryId: staged.retryId,
          tempRetained: true,
        },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  // Standard existing catalogue/content folders (preserved behavior)
  if (!isImageKitConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "ImageKit credentials are not configured on the server. Set IMAGEKIT_PRIVATE_KEY in your environment.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const result = await uploadBufferToImageKit({
      buffer,
      originalName: file.name || `upload${chosen.ext}`,
      ext: chosen.ext,
      mimeType: chosen.mimeType,
      folder,
      mediaType: chosen.mediaType,
    });

    return NextResponse.json(
      {
        ok: true,
        url: result.url,
        fileId: result.fileId,
        name: result.name,
        folder: result.folder,
        mediaType: result.mediaType,
        mimeType: chosen.mimeType,
        posterUrl: result.posterUrl,
        width: result.width,
        height: result.height,
        size: result.size,
        storage: result.storage,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error(
      "[ossz] ImageKit upload failed:",
      error instanceof Error ? error.message : String(error),
    );
    return NextResponse.json(
      {
        ok: false,
        error: "Could not upload to ImageKit right now. Please check your connection and try again.",
      },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
