# OSSZ Independent AI Engine — Installation, Deployment & Maintenance Guide

> **Note:** Per Part 4 Section 13, production deployment (Phase 8) requires separate explicit authorization after accepting the Phase 6 Test Report.

## 1. Prerequisites

- **Runtime:** Node.js `20+` (tested on `v22.23.4`)
- **Database:** Independent PostgreSQL `14+` database (`ossz_ai_engine`) — **never** share `app_db`
- **Provider Keys:** At least one valid **Groq** API key (`gsk_...`) and one **Google Gemini** API key (`AIza...`)

## 2. Local Installation

```bash
cd ossz-ai-engine
npm ci                 # or npm install (installs pg & dotenv only)
cp .env.example .env
```

Generate mandatory cryptographic secrets and update `.env`:

```bash
openssl rand -hex 32   # -> AI_ENCRYPTION_KEY
openssl rand -hex 32   # -> AI_SESSION_SECRET
```

Set `AI_DATABASE_URL` to your dedicated database and set a strong `AI_ADMIN_PASSWORD`.

Run idempotent migration and seeding:

```bash
npm run db:setup
```

Start the server:

```bash
npm start
# Health: http://127.0.0.1:4100/api/v1/health
# Admin:  http://127.0.0.1:4100/admin
```

## 3. Registering Groq & Gemini Keys

1. Open `/admin` and sign in with your `super_admin` credentials.
2. Go to **03 · API Key Management**.
3. Register multiple **Groq** keys (priority `1`, `2`, …) and **Google Gemini** keys (priority `1`, `2`, …).
4. Click **Test** beside each key to verify live authentication.
5. Go to **04 · Model Configuration** and click **Verify API** on:
   - Groq #1: `openai/gpt-oss-120b`
   - Groq #2: `openai/gpt-oss-20b`
   - Groq #3: `qwen/qwen3.8-27b`
   - Gemini #1: `gemini-2.5-flash`
6. Go to **13 · API Configuration** to issue a scoped client key for each application (copy plaintext once).

## 4. Independent Production Deployment (Subdomain Pattern)

Recommended topology: deploy `ossz-ai-engine/` as a separate Node.js application on its own subdomain (e.g. `https://ai.osszcollection.com`):

- **Namecheap cPanel (Setup Node.js App):**
  - Application root: `/home/osszakze/ossz-ai-engine`
  - Node.js version: `22`
  - Application startup file: `server.js` (or `server.mjs` wrapper)
  - Separate PostgreSQL database (`ossz_ai_engine`) configured in `.env`
  - Enable HTTPS/SSL via AutoSSL and set `AI_COOKIE_SECURE=true`
- **Cron Maintenance Job (every 2 minutes):**
  ```cron
  */2 * * * * cd /home/osszakze/ossz-ai-engine && /path/to/node src/jobs/worker.mjs --once >> storage/logs/worker.log 2>&1
  ```
  Automatically reactivates expired cooldown/quota keys, probes recovering `OPEN`/`HALF_OPEN` providers (ensuring Groq returns as primary), expires old conversations, and applies log retention.

## 5. Backups, Monitoring & Recovery

- **Daily DB Backup:**
  ```bash
  pg_dump "$AI_DATABASE_URL" | gzip > /backups/ossz_ai_engine-$(date +%F).sql.gz
  ```
- **Encryption Key Backup:** Back up `AI_ENCRYPTION_KEY` in a secure offline vault; losing it renders stored `ai_api_keys.encrypted_secret` unreadable (keys would need to be re-entered).
- **Liveness Probe:** Poll `GET /api/v1/health` (returns `200` when DB is reachable; monitor `status` = `healthy | degraded | unavailable`).
- **Logs:** Structured, secret-redacted JSON logs write daily to `storage/logs/ai-engine-YYYY-MM-DD.log`.
- **Automated Verification:** Run `npm test` (uses an isolated loopback mock server and cleans up all test rows automatically). To include live external provider probes, supply `LIVE_GROQ_API_KEY` and `LIVE_GEMINI_API_KEY` in the shell running `npm test`.
