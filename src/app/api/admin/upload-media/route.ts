import { NextResponse } from "next/server";
import { canManageCatalogue, getCurrentUser } from "@/lib/auth";
import { detectImageType, detectVideoType } from "@/lib/file-validation";
import {
  isImageKitConfigured,
  isImageKitFolder,
  uploadBufferToImageKit,
  type ImageKitFolder,
} from "@/lib/imagekit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_IMAGE_MB = 15;
const MAX_VIDEO_MB = 50;

const ALLOWED_IMAGE_EXTS = new Set([".jpg", ".png", ".webp"]);
const ALLOWED_VIDEO_EXTS = new Set([".mp4", ".webm", ".mov"]);

/**
 * POST /api/admin/upload-media
 * multipart/form-data:
 *   - file: JPEG / PNG / WebP image (max 15 MB) OR MP4 / WebM / MOV short video (max 50 MB)
 *   - folder: "products" | "lookbook" | "collections" | "journal" | "homepage-blocks"
 *   - kind: "image" | "video" | "auto" (optional; defaults to "auto")
 *
 * Transfers directly from memory to ImageKit (/ossz/{folder}/) with zero
 * permanent files stored on the hosting server.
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
      { ok: false, error: "You do not have permission to upload catalogue media." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!isImageKitConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        error: "ImageKit credentials are not configured on the server. Set IMAGEKIT_PRIVATE_KEY in your environment.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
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

  const file = form.get("file");
  const rawFolder = String(form.get("folder") ?? "products").trim().toLowerCase();
  const rawKind = String(form.get("kind") ?? "auto").trim().toLowerCase();

  if (!isImageKitFolder(rawFolder)) {
    return NextResponse.json(
      { ok: false, error: "Unsupported upload section folder." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  const folder: ImageKitFolder = rawFolder;

  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json(
      { ok: false, error: "No file selected or file is empty." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Enforce hard upper bound before buffering into RAM
  if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
    return NextResponse.json(
      { ok: false, error: `File is too large. Maximum size is ${MAX_VIDEO_MB} MB for videos.` },
      { status: 413, headers: { "Cache-Control": "no-store" } },
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length === 0) {
    return NextResponse.json(
      { ok: false, error: "Uploaded file is empty." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Detect real format strictly from binary magic bytes (never trust client MIME alone)
  const detectedImage = detectImageType(buffer);
  const validImage = detectedImage && ALLOWED_IMAGE_EXTS.has(detectedImage.ext) ? detectedImage : null;

  const detectedVideo = !validImage ? detectVideoType(buffer) : null;
  const validVideo = detectedVideo && ALLOWED_VIDEO_EXTS.has(detectedVideo.ext) ? detectedVideo : null;

  if (rawKind === "image") {
    if (!validImage) {
      return NextResponse.json(
        { ok: false, error: "Unsupported image format. Please upload a valid JPEG, PNG, or WebP image." },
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
        { ok: false, error: "Unsupported video format. Please upload a valid MP4, WebM, or MOV video." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
  } else {
    if (!validImage && !validVideo) {
      return NextResponse.json(
        {
          ok: false,
          error: "Unsupported file format. Accepted images: JPEG, PNG, WebP. Accepted videos: MP4, WebM, MOV.",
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
        posterUrl: result.posterUrl,
        width: result.width,
        height: result.height,
        size: result.size,
        storage: result.storage,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("[ossz] ImageKit upload failed:", error instanceof Error ? error.message : String(error));
    return NextResponse.json(
      {
        ok: false,
        error: "Could not upload to ImageKit right now. Please check your connection and try again.",
      },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
