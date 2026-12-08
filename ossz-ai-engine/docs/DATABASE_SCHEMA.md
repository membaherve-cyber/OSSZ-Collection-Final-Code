# OSSZ Independent AI Engine — Database Schema Reference

- **Active Engine Database:** `ossz_ai_engine` (PostgreSQL 9.5+; the FTS vector is trigger-maintained, so PostgreSQL < 12 works, defined in `database/schema.postgres.sql`)
- **Portable Reference DDL:** `database/schema.mysql.sql` (MySQL 8.0+ / MariaDB 10.6+)
- **Isolation Policy:** Strictly separate from OSSZ storefront database `app_db`. Enforced at startup in `src/config/env.mjs`.

## Table Inventory (18 Tables)

| # | Table | Purpose | Key Indexes / Constraints |
|---|---|---|---|
| 1 | `ai_admin_users` | Independent dashboard users & RBAC (`super_admin`, `ai_operator`, `knowledge_editor`, `viewer`), login lockout tracking | `UNIQUE(email)` |
| 2 | `ai_client_apps` | Connected client applications (e.g. `ossz-concierge`, future apps), CORS origins, escalation config, rate limits | `UNIQUE(slug)` |
| 3 | `ai_client_api_keys` | SHA-256 hashed scoped API keys (plaintext never stored) | `UNIQUE(key_hash)`, `idx_ai_client_keys_app` |
| 4 | `ai_providers` | Registered AI providers (`groq` primary #1, `gemini` secondary #2), timeouts, retry caps & persistent circuit breaker state (`CLOSED/OPEN/HALF_OPEN`) | `UNIQUE(code)`, `idx_ai_providers_priority` |
| 5 | `ai_models` | Configurable ordered models per provider, live API verification status, cooldown `unavailable_until`, token counters | `UNIQUE(provider_id, model_identifier)` |
| 6 | `ai_api_keys` | Encrypted (`v1:aes256gcm:...`) provider API key pools, masked prefix/last4, HMAC fingerprint, status, priority, usage & rate-limit header telemetry | `UNIQUE(key_fingerprint)`, `idx_ai_api_keys_pool` |
| 7 | `ai_key_rotation_events` | Persistent log of every in-request key rotation (from/to alias, classified error, HTTP status, cooldown) | `idx_ai_key_rot_created` |
| 8 | `ai_failover_events` | Audit trail for `provider_failover`, `model_fallback`, `circuit_opened`, `circuit_half_open`, `circuit_closed`, `provider_recovered` | `idx_ai_failover_created` |
| 9 | `ai_engine_settings` | Typed key-value configuration edited from Admin Dashboard (max attempts, backoff, timeouts, memory limits, CORS, rate limits) | `PRIMARY KEY(key)` |
| 10 | `ai_instruction_profiles` | Versioned system instruction profiles per client app covering all 9 editable facets (personality, tone, length, language, business, retrieval, escalation, restrictions, formatting) | `idx_ai_instructions_active` |
| 11 | `ai_conversations` | UUID conversations supporting anonymous (`session_token_hash`) & authenticated (`external_customer_id`) visitors, language, rolling `summary`, `working_memory` JSONB, escalation metadata, TTL `expires_at`, soft-delete | `PRIMARY KEY(id UUID)`, `idx_ai_conv_session`, `idx_ai_conv_customer`, `idx_ai_conv_expires` |
| 12 | `ai_messages` | Verbatim user/assistant turns, provider/model/key used, input/output tokens, latency, finish reason, retrieved `knowledge_sources`, `is_summarized` flag | `idx_ai_msg_conv (conversation_id, id)` |
| 13 | `ai_feedback` | Message/conversation ratings (`positive`, `negative`, `1`–`5`), tags, comment, linked to provider & model | `idx_ai_feedback_conv` |
| 14 | `ai_knowledge_documents` | Metadata for uploaded `.txt`, `.md`, `.csv`, `.json` documents stored outside public webroot (`storage/uploads/`) | `idx_ai_kb_docs_app` |
| 15 | `ai_knowledge_entries` | 10-category provider-independent knowledge entries (`faq`, `business_info`, `product_info`, `service`, `policy`, `delivery`, `payment`, `support`, `structured_entry`, `document`) with `structured_data` JSONB, schedule dates & generated `tsvector` | `GIN(search_vector)`, `idx_ai_kb_entries_filter` |
| 16 | `ai_knowledge_fallbacks` | Per-client, per-intent, per-locale configurable fallback responses when reliable knowledge is missing | `UNIQUE(client_app_id, intent_key, locale)` |
| 17 | `ai_request_logs` | Per-attempt telemetry (request_id, provider, model, key alias, success, HTTP status, error_class, redacted error_message, tokens, latency_ms, failover_from) | `idx_ai_req_logs_created`, `idx_ai_req_logs_provider`, `idx_ai_req_logs_reqid` |
| 18 | `ai_audit_logs` | Immutable security & administrative audit log (actor, action, resource, IP, JSON detail) | `idx_ai_audit_created`, `idx_ai_audit_action` |

## Encryption & Retention Notes

- **API Key Encryption:** `ai_api_keys.encrypted_secret` uses **AES-256-GCM** with a fresh 96-bit random IV and 128-bit authentication tag (`v1:aes256gcm:<iv>:<tag>:<ciphertext>`). Tampering immediately throws a decryption error.
- **Duplicate Prevention:** `ai_api_keys.key_fingerprint` stores an `HMAC-SHA256(AI_ENCRYPTION_KEY, plaintext)` digest.
- **Client API Keys:** `ai_client_api_keys.key_hash` stores `SHA-256(token)`. Plaintext keys are generated once and never retrievable afterward.
- **Admin Passwords:** `ai_admin_users.password_hash` stores `scrypt` (`64`-byte derived key + `16`-byte random salt) verified with `crypto.timingSafeEqual`.
- **Retention:** `src/jobs/worker.mjs` marks inactive conversations past `expires_at` as `expired`, hard-deletes soft-deleted threads after 30 days and expired threads after 60 days, and purges `ai_request_logs` older than `log_retention_days` (default 90).
