# OSSZ Collection Independent AI Engine — Phase 6 Independent Test Report

- **Report Date:** 2026-12-07 · **Revision:** r2 (Phase 6 re-run + MySQL schema audit)
- **Component Under Test:** `ossz-ai-engine` v1.0.0 (`/app/ossz-ai-engine/`)
- **Runtime:** Node.js `v22.23.4` · PostgreSQL `15.19` (`ossz_ai_engine` dedicated database)
- **OSSZ Virtual Concierge Status:** **UNTOUCHED / NOT CONNECTED** (strictly isolated per Part 4 §11–14)
- **Overall Automated Result:** **`20 PASS` · `2 NOT TESTED` · `0 FAIL` · `0 PARTIAL`**
- **Scope Gate:** **PHASES 1–6 ONLY** at time of report. Phase 7 (OSSZ concierge integration) was **subsequently authorized and executed** (commit `dac842b`, verified 2026-12-08) and Phase 8 file staging was completed over FTPS; the Phase 8 process start remains manual.

---

## 1. Architecture Documentation
- Complete reference: [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md)
- Verified independent process (`server.mjs`), isolated `package.json` (`pg`, `dotenv` — 15 total packages), zero imports from `/app/src/`, and active runtime guard rejecting connection to OSSZ business DB `app_db`.

## 2. Database Schema
- Active PostgreSQL schema: [`database/schema.postgres.sql`](../database/schema.postgres.sql) (`18` `ai_*` tables + GIN full-text index).
- Portable reference schema: [`database/schema.mysql.sql`](../database/schema.mysql.sql) (MySQL 8 / MariaDB 10.6) — **now complete: all `18/18` tables, load-verified on MariaDB `10.11.19` with zero errors** (see DEF-03). Per-table column counts match PostgreSQL exactly; the only difference is `search_vector` (PostgreSQL `tsvector`), intentionally replaced by `FULLTEXT KEY ft_kb_search (title, tags, content)`.
- Detailed reference: [`docs/DATABASE_SCHEMA.md`](./DATABASE_SCHEMA.md).
- Confirmed `app_db` remained at `33` tables with zero modifications.

## 3. API Documentation
- Complete reference: [`docs/API_REFERENCE.md`](./API_REFERENCE.md).
- All 7 required endpoints + 4 companion conversation controls implemented under `/api/v1/*` with normalized responses, SSE streaming, CORS allowlist, `X-Request-Id`, and structured error envelopes.

---

## 4–11. Detailed Independent Test Results (Tests A – H)

> **Transparency Rule:** Loopback HTTP integration tests (`SIMULATED_HTTP`) execute real TCP/HTTP JSON & SSE requests against `tests/mock-providers.mjs` + real PostgreSQL `ossz_ai_engine`. They are **explicitly distinguished** from live external Groq Cloud / Google Gemini API calls (`LIVE_API`), which require valid external credentials. **No simulated test is reported as a live provider success.**

