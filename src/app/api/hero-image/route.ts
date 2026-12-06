import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_IMAGE_HOSTS = new Set([
  "ik.imagekit.io",
  "images.pexels.com",
  "images.unsplash.com",
]);

/**
 * GET /api/hero-image?url=<encoded_remote_url>
 *
 * Strictly allowlisted read-only same-origin proxy for remote hero slideshow
 * photos (e.g. ImageKit CDN). Preserves original image bytes untouched while
 * keeping the image same-origin so HTML5 Canvas pixel-sampling vanishing
 * transitions never throw a cross-origin Canvas taint SecurityError.
 */
export async function GET(request: Request) {
  const rawUrl = new URL(request.url).searchParams.get("url")?.trim() ?? "";
  if (!rawUrl) {
    return NextResponse.json({ error: "Missing url parameter" }, { status: 400 });
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return NextResponse.json({ error: "Invalid url" }, { status: 400 });
  }

  if (parsed.protocol !== "https:" || !ALLOWED_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())) {
    return NextResponse.json({ error: "Host not permitted" }, { status: 403 });
  }

  try {
    const upstream = await fetch(parsed.href, {
      headers: { Accept: "image/*" },
      signal: AbortSignal.timeout(15_000),
    });

    if (!upstream.ok) {
      return NextResponse.json(
        { error: "Upstream image unavailable" },
        { status: upstream.status === 404 ? 404 : 502 },
      );
    }

    const contentType = (upstream.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.startsWith("image/") || contentType.includes("svg")) {
      return NextResponse.json({ error: "Upstream response is not a raster image" }, { status: 415 });
    }

    const bytes = await upstream.arrayBuffer();
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "Could not load hero image" }, { status: 502 });
  }
}
