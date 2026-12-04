import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { detectImageType } from "@/lib/file-validation";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SIZE = 5 * 1024 * 1024; // 5 MB
const ALLOWED_EXTS = new Set([".jpg", ".png", ".webp"]);

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rl = checkRateLimit("upload-proof", ip, 15, 10 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many uploads. Please wait a few minutes and try again." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSec), "Cache-Control": "no-store" } },
      );
    }

    const formData = await req.formData();
    const file = formData.get("file");

    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    if (file.size > MAX_SIZE) {
      return NextResponse.json(
        { error: "File too large. Maximum size is 5 MB." },
        { status: 413 },
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.length === 0 || buffer.length > MAX_SIZE) {
      return NextResponse.json({ error: "Invalid file size." }, { status: 400 });
    }

    // Verify actual image magic bytes instead of trusting client MIME or extension.
    const detected = detectImageType(buffer);
    if (!detected || !ALLOWED_EXTS.has(detected.ext)) {
      return NextResponse.json(
        { error: "Invalid image file. Please upload a valid JPG, PNG, or WebP screenshot." },
        { status: 400 },
      );
    }

    // Generate a strictly server-controlled filename (prevents path traversal & XSS extensions).
    const filename = `proof-${Date.now()}-${randomBytes(10).toString("hex")}${detected.ext}`;

    const uploadDir =
      process.env.VERCEL === "1"
        ? path.join("/tmp", "uploads", "payment-proofs")
        : path.join(process.cwd(), "public", "uploads", "payment-proofs");

    await mkdir(uploadDir, { recursive: true });
    await writeFile(path.join(uploadDir, filename), buffer);

    return NextResponse.json(
      { url: `/uploads/payment-proofs/${filename}` },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("Payment proof upload error:", err);
    return NextResponse.json(
      { error: "Upload failed. Please try again." },
      { status: 500 },
    );
  }
}