| Suite | ID | Test Case | Mode | Classification | Observed Evidence |
|---|---|---|---|---|---|
| **TEST A: Groq** | `A1` | Groq adapter auth (`Bearer`), `/models` verification & normalized chat completion | `SIMULATED_HTTP` | **PASS** | `provider=groq`, `model=openai/gpt-oss-120b`, `usage={48, 21}`, `latency=3ms` |
| **TEST A: Groq** | `A2` | Groq SSE streaming (`delta` + `done` normalized events) | `SIMULATED_HTTP` | **PASS** | `text/event-stream` delivered incremental chunks + normalized `done` payload |
| **TEST A: Groq** | `A3` | **Live external Groq Cloud API connectivity** (`api.groq.com`) | `LIVE_API` | **NOT TESTED** | No `GROQ_API_KEY` configured in sandbox environment |
| **TEST B: Gemini** | `B1` | Gemini adapter auth (`x-goog-api-key`), `systemInstruction`, `/models` & normalized completion | `SIMULATED_HTTP` | **PASS** | `provider=gemini`, `model=gemini-2.5-flash`, `usage={38, 19}`, `hasSystemInstruction=true` |
| **TEST B: Gemini** | `B2` | **Live external Google Gemini API connectivity** (`generativelanguage.googleapis.com`) | `LIVE_API` | **NOT TESTED** | No `GEMINI_API_KEY` configured in sandbox environment |
| **TEST C: Key Rotation** | `C1` | HTTP 429 burst rotates Key #1 → Key #2, sets `cooldown` (`Retry-After`) & logs event | `SIMULATED_HTTP` | **PASS** | Called `[key1, key2]` (never repeated failing key); `ai_key_rotation_events` logged |
| **TEST C: Key Rotation** | `C2` | Persistent cooldown skips Key #1 on next request, then auto-recovers after expiry | `SIMULATED_HTTP` | **PASS** | Skipped Key #1 while cooling; `recoverEligibleKeys()` promoted 1 key; priority #1 resumed |
| **TEST C: Key Rotation** | `C3` | HTTP 401 → `invalid`; HTTP 429 quota → `quota_exhausted`; disabled key skipped | `SIMULATED_HTTP` | **PASS** | `gk3→invalid`, `gk1→quota_exhausted`, `gk2` served `200 OK` |
| **TEST C: Key Rotation** | `C4` | HTTP 400 malformed request fails fast WITHOUT rotating API key or tripping circuit | `SIMULATED_HTTP` | **PASS** | Returned `400 MALFORMED_AI_REQUEST` after 1 attempt; Key #1 remained `active` |
| **TEST D: Model Fallback** | `D1` | Unavailable `openai/gpt-oss-120b` verified via `/models` & 404 fallback → `openai/gpt-oss-20b` | `SIMULATED_HTTP` | **PASS** | Live verify returned `false`/`true`; runtime fell back keeping SAME healthy key; audited |
| **TEST E: Failover** | `E1` | 7-step failover: Groq outage → `OPEN` → Gemini → skip while `OPEN` → `HALF_OPEN` → `CLOSED` → Groq primary | `SIMULATED_HTTP` | **PASS** | Zero wasted Groq calls while `OPEN`; Gemini served `200`; Groq automatically resumed as primary |
| **TEST E: Failover** | `E2` | Total dual-provider outage returns controlled sanitized `503` | `SIMULATED_HTTP` | **PASS** | `HTTP 503 AI_PROVIDERS_UNAVAILABLE`, `Retry-After: 30`, zero secret leakage |
| **TEST F: Conversational** | `F1` | Continuity, working memory (`name/size/budget/city`), EN/FR auto-detect, KB injection, history, feedback, escalation, restart & clear | `SIMULATED_HTTP` | **PASS** | All memory keys & verified `6,500 FCFA` KB injected; FR detected accurately; WhatsApp handoff generated |
| **TEST F: Conversational** | `F2` | Automatic rolling conversation summarization past threshold | `SIMULATED_HTTP` | **PASS** | Summarized 2 older messages automatically when thread reached threshold |
| **TEST F: Conversational** | `F3` | `/api/v1/knowledge` retrieval + multipart document upload chunking (`.txt`) | `INTEGRATION` | **PASS** | Uploaded `silk-care-guide.txt` chunked, indexed (`parse_status=indexed`) & retrieved |
| **TEST G: Security** | `G1` | Client API key auth (`401`), scope check (`403`), cross-customer conversation isolation (`403`) | `SECURITY` | **PASS** | Missing/bad key `401`; read-only key blocked from `/chat` (`403`); snooping blocked (`403`) |
| **TEST G: Security** | `G2` | Admin auth (`401`), CSRF protection (`403`), viewer RBAC (`403`), zero key exposure | `SECURITY` | **PASS** | Plaintext & ciphertext secrets absent from `/admin/api/keys` and `/api/v1/health` |
| **TEST G: Security** | `G3` | SQL injection, XSS + CSP escaping, UUID/length validation (`422`), rate limit (`429`) | `SECURITY` | **PASS** | `ai_providers` intact after SQLi; invalid UUID & 4500-char msg `422`; CSP `frame-ancestors 'none'`; 3rd rapid req `429` |
| **TEST G: Security** | `G4` | AES-256-GCM encryption at rest, tamper rejection & log secret redaction | `SECURITY` | **PASS** | Stored as `v1:aes256gcm:...`; tampered tag threw; 0 raw keys in `storage/logs/ai-engine-*.log` |
| **TEST H: Performance** | `H1` | 20 concurrent chat requests + DB ping latency | `PERFORMANCE` | **PASS** | `20/20` succeeded in `191ms` (`p50=178ms`, `p95=187ms`, `max=188ms`, `db_ping=0ms`) — r2 re-run |
| **TEST H: Performance** | `H2` | Provider timeout handling & retry budget (`<= 4` attempts) | `SIMULATED_HTTP` | **PASS** | Groq timed out at `500ms` → failed over to Gemini in `1033ms` (`3` attempts `<= 4`) |
| **TEST H: Performance** | `H3` | Background maintenance worker + all 14 Admin Dashboard sections & API endpoints | `INTEGRATION` | **PASS** | Worker succeeded; all 14 `data-sec` panels & 13 admin API/CSV routes returned `HTTP 200` |

