import { NextResponse } from "next/server";
import { detectImageType, detectVideoType } from "@/lib/file-validation";
import { getCurrentUser, canManageCatalogue } from "@/lib/auth";
import {
  isImageKitConfigured,
  isImageKitFolder,
  uploadToImageKit,
  uniqueMediaFileName,
  type ImageKitFolder,
} from "@/lib/imagekit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_IMAGE_MB = 15;
const MAX_VIDEO_MB = 120;

const ALLOWED_IMAGE_EXT = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"];
const ALLOWED_VIDEO_EXT = [".mp4", ".webm", ".mov", ".m4v", ".mkv", ".avi"];

function extMatches(path: string, allowed: string[]): string | null {
  const ext = path.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
  return allowed.includes(ext) ? ext : null;
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!canManageCatalogue(user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (!isImageKitConfigured()) {
    return NextResponse.json(
      { error: "ImageKit is not configured. Set IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT." },
      { status: 503 },
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Invalid multipart form data" }, { status: 400 });
  }

  const kind = String(form.get("kind") ?? "image").toLowerCase();
  const rawFolder = String(form.get("folder") ?? "").trim();
  const file = form.get("file");

  if (kind !== "image" && kind !== "video") {
    return NextResponse.json({ error: "Unsupported media kind" }, { status: 400 });
  }
  if (!isImageKitFolder(rawFolder)) {
    return NextResponse.json({ error: "Unsupported upload folder" }, { status: 400 });
  }
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: "No file received" }, { status: 400 });
  }

  const fileName = file.name || "media";
  const isVideo = kind === "video";

  const maxBytes = (isVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB) * 1024 * 1024;
  if (file.size > maxBytes) {
    const limitMb = isVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB;
    return NextResponse.json(
      { error: `${isVideo ? "Video" : "Image"} exceeds ${limitMb} MB` },
      { status: 413 },
    );
  }

  const ext = isVideo ? extMatches(fileName, ALLOWED_VIDEO_EXT) : extMatches(fileName, ALLOWED_IMAGE_EXT);
  if (!ext) {
    return NextResponse.json(
      { error: `Unsupported ${isVideo ? "video" : "image"} type. Allowed: ${(isVideo ? ALLOWED_VIDEO_EXT : ALLOWED_IMAGE_EXT).join(", ")}` },
      { status: 400 },
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());

  const detected = isVideo ? detectVideoType(buffer) : detectImageType(buffer);
  if (!detected) {
    return NextResponse.json(
      { error: `File signature does not match a valid ${isVideo ? "video" : "image"} format.` },
      { status: 400 },
    );
  }

  try {
    const result = await uploadToImageKit({
      buffer,
      fileName: uniqueMediaFileName(fileName, detected.ext),
      folder: rawFolder as ImageKitFolder,
      mimeType: detected.mime,
    });

    return NextResponse.json({
      url: result.url,
      fileId: result.fileId,
      name: result.name,
      mediaType: kind,
      bytes: file.size,
    });
  } catch (err) {
    console.error("[ossz] ImageKit upload failed", err instanceof Error ? err.message : String(err));
    return NextResponse.json(
      { error: "Upload failed. Please try again in a moment." },
      { status: 502 },
    );
  }
}
