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

const MAX_VIDEO_MB = 50;
const MAX_IMAGE_MB = 15;
const ALLOWED_IMAGE_EXTS = new Set([".jpg", ".png", ".webp"]);
const ALLOWED_VIDEO_EXTS = new Set([".mp4", ".webm", ".mov"]);

/**
 * POST /api/admin/upload-video
 * Backward-compatible endpoint now backed directly by ImageKit (never stores
 * permanent video or image files on the Namecheap shared hosting server).
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (!canManageCatalogue(user.role)) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  if (!isImageKitConfigured()) {
    return NextResponse.json(
      { ok: false, error: "ImageKit is not configured on this server." },
      { status: 503 },
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid form data" }, { status: 400 });
  }

  const file = form.get("file");
  const kind = String(form.get("kind") ?? "lookbook-video");
  const rawFolder = String(form.get("folder") ?? "lookbook").trim().toLowerCase();
  const folder: ImageKitFolder = isImageKitFolder(rawFolder) ? rawFolder : "lookbook";

  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ ok: false, error: "No file received" }, { status: 400 });
  }

  const expectVideo = kind === "lookbook-video" || kind === "video";
  const maxBytes = (expectVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB) * 1024 * 1024;
  if (file.size > maxBytes) {
    return NextResponse.json(
      { ok: false, error: `File exceeds ${expectVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB} MB limit` },
      { status: 413 },
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const detectedImage = detectImageType(buffer);
  const validImage = detectedImage && ALLOWED_IMAGE_EXTS.has(detectedImage.ext) ? detectedImage : null;
  const detectedVideo = !validImage ? detectVideoType(buffer) : null;
  const validVideo = detectedVideo && ALLOWED_VIDEO_EXTS.has(detectedVideo.ext) ? detectedVideo : null;

  if (expectVideo && !validVideo) {
    return NextResponse.json(
      { ok: false, error: "Unsupported video format. Please upload MP4, WebM, or MOV." },
      { status: 400 },
    );
  }
  if (!expectVideo && !validImage) {
    return NextResponse.json(
      { ok: false, error: "Unsupported image format. Please upload JPEG, PNG, or WebP." },
      { status: 400 },
    );
  }

  try {
    const chosen = validVideo
      ? { mediaType: "video" as const, ext: validVideo.ext, mimeType: validVideo.mime }
      : { mediaType: "image" as const, ext: validImage!.ext, mimeType: validImage!.mime };

    const result = await uploadBufferToImageKit({
      buffer,
      originalName: file.name,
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
        posterUrl: result.posterUrl,
        durationSeconds: null,
        mediaType: result.mediaType,
        optimized: true,
        storage: "imagekit",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[ossz] /api/admin/upload-video ImageKit error:", err instanceof Error ? err.message : String(err));
    return NextResponse.json(
      { ok: false, error: "Could not upload file to ImageKit. Please try again." },
      { status: 502 },
    );
  }
}