### Additional Startup Guard Checks
- **Database Isolation Guard (`AI_DATABASE_URL=.../app_db`):** **PASS** — refused startup with `Architectural violation: AI_DATABASE_URL must point to an independent database, NOT OSSZ business database 'app_db'.`
- **Production Encryption Key Guard (`NODE_ENV=production AI_ENCRYPTION_KEY=""`):** **PASS** — refused startup with `AI_ENCRYPTION_KEY is required in production.`
- **Module Syntax Check (`npm run check`):** **PASS** — all `32` `.mjs` modules valid.
- **Standalone Boot Smoke (r2):** **PASS** — `GET /api/v1/health` → `database.connected=true (15ms)`, `groq/primary/CLOSED`, `gemini/secondary/CLOSED`; `POST /api/v1/chat` without key → `401` with `Authorization: [REDACTED] <key>`; `GET /admin/api/keys` without session → `401`; `0` secrets in server logs.

---

## 12. Identified Defects (Found & Resolved During Phase 6)

| # | Severity | Found In | Root Cause | Resolution | Status |
|---|---|---|---|---|---|
| **DEF-01** | **High** | `F1` (after `E1`/`E2`) | `src/infrastructure/error-classifier.mjs` assigned individual key cooldowns (`15s`/`20s`) on provider-wide HTTP `500` and `502/503/504` outages, causing healthy Groq keys to remain blocked even after Groq's circuit breaker transitioned back to `CLOSED`. | Set `cooldownSeconds: 0` on provider-level `500` and `502/503/504` responses so recovery is governed by the provider circuit breaker (`500` still excludes the key inside the single failing request). Re-verified across `E1`, `E2`, and `F1`. | **FIXED** |
| **DEF-02** | **Medium** | `G3` | `POST /api/v1/chat` passed `body.message` through `sanitizeString(body.message, 4000)`, silently truncating oversized 4,500-char payloads instead of returning `HTTP 422 VALIDATION_ERROR`. | Added explicit `typeof === "string"` and `length > 4000` validation before sanitization in `src/http/api-v1-controller.mjs`. Re-verified `HTTP 422` in `G3`. | **FIXED** |
| **DEF-04** | **High** | Production install on Namecheap (Part 8) | `database/schema.postgres.sql` used `tsvector GENERATED ALWAYS AS ... STORED`, a PostgreSQL 12+ feature. The host's PostgreSQL rejected it: `ERROR 42601 syntax error at or near "("` at byte offset 19044. | Replaced the generated column with a plain `tsvector` plus a `BEFORE INSERT OR UPDATE` trigger that computes weighted ranks (`ai_kb_entries_search_vector_update`). Works on PostgreSQL ≥ 9.5 with identical retrieval behaviour; re-verified against a fresh database (18/18 tables, trigger present). | **FIXED** |
| **DEF-03** | **Medium** | r2 schema audit (Part 4 acceptance review) | `database/schema.mysql.sql` contained only `7 of 18` tables; a placeholder comment falsely stated the remaining 11 were "mirrored identically". The MySQL/MariaDB portability claim was therefore unverified. | Wrote the 11 missing tables (dialect-translated: `CHAR(36)` UUIDs, `DATETIME`, `JSON`, `TINYINT(1)`, `ENUM` for `CHECK`s), added the missing `ai_knowledge_entries.document_id` FK, installed MariaDB `10.11.19` in the sandbox and executed the file: **18/18 tables created, zero errors, column counts match PostgreSQL** (only `search_vector` → `FULLTEXT` differs, by design). | **FIXED** |

