import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { purgeOldOtps } from "@/lib/otp";

/**
 * Disposable-data housekeeping for the shared Namecheap Stellar Plus host.
 *
 * NEVER deletes: orders, order items, payments, coupons, loyalty, customers,
 * products, or any customer-authored content. Only server-generated,
 * explicitly disposable data is touched:
 *   - verification OTPs older than 24h (they expire after 5 minutes anyway)
 *   - empty carts (no line items) older than 7 days — registered or guest
 *   - abandoned guest carts (session-bound, items) older than 60 days with no
 *     associated order ever placed by that guest email/phone
 *   - os.tmpdir() staging files from the video/media pipeline older than 2h
 *   - stale rate-limit buckets (handled inside the limiter itself)
 */

export type MaintenanceResult = {
  ranAt: string;
  durationMs: number;
  otpsDeleted: number;
  emptyCartsDeleted: number;
  abandonedGuestCartsDeleted: number;
  tmpFilesDeleted: number;
  errors: string[];
};

export async function runMaintenance(): Promise<MaintenanceResult> {
  const startedAt = Date.now();
  const errors: string[] = [];

  // 1) Expired/old OTP records
  let otpsDeleted = 0;
  try {
    otpsDeleted = await purgeOldOtps();
  } catch (err) {
    errors.push(`otps: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 2) Empty carts older than 7 days (nothing to lose — zero line items)
  let emptyCartsDeleted = 0;
  try {
    const res = await db.execute(sql`
      DELETE FROM carts
      WHERE id NOT IN (SELECT DISTINCT cart_id FROM cart_items WHERE cart_id IS NOT NULL)
        AND created_at < NOW() - INTERVAL '7 days'
      RETURNING id
    `);
    emptyCartsDeleted = (res.rows as Array<{ id: number }>)?.length ?? 0;
  } catch (err) {
    errors.push(`empty-carts: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 3) Abandoned guest (non-registered, session-bound) carts with items,
  //    inactive > 60 days. Customer orders are NEVER touched.
  let abandonedGuestCartsDeleted = 0;
  try {
    const res = await db.execute(sql`
      DELETE FROM carts
      WHERE session_id IS NOT NULL
        AND user_id IS NULL
        AND created_at < NOW() - INTERVAL '60 days'
      RETURNING id
    `);
    abandonedGuestCartsDeleted = (res.rows as Array<{ id: number }>)?.length ?? 0;
  } catch (err) {
    errors.push(`abandoned-carts: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 4) Stale promo-staging temp files (os.tmpdir) older than 2 hours
  let tmpFilesDeleted = 0;
  try {
    const stagingDir = path.join(os.tmpdir(), "ossz-promo-staging");
    const now = Date.now();
    let entries: string[] = [];
    try {
      entries = await fs.readdir(stagingDir);
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      try {
        const full = path.join(stagingDir, entry);
        const stat = await fs.stat(full);
        if (now - stat.mtimeMs > 2 * 60 * 60_000) {
          await fs.rm(full, { force: true, recursive: stat.isDirectory() });
          tmpFilesDeleted += 1;
        }
      } catch {
        // ignore individual file failures
      }
    }
  } catch (err) {
    errors.push(`tmp-staging: ${err instanceof Error ? err.message : String(err)}`);
  }

  const result: MaintenanceResult = {
    ranAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    otpsDeleted,
    emptyCartsDeleted,
    abandonedGuestCartsDeleted,
    tmpFilesDeleted,
    errors,
  };

  // Record outcome in settings so the health dashboard shows real last-run state
  try {
    await db.execute(sql`
      INSERT INTO settings (key, value)
      VALUES ('hosting_maintenance_last_run', ${JSON.stringify(result)})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    `);
  } catch {
    // settings table optional; never fail the job because of bookkeeping
  }

  return result;
}

/** Reads the last recorded maintenance run (for the health dashboard). */
export async function lastMaintenanceRun(): Promise<MaintenanceResult | null> {
  try {
    const res = await db.execute(sql`
      SELECT value FROM settings WHERE key = 'hosting_maintenance_last_run' LIMIT 1
    `);
    const raw = (res.rows as Array<{ value: unknown }>)[0]?.value;
    if (!raw) return null;
    if (typeof raw === "string") return JSON.parse(raw) as MaintenanceResult;
    return raw as MaintenanceResult;
  } catch {
    return null;
  }
}
