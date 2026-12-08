import { NextResponse } from "next/server";
import { runMaintenance } from "@/lib/maintenance";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Scheduled maintenance hook (call from cPanel Cron Jobs once daily):
 *   curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" \
 *     https://osszcollection.com/api/cron/maintenance
 *
 * Auth: the CRON_SECRET env var (never committed). If unset, the endpoint is
 * disabled entirely. Concurrency is naturally bounded to what the DB can do;
 * the work is set-based and fast.
 */
export async function POST(request: Request) {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: "maintenance endpoint disabled (CRON_SECRET not set)" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  const provided = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (provided !== secret) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const result = await runMaintenance();
    return NextResponse.json(
      { ok: result.errors.length === 0, ...result },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[ossz] maintenance run failed:", err);
    return NextResponse.json(
      { ok: false, error: "maintenance run failed" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function GET(request: Request) {
  return POST(request);
}
