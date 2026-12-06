import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";

const run = promisify(execFile);

/**
 * Zero-touch database setup.
 *
 * On first boot against an empty database this:
 *   1. creates every table from scripts/schema.sql (no drizzle-kit, no terminal)
 *   2. seeds reference data, translations, the catalogue and staff logins
 *
 * Designed for a non-technical deploy: push to GitHub, connect Vercel + a
 * database, and the site brings itself up populated with no commands to run.
 *
 * Safe by construction:
 *   • only acts when the catalogue is genuinely absent
 *   • seeds are idempotent, so nothing is ever duplicated
 *   • never blocks or crashes startup; every failure is logged and swallowed
 */
export async function bootstrap(): Promise<void> {
  let pool: Pool | undefined;
  try {
    const url = process.env.DATABASE_URL;
    if (!url) return;

    const ssl = /@(localhost|127\.0\.0\.1|::1)[:/]/.test(url)
      ? false
      : { rejectUnauthorized: false };
    pool = new Pool({ connectionString: url, ssl, max: 1, connectionTimeoutMillis: 8000 });

    // Do the tables exist yet?
    let tablesExist = false;
    let hasProducts = false;
    try {
      const res = await pool.query("select count(*)::int as n from products");
      tablesExist = true;
      hasProducts = res.rows[0].n > 0;
    } catch {
      tablesExist = false;
    }

    // 1. Create the schema if this is a brand-new database.
    if (!tablesExist) {
      console.log("[ossz] fresh database — creating tables");
      try {
        const sql = await readFile(path.join(process.cwd(), "scripts/schema.sql"), "utf8");
        await pool.query(sql);
        console.log("[ossz] tables created");
        tablesExist = true;
      } catch (error) {
        console.warn(`[ossz] schema create failed: ${(error as Error).message.slice(0, 200)}`);
        return;
      }
    }

    // 1b. Reconcile columns/tables added after the original schema.sql dump so
    // already-initialized databases stay aligned with src/db/schema.ts.
    try {
      await pool.query(`
        ALTER TABLE public.lookbook_items
          ADD COLUMN IF NOT EXISTS media_type text NOT NULL DEFAULT 'image',
          ADD COLUMN IF NOT EXISTS video_url text,
          ADD COLUMN IF NOT EXISTS poster_url text,
          ADD COLUMN IF NOT EXISTS duration_seconds integer;
        ALTER TABLE public.orders
          ADD COLUMN IF NOT EXISTS payment_proof_url text;
        CREATE TABLE IF NOT EXISTS public.ai_gaps (
          id serial PRIMARY KEY,
          session_id text NOT NULL DEFAULT '',
          question text NOT NULL,
          locale text NOT NULL DEFAULT 'en',
          detected_intent text NOT NULL DEFAULT '',
          search_performed text NOT NULL DEFAULT '',
          search_result text NOT NULL DEFAULT '',
          reason text NOT NULL DEFAULT '',
          resolved_answer text NOT NULL DEFAULT '',
          resolved_by integer REFERENCES public.users(id) ON DELETE SET NULL,
          status text NOT NULL DEFAULT 'open',
          created_at timestamp with time zone NOT NULL DEFAULT now(),
          updated_at timestamp with time zone NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS ai_gaps_session_idx ON public.ai_gaps USING btree (session_id);
        ALTER TABLE public.products ADD COLUMN IF NOT EXISTS video_url text NOT NULL DEFAULT '';
        ALTER TABLE public.collections ADD COLUMN IF NOT EXISTS video_url text NOT NULL DEFAULT '';
        ALTER TABLE public.journal_posts ADD COLUMN IF NOT EXISTS video_url text NOT NULL DEFAULT '';
        ALTER TABLE public.home_blocks ADD COLUMN IF NOT EXISTS video_url text NOT NULL DEFAULT '';
        CREATE TABLE IF NOT EXISTS public.imagekit_assets (
          id serial PRIMARY KEY,
          url text NOT NULL UNIQUE,
          file_id text NOT NULL,
          folder text NOT NULL DEFAULT '',
          media_type text NOT NULL DEFAULT 'image',
          created_at timestamp with time zone NOT NULL DEFAULT now()
        );
        ALTER TABLE public.notifications
          ADD COLUMN IF NOT EXISTS contact_message_id integer REFERENCES public.contact_messages(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS message_type text NOT NULL DEFAULT 'general',
          ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false;
        ALTER TABLE public.home_blocks
          ADD COLUMN IF NOT EXISTS slides jsonb NOT NULL DEFAULT '[]'::jsonb;
      `);
    } catch (error) {
      console.warn(`[ossz] schema sync skipped: ${(error as Error).message.slice(0, 200)}`);
    }

    if (hasProducts) return; // already populated — nothing to do

    // 2. Seed. Each script is idempotent and self-contained.
    console.log("[ossz] seeding catalogue and reference data");
    const seeds = [
      "scripts/seed.mjs",
      "scripts/seed-fr.mjs",
      "scripts/seed-real.mjs",
      "scripts/seed-staff-logins.mjs",
    ];
    for (const step of seeds) {
      try {
        await run("node", [step], { cwd: process.cwd(), timeout: 60_000, env: process.env });
        console.log(`[ossz] ${step} ok`);
      } catch (error) {
        console.warn(`[ossz] ${step} skipped: ${(error as Error).message.slice(0, 160)}`);
      }
    }
    console.log("[ossz] setup complete");
  } catch (error) {
    console.warn(`[ossz] bootstrap skipped: ${String(error).slice(0, 160)}`);
  } finally {
    await pool?.end().catch(() => {});
  }
}
