# OSSZ Independent AI Engine — Architecture Documentation

## 1. Overview & Separation of Concerns

The **OSSZ Independent AI Engine** (`ossz-ai-engine/`) is a standalone, API-first, multi-provider conversational AI infrastructure adapted from the GLOPROFAS architectural pattern for OSSZ Collection.

It enforces strict physical and logical isolation from the OSSZ Collection e-commerce application:

| Layer | Independent AI Engine (`ossz-ai-engine/`) | OSSZ Business Storefront (`/app/src/`) |
|---|---|---|
| **Process & Entrypoint** | `server.mjs` (default port `4100`) | Next.js `16.5.0` (`server.js`, port `3000`) |
| **Database** | Dedicated `ossz_ai_engine` (18 `ai_*` tables) | Existing `app_db` (33 e-commerce tables) |
| **Dependencies** | Isolated `ossz-ai-engine/package.json` (`pg`, `dotenv` only) | Root `package.json` |
| **Configuration** | Dedicated `ossz-ai-engine/.env` + `ai_engine_settings` | Root `.env` |
| **Coupling** | Zero imports from OSSZ business modules; exposes REST API v1 | Unmodified during Phases 1–6 (Phase 7 pending approval) |
| **Safety Guard** | `src/config/env.mjs` actively **refuses** to boot against `app_db` | Untouched |

## 2. Clean Architecture Directory Structure

```text
ossz-ai-engine/
├── server.mjs                              # Standalone HTTP server (Node/Passenger compatible)
├── database/
│   ├── schema.postgres.sql                 # Active 18-table PostgreSQL DDL + GIN FTS indexes
│   ├── schema.mysql.sql                    # Portable MySQL 8 / MariaDB 10.6 DDL reference
│   ├── migrate.mjs                         # Idempotent database creator & schema runner
│   └── seed.mjs                            # Idempotent initial configuration & starter KB seeder
├── src/
│   ├── config/env.mjs                      # Validated env config + DB isolation & secret guards
│   ├── domain/
│   │   ├── constants.mjs                   # Enums: providers, error classes, circuit states, roles
│   │   ├── contracts.mjs                   # AiProviderInterface + normalized completion DTO
│   │   └── errors.mjs                      # Typed AppHttpError & ProviderExecutionError hierarchy
│   ├── infrastructure/
│   │   ├── db.mjs                          # Dedicated pg Pool (transactions & parameterized SQL)
│   │   ├── crypto.mjs                      # AES-256-GCM encryption, scrypt, HMAC, masking, redactor
│   │   ├── logger.mjs                      # Structured JSON logger with secret scrubbing
│   │   ├── rate-limiter.mjs                # Bounded sliding-window rate limiter
│   │   ├── error-classifier.mjs            # Deterministic HTTP/network vendor error classifier
│   │   └── providers/
│   │       ├── groq-provider.mjs           # Groq Cloud REST & SSE adapter (PRIMARY)
│   │       ├── gemini-provider.mjs         # Google Gemini v1beta REST & SSE adapter (SECONDARY)
│   │       └── provider-registry.mjs       # Open/Closed adapter registry
│   ├── application/
│   │   ├── settings-service.mjs            # Typed runtime engine configuration
│   │   ├── key-rotation-service.mjs        # Priority/quota-aware persistent key pools + recovery
│   │   ├── circuit-breaker-service.mjs     # Persistent CLOSED/OPEN/HALF_OPEN + probe leases
│   │   ├── model-service.mjs               # Ordered configurable models + live API verification
│   │   ├── failover-orchestrator.mjs       # Strict GROQ -> GEMINI cascade + backoff + jitter
│   │   ├── language-detector.mjs           # Bilingual EN/FR auto-detection & explicit switches
│   │   ├── prompt-assembler.mjs            # Decoupled 9-facet instructions + memory + KB
│   │   ├── knowledge-service.mjs           # 10-category KB, doc chunking, hybrid FTS retrieval
│   │   ├── conversation-service.mjs        # Sessions, history, working memory, summarization
│   │   ├── chat-service.mjs                # End-to-end chat orchestration & normalized output
│   │   └── analytics-service.mjs           # 13 dashboard KPIs, usage, rotation/failover/audit logs
│   ├── jobs/worker.mjs                     # Periodic key recovery, circuit probes & retention purge
│   └── http/
│       ├── router.mjs                      # Zero-dep router, CORS, X-Request-Id, multipart parser
│       ├── middleware.mjs                  # Client API key auth, scopes, admin RBAC & CSRF
│       ├── api-v1-controller.mjs           # Versioned /api/v1/* endpoints
│       ├── admin-api-controller.mjs        # Admin /admin/api/* backing all 14 dashboard sections
│       └── admin-ui.mjs                    # Standalone responsive 14-section Admin SPA (/admin)
├── tests/
│   ├── mock-providers.mjs                  # Loopback TCP HTTP server simulating Groq & Gemini
│   └── run-phase6-suite.mjs                # Automated Phase 6 suite (Tests A–H)
└── docs/                                   # Architecture, DB, API, Deployment & Phase 6 report
```

