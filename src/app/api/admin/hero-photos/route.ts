import { NextResponse } from "next/server";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { heroPhotos } from "@/db/schema";
import { getCurrentUser, canManageCatalogue } from "@/lib/auth";
import { isSafeMediaOrLinkUrl } from "@/lib/file-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Hero photos — backoffice CRUD for the slideshow photos.
 * POST: add a photo (already-uploaded URL)
 * DELETE ?id=N: remove a photo
 * Secrets never leave the server: files are always uploaded to ImageKit on the
 * client side BEFORE this endpoint is called.
 */

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canManageCatalogue(user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: { url?: string; alt?: string; altFr?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const url = (body?.url ?? "").trim();
  const alt = (body?.alt ?? "").trim();
  const altFr = (body?.altFr ?? "").trim();

  if (!url) return NextResponse.json({ error: "A URL is required" }, { status: 400 });
  if (!isSafeMediaOrLinkUrl(url)) return NextResponse.json({ error: "Unsupported URL" }, { status: 400 });

  const rows = await db.select({ maxOrder: sql<number>`coalesce(max(${heroPhotos.sortOrder}), -1)` }).from(heroPhotos);
  const nextOrder = (rows[0]?.maxOrder ?? -1) + 1;

  const inserted = await db
    .insert(heroPhotos)
    .values({ url, alt, altFr, sortOrder: nextOrder })
    .returning();
  return NextResponse.json({ ok: true, photo: inserted[0] });
}

export async function DELETE(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canManageCatalogue(user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const id = Number(new URL(request.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  await db.delete(heroPhotos).where(eq(heroPhotos.id, id));
  return NextResponse.json({ ok: true });
}
