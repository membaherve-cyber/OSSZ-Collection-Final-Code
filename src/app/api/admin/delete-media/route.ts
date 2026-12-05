import { NextResponse } from "next/server";
import { canManageCatalogue, getCurrentUser } from "@/lib/auth";
import { cleanupUnusedImageKitAssets } from "@/lib/imagekit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/admin/delete-media
 * Safely deletes an unreferenced ImageKit draft asset (e.g., when an admin
 * discards or replaces a just-uploaded file before saving a form).
 * Never deletes any URL still referenced in the database.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (!canManageCatalogue(user.role)) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  const body = (await request.json().catch(() => ({}))) as { url?: string };
  const url = typeof body.url === "string" ? body.url.trim() : "";
  if (!url) {
    return NextResponse.json({ ok: true, deleted: 0 });
  }

  const deleted = await cleanupUnusedImageKitAssets([url]);
  return NextResponse.json({ ok: true, deleted }, { headers: { "Cache-Control": "no-store" } });
}