## 3. Provider Hierarchy & Execution Flow

```text
Incoming POST /api/v1/chat
  │
  ▼
[Auth + Scope + IP/Client/Session Rate Limits + Validation]
  │
  ▼
[Session / Conversation Lookup + Language Detection (EN/FR) + Working Memory]
  │
  ▼
[Hybrid PostgreSQL FTS Knowledge Retrieval + Configurable 9-Facet Prompt Assembly]
  │
  ▼
[Failover Orchestrator — Max 4 Attempts (Admin Configurable)]
  ├── 1. PRIMARY: GROQ
  │     ├── Check Circuit Breaker (CLOSED / HALF_OPEN probe lease / skip if OPEN)
  │     ├── Eligible Models: openai/gpt-oss-120b → openai/gpt-oss-20b → qwen/qwen3.8-27b
  │     └── Eligible Keys: priority ASC → remaining_tokens DESC → consecutive_failures ASC
  │           ├── 401/403 (auth)   → mark key `invalid`, rotate key
  │           ├── 429 (burst)      → mark key `cooldown` (Retry-After), rotate key
  │           ├── 429 (quota)      → mark key `quota_exhausted`, rotate key
  │           ├── 404 / bad model  → mark model unavailable, keep SAME key, next model
  │           ├── 400 / 422        → FAIL FAST (never rotate key or trip circuit)
  │           └── 5xx / timeout    → trip circuit counter, backoff+jitter, failover
  │
  ├── 2. SECONDARY: GOOGLE GEMINI (Failover Only — Never Replaces Groq Permanently)
  │     ├── Audit `provider_failover` event
  │     ├── Check Gemini Circuit Breaker
  │     └── Model: gemini-2.5-flash (rotating independent Gemini key pool)
  │
  └── 3. TOTAL OUTAGE → Controlled HTTP 503 `AI_PROVIDERS_UNAVAILABLE` + Retry-After
```

### Automatic Return to Groq
When Groq's circuit breaker opens (`CLOSED → OPEN`), traffic routes immediately to Gemini with zero wasted latency against Groq. Once `circuit_cooldown_until` elapses, the next request (or background worker `src/jobs/worker.mjs`) atomically acquires a `HALF_OPEN` probe lease. After `half_open_success_threshold` consecutive successes, Groq transitions `HALF_OPEN → CLOSED`, records a `provider_recovered` audit event, and immediately resumes serving as the primary provider.

## 4. Runtime Stack Decision Note

Part 3 §10 notes *"Use the existing project environment where practical. Preferred backend architecture: PHP 8.4/8.5, Laravel where appropriate, MySQL/MariaDB."*

- This sandbox provides **Node.js `v22.23.4`** and **PostgreSQL `15.19`** (`php`, `composer`, `mysql`, and `mariadb` are not installed).
- The target Namecheap production host runs **Node.js `v22.23.5`** with Phusion Passenger / LiteSpeed `lsnode` and PostgreSQL (its CLI PHP is `8.2.36`, below `8.4/8.5`, with no `composer`).
- Implementing the engine in strict, modular **Node.js 22 ESM (`.mjs`) + dedicated PostgreSQL `ossz_ai_engine`** (with only `pg` and `dotenv` as dependencies, zero framework bloat) guarantees a genuinely runnable, testable, independently deployable application compatible with both the sandbox and Namecheap without modifying a single existing OSSZ file. A portable `database/schema.mysql.sql` schema is included should a MySQL/MariaDB deployment be desired later.