---

## 13. Outstanding Issues & Unverified Items

1. **Live External Provider Credentials (`A3`, `B2` — `NOT TESTED`):** Neither `GROQ_API_KEY` nor `GEMINI_API_KEY` is configured in this sandbox environment. Before authorizing live traffic, register valid Groq and Gemini keys in `/admin` (or run `LIVE_GROQ_API_KEY=... LIVE_GEMINI_API_KEY=... npm test`) to verify real network connectivity and live model catalog availability (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`, `gemini-2.5-flash`). Note: Groq's public model list changes periodically — confirm exact slugs using the Admin Dashboard's **Verify API** button.
2. **Preferred Stack Variance (PHP 8.4/Laravel/MySQL vs Node.js 22/PostgreSQL):** Implemented in standalone Node.js 22 ESM + PostgreSQL `ossz_ai_engine` to match the available sandbox & Namecheap Node 22/PostgreSQL environment (PHP 8.4 and Composer are not installed in either environment; Namecheap CLI PHP is 8.2.36). Portable MySQL/MariaDB DDL is provided in `database/schema.mysql.sql` and is now complete and load-verified (DEF-03). A PHP/Laravel port, if ever required, is a separate workstream requiring a PHP-8.4-capable host.
3. **PDF Document Parsing:** Uploaded `.txt`, `.md`, `.csv`, and `.json` documents are chunked and indexed with zero external dependencies. Binary `.pdf` extraction is intentionally excluded until a dedicated parser package is authorized.
4. **In-Memory Rate Limiter:** `src/infrastructure/rate-limiter.mjs` uses bounded in-memory sliding windows (ideal for single-worker deployments such as Namecheap Passenger/lsnode; multi-replica clusters should share rate-limit state in PostgreSQL or Redis).
5. **Sandbox Environment Caveat (not a product defect):** the review sandbox resets its PostgreSQL instance between sessions, dropping the `ossz_ai_engine` database. Recovery is `npm run db:setup` (~2 s, idempotent, non-destructive to `app_db`). The MySQL verification used MariaDB `10.11.19` installed purely as test tooling; no application code references it.

---

## 14. Deployment Instructions
See [`docs/DEPLOYMENT_GUIDE.md`](./DEPLOYMENT_GUIDE.md). Production deployment (Phase 8) is **held** awaiting separate authorization.

---

## 15. Final Production-Readiness Assessment

- **Architecture, Reliability, Failover, Conversational Engine, KB, Admin UI & Security:** **READY (Conditional)** — `20/20` executable automated tests pass with `0` failures and all three discovered defects resolved.
- **Live External Provider Gate:** **PENDING LIVE CREDENTIAL VERIFICATION (`A3` & `B2`)** — Must execute real Groq and Gemini key connection tests & model availability verification with production API keys before switching live storefront customers onto the engine.
- **Authorization Status:** Report accepted 2026-12-08; **Phase 7 authorized and executed** (feature-flagged, fail-open integration; storefront UI, business modules and database unchanged). **Phase 8** authorized for file staging (200/200 files verified on `~/ossz-ai-engine`); process start, `.env` and DB migration handed to the operator as manual steps. **A3/B2 remain NOT TESTED by explicit decision (credentials skipped).**

### Acceptance Criteria Checklist (Part 4 §15)

| Criterion | Status | Evidence |
|---|---|---|
| The independent AI engine operates successfully | **MET** | Standalone `node server.mjs` boot; `/api/v1/health` `200`; `npm test` green |
| Groq works as the primary provider | **MET (simulated)** | `ai_providers` seeded `groq/primary/1`; `A1`, `A2`, `E1` — **live `A3` NOT TESTED** |
| Gemini works as the secondary provider | **MET (simulated)** | `gemini/secondary/2`; `B1`, `E1`, `E2` — **live `B2` NOT TESTED** |
| Multiple API keys can be registered | **MET** | `ai_api_keys` CRUD + `C1`–`C3` (multi-key pool, per-provider separation) |
| Intelligent key rotation works | **MET** | Priority/quota/LRU selection, exclusion set, auto-recovery — `C1`, `C2` |
| Model fallback works | **MET** | `D1` (`120b` → `20b`, same key, audited) |
| Automatic provider failover works | **MET** | `E1` 7-step Groq→Gemini→Groq |
| Circuit breakers work | **MET** | `CLOSED→OPEN→HALF_OPEN→CLOSED` in `E1` |
| Automatic provider recovery works | **MET** | `E1` (Groq resumed automatically), `C2` (key cooldown expiry) |
| Conversational memory works | **MET** | `F1` working memory + follow-ups, `F2` summarization |
| English and French conversations work | **MET** | `F1` EN/FR auto-detect and mid-thread switch |
| The independent REST API works | **MET** | 11 endpoints, `G1` auth/scopes/isolation, `F3`, `H1` |
| The administration dashboard works | **MET** | `H3` — 14 sections + 13 admin endpoints `HTTP 200` |
| The knowledge base works | **MET** | `F3` retrieval + document chunking; grounding rules in `prompt-assembler.mjs` |
| Security tests have been completed | **MET** | `G1`–`G4` (auth, exposure, SQLi/XSS/validation/rate-limit, encryption at rest + log redaction) |
| The independent test report has been generated | **MET** | This document (15 mandated deliverables + implementation log below) |
| Working, independently deployable & independently testable engine | **MET (conditional)** | Deployable per `DEPLOYMENT_GUIDE.md`; testable via `npm test`; **live provider gate `A3`/`B2` open** |

---

## Appendix A — Implementation Log (Phases 1–6)

| Phase | Delivered | Verification |
|---|---|---|
| **1 — Architecture & Foundation** | Independent directory `ossz-ai-engine/`; isolated PostgreSQL DB `ossz_ai_engine` (18 tables); Clean Architecture layers (`domain/application/infrastructure/http/jobs`); `AiProviderInterface` foundation; `src/config/env.mjs` validated config; AES-256-GCM credential storage; structured JSON logging + error classes; REST API v1 foundation | `db:setup` OK; isolation guard refuses `app_db`; `npm run check` (32 modules) |
| **2 — Provider Integration** | Groq adapter (primary) + Gemini adapter (secondary); DB-configurable model priorities (`120b → 20b → qwen3.8-27b`, `gemini-2.5-flash`); normalized completion DTO; `testConnection` / `checkHealth` / `verifyModelAvailability` / `listModels` | `A1`, `A2`, `B1`, `D1` |
| **3 — Key Rotation & Failover** | Multi-key registration; persistent priority+quota-aware selection; rate-limit/quota/failure tracking; model fallback; provider failover; per-provider circuit breakers; automatic recovery; full-jitter exponential backoff with configurable 4-attempt budget | `C1`–`C4`, `D1`, `E1`, `E2`, `H2` |
| **4 — Conversational Engine** | Conversation CRUD + sessions (anonymous/authenticated/returning); persistent history; working memory; summarization; EN/FR detection; configurable instruction profiles (9 admin fields); feedback & escalation endpoints | `F1`, `F2` |
| **5 — Knowledge Base & Administration** | 10-category knowledge base; document ingestion + chunking; hybrid FTS retrieval with anti-hallucination grounding and configurable fallbacks; 14-section admin dashboard with provider/key/model/rotation/failover/conversation/usage/error/API/security management | `F3`, `H3`, `G2` |
| **6 — Independent Testing & QA** | 22-case automated suite across Tests A–H; this report; three defects found and fixed (DEF-01…DEF-03) | `20 PASS · 2 NOT TESTED · 0 FAIL` |

**Gate observed:** Phase 7 not started; OSSZ storefront/concierge not modified (tracked-file diff limited to `ossz-ai-engine/` documentation and the portable MySQL DDL).
