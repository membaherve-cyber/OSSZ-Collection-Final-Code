# OSSZ Collection Final Code

Production-ready **Next.js 16 + PostgreSQL + Drizzle ORM** fullstack e-commerce storefront and back-office management platform for **OSSZ Collections** (Douala, Cameroon) — bilingual English / French (`EN | FR`).

## Stack

- **Framework:** Next.js 16 (`16.5.0`, App Router, React 19, Turbopack, TypeScript)
- **Database:** PostgreSQL + Drizzle ORM (`src/db/schema.ts`, 28 tables)
- **Styling:** Tailwind CSS v4
- **Optional Integrations:** Google Gemini AI Concierge (with grounded catalogue/FAQ fallback), Resend transactional email (with queued WhatsApp handoff fallback), Plausible analytics

## Features

- **Storefront:** Homepage editorial blocks, Shop with search/filters/sorting, Quick-view & Buy-now modals, Collections, Product detail pages with variant stock, Lookbook (images & video), Atelier Journal, Appointments booking, FAQ, Size Guide, Contact form, Guest order lookup, Cart & Checkout (with payment proof upload), Customer Account portal, Bilingual EN/FR toggle, AI Concierge, and PWA offline support.
- **Backoffice (`/admin`):** Role-based access control (`admin`, `staff`, `uploader`) across:
  - **Operations:** Dashboard (14-day revenue trend, best sellers, low stock, CSV exports), Orders queue & detail + printable packing slip, Stock counts, Appointments calendar, Customer messages queue, Contact inbox (inline email/WhatsApp reply), AI gaps inbox.
  - **Content:** Products & variant stock editor, Collections, Homepage blocks, Lookbook (with media/video uploader + optional ffmpeg transcoding), Journal, Media library.
  - **Business:** Customers, Discounts & coupons, Settings & concierge (store details, delivery zones, FAQs, audit log), Staff & roles (including password rotation & concierge transcripts).

## Quick Start

1. **Install dependencies:**
   ```bash
   npm ci
   ```
2. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Set at minimum:
   - `DATABASE_URL` — PostgreSQL connection string
   - `SESSION_SECRET` — generate with `openssl rand -hex 32`
   - `COOKIE_CROSS_SITE=0` — recommended in standalone (non-iframed) production deployments
3. **Database setup:**
   - Automatic: On first server boot against an empty database, `src/instrumentation.ts` runs `src/lib/bootstrap.ts` to create all 28 tables from `scripts/schema.sql`, reconcile any missing columns, and run idempotent seeds.
   - Manual:
     ```bash
     npm run db:setup
     ```
4. **Build & run:**
   ```bash
   npm run build
   npm run start
   ```
   `prebuild` automatically creates `public/uploads/*` directories and restores any missing product images from `scripts/catalogue-images.json` without overwriting existing high-resolution photography.

## Useful Scripts

- `npm run dev` — Start local development server
- `npm run build` — Run `prebuild` asset check and production Next.js build
- `npm run start` — Start production server
- `npm run typecheck` — Run `tsc --noEmit`
- `npm run lint` — Run ESLint
- `npm run db:push` — Push Drizzle schema changes
- `npm run db:setup` — Initialize schema and run idempotent seed scripts

## Security Checklist Before Public Launch

- Set a strong random `SESSION_SECRET` (`openssl rand -hex 32`) in your hosting environment.
- Change all seeded default back-office passwords (`admin`, `manager`, `staff`) under **Backoffice → Staff & roles**.
- Set `COOKIE_CROSS_SITE=0` if the site is not embedded inside a cross-origin iframe.
- Optionally set `FRAME_ANCESTORS="'self'"` to add clickjacking CSP protection once your production domain is fixed.
- Never commit `.env` files or API keys.

See `DEPLOYMENT.md` for step-by-step Vercel / GitHub deployment notes.
