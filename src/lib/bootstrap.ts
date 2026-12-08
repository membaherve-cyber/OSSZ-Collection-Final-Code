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
          ADD COLUMN IF NOT EXISTS slides jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS starts_at timestamp with time zone,
          ADD COLUMN IF NOT EXISTS expires_at timestamp with time zone;
        ALTER TABLE public.products
          ADD COLUMN IF NOT EXISTS promo_price integer,
          ADD COLUMN IF NOT EXISTS promo_badge text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS promo_starts_at timestamp with time zone,
          ADD COLUMN IF NOT EXISTS promo_ends_at timestamp with time zone;
        ALTER TABLE public.coupons
          ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS min_subtotal integer NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS category_slug text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT true,
          ADD COLUMN IF NOT EXISTS customer_email text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS first_order_only boolean NOT NULL DEFAULT false;
        CREATE TABLE IF NOT EXISTS public.loyalty_transactions (
          id serial PRIMARY KEY,
          user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
          order_id integer REFERENCES public.orders(id) ON DELETE SET NULL,
          points integer NOT NULL,
          type text NOT NULL DEFAULT 'earn',
          description text NOT NULL DEFAULT '',
          created_at timestamp with time zone NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS loyalty_tx_user_idx ON public.loyalty_transactions USING btree (user_id, created_at);
        CREATE UNIQUE INDEX IF NOT EXISTS loyalty_tx_order_type_idx ON public.loyalty_transactions USING btree (order_id, type);
        ALTER TABLE public.carts
          ADD COLUMN IF NOT EXISTS coupon_codes jsonb NOT NULL DEFAULT '[]'::jsonb;
        ALTER TABLE public.orders
          ADD COLUMN IF NOT EXISTS shipping_discount integer NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS applied_promotions jsonb NOT NULL DEFAULT '[]'::jsonb;
        ALTER TABLE public.users ALTER COLUMN password_hash DROP NOT NULL;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS email_verified_at timestamp with time zone;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS phone_verified_at timestamp with time zone;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS google_id text;
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS registration_method text NOT NULL DEFAULT 'email';
        ALTER TABLE public.users ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
        CREATE UNIQUE INDEX IF NOT EXISTS users_google_id_key ON public.users (google_id) WHERE google_id IS NOT NULL;
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM public.settings WHERE key = 'auth_backfill_v1') THEN
            UPDATE public.users SET email_verified_at = created_at WHERE email_verified_at IS NULL AND password_hash IS NOT NULL;
            INSERT INTO public.settings (key, value) VALUES ('auth_backfill_v1', '1') ON CONFLICT DO NOTHING;
          END IF;
        END $$;
        CREATE TABLE IF NOT EXISTS public.verification_otps (
          id serial PRIMARY KEY,
          purpose text NOT NULL DEFAULT 'register',
          channel text NOT NULL,
          target text NOT NULL,
          code_hash text NOT NULL,
          attempts integer NOT NULL DEFAULT 0,
          max_attempts integer NOT NULL DEFAULT 5,
          expires_at timestamp with time zone NOT NULL,
          consumed_at timestamp with time zone,
          created_at timestamp with time zone NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS otps_target_idx ON public.verification_otps (channel, target, purpose);
        CREATE INDEX IF NOT EXISTS otps_expires_idx ON public.verification_otps (expires_at);
        ALTER TABLE public.coupons
          ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS discount_mode text NOT NULL DEFAULT 'percentage',
          ADD COLUMN IF NOT EXISTS discount_value numeric(12, 2),
          ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'XAF',
          ADD COLUMN IF NOT EXISTS is_automatic boolean NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
          ADD COLUMN IF NOT EXISTS starts_at timestamp with time zone,
          ADD COLUMN IF NOT EXISTS min_quantity integer NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS max_discount integer,
          ADD COLUMN IF NOT EXISTS per_customer_limit integer NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS is_stackable boolean NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS applies_to text NOT NULL DEFAULT 'all',
          ADD COLUMN IF NOT EXISTS eligible_product_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS eligible_category_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS eligible_collection_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS eligible_variant_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS excluded_product_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS excluded_category_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS excluded_collection_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS eligible_delivery_methods jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS customer_eligibility text NOT NULL DEFAULT 'all',
          ADD COLUMN IF NOT EXISTS eligible_customer_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS tiers jsonb NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS created_at timestamp with time zone NOT NULL DEFAULT now(),
          ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone NOT NULL DEFAULT now();
        UPDATE public.coupons
          SET
            name = CASE WHEN name = '' THEN COALESCE(NULLIF(title, ''), code) ELSE name END,
            discount_mode = CASE
              WHEN type = 'fixed' THEN 'fixed'
              WHEN type = 'free_delivery' THEN 'free_shipping'
              ELSE discount_mode
            END,
            discount_value = COALESCE(discount_value, value::numeric(12, 2)),
            customer_eligibility = CASE
              WHEN first_order_only AND customer_eligibility = 'all' THEN 'first_order'
              ELSE customer_eligibility
            END,
            status = CASE WHEN is_active THEN 'active' ELSE 'disabled' END
          WHERE discount_value IS NULL OR name = '';
        CREATE INDEX IF NOT EXISTS coupons_status_idx ON public.coupons USING btree (status, is_active);
        CREATE INDEX IF NOT EXISTS coupons_automatic_idx ON public.coupons USING btree (is_automatic, is_active);
        CREATE TABLE IF NOT EXISTS public.coupon_redemptions (
          id serial PRIMARY KEY,
          coupon_id integer NOT NULL REFERENCES public.coupons(id) ON DELETE CASCADE,
          order_id integer NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
          order_number text NOT NULL DEFAULT '',
          user_id integer REFERENCES public.users(id) ON DELETE SET NULL,
          customer_email text NOT NULL DEFAULT '',
          customer_phone text NOT NULL DEFAULT '',
          discount_amount integer NOT NULL DEFAULT 0,
          shipping_discount integer NOT NULL DEFAULT 0,
          order_subtotal integer NOT NULL DEFAULT 0,
          order_total integer NOT NULL DEFAULT 0,
          is_automatic boolean NOT NULL DEFAULT false,
          created_at timestamp with time zone NOT NULL DEFAULT now()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS coupon_redemptions_coupon_order_idx ON public.coupon_redemptions USING btree (coupon_id, order_id);
        CREATE INDEX IF NOT EXISTS coupon_redemptions_coupon_idx ON public.coupon_redemptions USING btree (coupon_id);
        CREATE INDEX IF NOT EXISTS coupon_redemptions_user_idx ON public.coupon_redemptions USING btree (user_id);
        CREATE INDEX IF NOT EXISTS coupon_redemptions_email_idx ON public.coupon_redemptions USING btree (customer_email);
        CREATE INDEX IF NOT EXISTS coupon_redemptions_phone_idx ON public.coupon_redemptions USING btree (customer_phone);
        ALTER TABLE public.carts
          ADD COLUMN IF NOT EXISTS coupon_notice text NOT NULL DEFAULT '';
        ALTER TABLE public.orders
          ADD COLUMN IF NOT EXISTS discounted_subtotal integer NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS coupon_id integer REFERENCES public.coupons(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS coupon_type text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS redemption_status text NOT NULL DEFAULT 'none';
        UPDATE public.orders
          SET discounted_subtotal = GREATEST(0, subtotal - discount)
          WHERE discounted_subtotal = 0 AND subtotal > 0;
        ALTER TABLE public.coupons
          ADD COLUMN IF NOT EXISTS campaign_name text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS banner_image_url text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS banner_placements jsonb NOT NULL DEFAULT '[]'::jsonb;
        ALTER TABLE public.coupon_redemptions
          ADD COLUMN IF NOT EXISTS coupon_code text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS coupon_name text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS coupon_type text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS campaign_name text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'reserved',
          ADD COLUMN IF NOT EXISTS reserved_at timestamp with time zone NOT NULL DEFAULT now(),
          ADD COLUMN IF NOT EXISTS redeemed_at timestamp with time zone,
          ADD COLUMN IF NOT EXISTS released_at timestamp with time zone,
          ADD COLUMN IF NOT EXISTS release_reason text NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS identity_conflict boolean NOT NULL DEFAULT false;
        CREATE INDEX IF NOT EXISTS coupon_redemptions_status_idx ON public.coupon_redemptions USING btree (coupon_id, status);
        CREATE TABLE IF NOT EXISTS public.coupon_attempts (
          id serial PRIMARY KEY,
          coupon_id integer REFERENCES public.coupons(id) ON DELETE SET NULL,
          attempted_code text NOT NULL DEFAULT '',
          outcome text NOT NULL DEFAULT 'failed',
          reason_code text NOT NULL DEFAULT '',
          reason_message text NOT NULL DEFAULT '',
          user_id integer REFERENCES public.users(id) ON DELETE SET NULL,
          session_id text NOT NULL DEFAULT '',
          customer_email text NOT NULL DEFAULT '',
          customer_phone text NOT NULL DEFAULT '',
          cart_subtotal integer NOT NULL DEFAULT 0,
          created_at timestamp with time zone NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS coupon_attempts_coupon_idx ON public.coupon_attempts USING btree (coupon_id, created_at);
        CREATE INDEX IF NOT EXISTS coupon_attempts_outcome_idx ON public.coupon_attempts USING btree (outcome, created_at);
        CREATE TABLE IF NOT EXISTS public.coupon_promotional_media (
          id serial PRIMARY KEY,
          coupon_id integer NOT NULL REFERENCES public.coupons(id) ON DELETE CASCADE,
          campaign_name text NOT NULL DEFAULT '',
          media_type text NOT NULL DEFAULT 'image',
          media_url text NOT NULL,
          poster_url text NOT NULL DEFAULT '',
          imagekit_file_id text NOT NULL DEFAULT '',
          content_hash text NOT NULL DEFAULT '',
          mime_type text NOT NULL DEFAULT '',
          file_size integer NOT NULL DEFAULT 0,
          width integer,
          height integer,
          alt_text text NOT NULL DEFAULT '',
          heading text NOT NULL DEFAULT '',
          description text NOT NULL DEFAULT '',
          display_locations jsonb NOT NULL DEFAULT '["do_not_display"]'::jsonb,
          show_desktop boolean NOT NULL DEFAULT true,
          show_mobile boolean NOT NULL DEFAULT true,
          sort_order integer NOT NULL DEFAULT 0,
          priority integer NOT NULL DEFAULT 0,
          starts_at timestamp with time zone,
          expires_at timestamp with time zone,
          is_active boolean NOT NULL DEFAULT true,
          destination_url text NOT NULL DEFAULT '',
          cta_label text NOT NULL DEFAULT '',
          cta_action text NOT NULL DEFAULT 'link',
          muted_autoplay boolean NOT NULL DEFAULT false,
          show_controls boolean NOT NULL DEFAULT true,
          created_at timestamp with time zone NOT NULL DEFAULT now(),
          updated_at timestamp with time zone NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS coupon_promo_media_coupon_idx ON public.coupon_promotional_media USING btree (coupon_id, sort_order);
        CREATE INDEX IF NOT EXISTS coupon_promo_media_active_idx ON public.coupon_promotional_media USING btree (is_active, priority);
        UPDATE public.settings
          SET value = 'Ange Raphaël, behind University of Douala, Campus 1, Douala, Cameroon'
          WHERE key = 'store_address'
            AND (
              value ILIKE '%Boulevard de la Liberté, Akwa%'
              OR value ILIKE '%Boulevard de la Liberte, Akwa%'
              OR trim(value) = 'Ange Raphael, Douala, Cameroon'
            );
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
