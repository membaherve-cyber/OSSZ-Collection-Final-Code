-- =============================================================================
-- OSSZ Independent AI Engine — PostgreSQL Schema (18 Tables)
-- Dedicated database: ossz_ai_engine (completely isolated from OSSZ app_db)
-- =============================================================================

-- 1. Admin Users (independent RBAC for AI Administration Dashboard)
CREATE TABLE IF NOT EXISTS ai_admin_users (
    id              SERIAL PRIMARY KEY,
    email           VARCHAR(190) NOT NULL UNIQUE,
    full_name       VARCHAR(160) NOT NULL,
    password_hash   TEXT NOT NULL,
    role            VARCHAR(32) NOT NULL DEFAULT 'viewer'
                    CHECK (role IN ('super_admin', 'ai_operator', 'knowledge_editor', 'viewer')),
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    failed_logins   INTEGER NOT NULL DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Connected Client Applications (multi-tenant API-first support)
CREATE TABLE IF NOT EXISTS ai_client_apps (
    id                  SERIAL PRIMARY KEY,
    slug                VARCHAR(80) NOT NULL UNIQUE,
    name                VARCHAR(160) NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    allowed_origins     JSONB NOT NULL DEFAULT '[]'::jsonb,
    rate_limit_per_min  INTEGER NOT NULL DEFAULT 120,
    default_locale      VARCHAR(10) NOT NULL DEFAULT 'en',
    escalation_config   JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Scoped Client API Keys (SHA-256 hashed; plaintext shown only once on creation)
CREATE TABLE IF NOT EXISTS ai_client_api_keys (
    id              SERIAL PRIMARY KEY,
    client_app_id   INTEGER NOT NULL REFERENCES ai_client_apps(id) ON DELETE CASCADE,
    label           VARCHAR(120) NOT NULL,
    key_prefix      VARCHAR(24) NOT NULL,
    key_last4       VARCHAR(8) NOT NULL,
    key_hash        VARCHAR(128) NOT NULL UNIQUE,
    scopes          JSONB NOT NULL DEFAULT '["chat:write","conversations:read","feedback:write","escalate:write","knowledge:read"]'::jsonb,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    last_used_at    TIMESTAMPTZ,
    expires_at      TIMESTAMPTZ,
    created_by      INTEGER REFERENCES ai_admin_users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_client_keys_app ON ai_client_api_keys(client_app_id, is_active);

-- 4. AI Providers (Strict Priority: 1 = groq [primary], 2 = gemini [secondary])
CREATE TABLE IF NOT EXISTS ai_providers (
    id                          SERIAL PRIMARY KEY,
    code                        VARCHAR(40) NOT NULL UNIQUE,
    name                        VARCHAR(120) NOT NULL,
    role                        VARCHAR(20) NOT NULL DEFAULT 'secondary'
                                CHECK (role IN ('primary', 'secondary', 'standby')),
    priority                    INTEGER NOT NULL DEFAULT 10,
    base_url                    TEXT NOT NULL,
    timeout_ms                  INTEGER NOT NULL DEFAULT 20000,
    max_retries                 INTEGER NOT NULL DEFAULT 2,
    supports_streaming          BOOLEAN NOT NULL DEFAULT TRUE,
    is_enabled                  BOOLEAN NOT NULL DEFAULT TRUE,
    circuit_state               VARCHAR(16) NOT NULL DEFAULT 'CLOSED'
                                CHECK (circuit_state IN ('CLOSED', 'OPEN', 'HALF_OPEN')),
    failure_threshold           INTEGER NOT NULL DEFAULT 5,
    failure_window_seconds      INTEGER NOT NULL DEFAULT 60,
    cooldown_seconds            INTEGER NOT NULL DEFAULT 60,
    half_open_success_threshold INTEGER NOT NULL DEFAULT 2,
    consecutive_failures        INTEGER NOT NULL DEFAULT 0,
    half_open_successes         INTEGER NOT NULL DEFAULT 0,
    window_failures             INTEGER NOT NULL DEFAULT 0,
    window_started_at           TIMESTAMPTZ,
    circuit_opened_at           TIMESTAMPTZ,
    circuit_cooldown_until      TIMESTAMPTZ,
    half_open_probe_leased_until TIMESTAMPTZ,
    last_health_status          VARCHAR(24) NOT NULL DEFAULT 'unknown'
                                CHECK (last_health_status IN ('healthy', 'degraded', 'unavailable', 'unknown')),
    last_latency_ms             INTEGER,
    last_checked_at             TIMESTAMPTZ,
    last_success_at             TIMESTAMPTZ,
    last_failure_at             TIMESTAMPTZ,
    last_error_summary          TEXT NOT NULL DEFAULT '',
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_providers_priority ON ai_providers(is_enabled, priority);

-- 5. Configurable AI Models (never hardcoded; verified via provider API before activation)
CREATE TABLE IF NOT EXISTS ai_models (
    id                      SERIAL PRIMARY KEY,
    provider_id             INTEGER NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
    model_identifier        VARCHAR(160) NOT NULL,
    display_name            VARCHAR(160) NOT NULL,
    priority                INTEGER NOT NULL DEFAULT 10,
    max_context_tokens      INTEGER NOT NULL DEFAULT 32768,
    max_output_tokens       INTEGER NOT NULL DEFAULT 1024,
    default_temperature     NUMERIC(3, 2) NOT NULL DEFAULT 0.40,
    supports_streaming      BOOLEAN NOT NULL DEFAULT TRUE,
    use_for_summarization   BOOLEAN NOT NULL DEFAULT FALSE,
    is_enabled              BOOLEAN NOT NULL DEFAULT TRUE,
    availability_status     VARCHAR(24) NOT NULL DEFAULT 'unverified'
                            CHECK (availability_status IN ('verified', 'unavailable', 'unverified')),
    last_verified_at        TIMESTAMPTZ,
    last_unavailable_at     TIMESTAMPTZ,
    unavailable_until       TIMESTAMPTZ,
    last_error              TEXT NOT NULL DEFAULT '',
    total_requests          INTEGER NOT NULL DEFAULT 0,
    total_input_tokens      BIGINT NOT NULL DEFAULT 0,
    total_output_tokens     BIGINT NOT NULL DEFAULT 0,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (provider_id, model_identifier)
);
CREATE INDEX IF NOT EXISTS idx_ai_models_priority ON ai_models(provider_id, is_enabled, priority);

-- 6. Encrypted Provider API Key Pools (separate pools for Groq & Gemini)
CREATE TABLE IF NOT EXISTS ai_api_keys (
    id                      SERIAL PRIMARY KEY,
    provider_id             INTEGER NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
    label                   VARCHAR(120) NOT NULL,
    encrypted_secret        TEXT NOT NULL,
    key_prefix              VARCHAR(16) NOT NULL,
    key_last4               VARCHAR(8) NOT NULL,
    key_fingerprint         VARCHAR(128) NOT NULL UNIQUE,
    status                  VARCHAR(24) NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active', 'cooldown', 'quota_exhausted', 'invalid', 'disabled')),
    priority                INTEGER NOT NULL DEFAULT 10,
    is_enabled              BOOLEAN NOT NULL DEFAULT TRUE,
    cooldown_until          TIMESTAMPTZ,
    quota_reset_at          TIMESTAMPTZ,
    consecutive_failures    INTEGER NOT NULL DEFAULT 0,
    success_count           INTEGER NOT NULL DEFAULT 0,
    failure_count           INTEGER NOT NULL DEFAULT 0,
    rate_limit_count        INTEGER NOT NULL DEFAULT 0,
    quota_exhausted_count   INTEGER NOT NULL DEFAULT 0,
    tokens_used_total       BIGINT NOT NULL DEFAULT 0,
    remaining_requests      INTEGER,
    remaining_tokens        INTEGER,
    provider_usage_meta     JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_used_at            TIMESTAMPTZ,
    last_success_at         TIMESTAMPTZ,
    last_failure_at         TIMESTAMPTZ,
    last_tested_at          TIMESTAMPTZ,
    last_test_ok            BOOLEAN,
    last_error_code         INTEGER,
    last_error_class        VARCHAR(40) NOT NULL DEFAULT '',
    last_error_message      TEXT NOT NULL DEFAULT '',
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_api_keys_pool ON ai_api_keys(provider_id, is_enabled, status, priority);

-- 7. Key Rotation & Selection Events Log
CREATE TABLE IF NOT EXISTS ai_key_rotation_events (
    id              SERIAL PRIMARY KEY,
    request_id      VARCHAR(64) NOT NULL,
    provider_code   VARCHAR(40) NOT NULL,
    from_key_id     INTEGER REFERENCES ai_api_keys(id) ON DELETE SET NULL,
    from_key_label  VARCHAR(120) NOT NULL DEFAULT '',
    to_key_id       INTEGER REFERENCES ai_api_keys(id) ON DELETE SET NULL,
    to_key_label    VARCHAR(120) NOT NULL DEFAULT '',
    reason_class    VARCHAR(40) NOT NULL,
    http_status     INTEGER,
    cooldown_sec    INTEGER,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_key_rot_created ON ai_key_rotation_events(created_at DESC);

-- 8. Provider Failover & Circuit Breaker Audit Events
CREATE TABLE IF NOT EXISTS ai_failover_events (
    id                      SERIAL PRIMARY KEY,
    request_id              VARCHAR(64) NOT NULL,
    event_type              VARCHAR(32) NOT NULL
                            CHECK (event_type IN ('provider_failover', 'model_fallback', 'circuit_opened', 'circuit_half_open', 'circuit_closed', 'provider_recovered')),
    from_provider           VARCHAR(40) NOT NULL DEFAULT '',
    from_model              VARCHAR(160) NOT NULL DEFAULT '',
    to_provider             VARCHAR(40) NOT NULL DEFAULT '',
    to_model                VARCHAR(160) NOT NULL DEFAULT '',
    trigger_error_class     VARCHAR(40) NOT NULL DEFAULT '',
    http_status             INTEGER,
    key_alias               VARCHAR(120) NOT NULL DEFAULT '',
    circuit_state_before    VARCHAR(16) NOT NULL DEFAULT '',
    circuit_state_after     VARCHAR(16) NOT NULL DEFAULT '',
    latency_ms              INTEGER,
    detail                  TEXT NOT NULL DEFAULT '',
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_failover_created ON ai_failover_events(created_at DESC);

-- 9. Engine Settings (key-value config editable from Admin Dashboard)
CREATE TABLE IF NOT EXISTS ai_engine_settings (
    key         VARCHAR(100) PRIMARY KEY,
    value       TEXT NOT NULL,
    value_type  VARCHAR(16) NOT NULL DEFAULT 'string'
                CHECK (value_type IN ('string', 'integer', 'float', 'boolean', 'json')),
    description TEXT NOT NULL DEFAULT '',
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. Configurable System Instruction Profiles (versioned, zero business hardcoding)
CREATE TABLE IF NOT EXISTS ai_instruction_profiles (
    id                              SERIAL PRIMARY KEY,
    client_app_id                   INTEGER NOT NULL REFERENCES ai_client_apps(id) ON DELETE CASCADE,
    name                            VARCHAR(140) NOT NULL,
    version                         INTEGER NOT NULL DEFAULT 1,
    is_active                       BOOLEAN NOT NULL DEFAULT FALSE,
    personality                     TEXT NOT NULL DEFAULT '',
    tone                            TEXT NOT NULL DEFAULT '',
    response_length                 VARCHAR(24) NOT NULL DEFAULT 'balanced'
                                    CHECK (response_length IN ('concise', 'balanced', 'detailed')),
    max_response_tokens             INTEGER NOT NULL DEFAULT 600,
    language_behaviour              TEXT NOT NULL DEFAULT '',
    business_instructions           TEXT NOT NULL DEFAULT '',
    knowledge_retrieval_behaviour   TEXT NOT NULL DEFAULT '',
    escalation_rules                TEXT NOT NULL DEFAULT '',
    restricted_topics               TEXT NOT NULL DEFAULT '',
    response_formatting             TEXT NOT NULL DEFAULT '',
    updated_by                      INTEGER REFERENCES ai_admin_users(id) ON DELETE SET NULL,
    created_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_instructions_active ON ai_instruction_profiles(client_app_id, is_active);

-- 11. Conversations & Visitor Sessions
CREATE TABLE IF NOT EXISTS ai_conversations (
    id                      UUID PRIMARY KEY,
    client_app_id           INTEGER NOT NULL REFERENCES ai_client_apps(id) ON DELETE CASCADE,
    session_token_hash      VARCHAR(128) NOT NULL DEFAULT '',
    external_customer_id    VARCHAR(120) NOT NULL DEFAULT '',
    visitor_type            VARCHAR(20) NOT NULL DEFAULT 'anonymous'
                            CHECK (visitor_type IN ('anonymous', 'authenticated')),
    visitor_metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    title                   VARCHAR(200) NOT NULL DEFAULT '',
    language                VARCHAR(10) NOT NULL DEFAULT 'en',
    preferred_language      VARCHAR(10),
    status                  VARCHAR(20) NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active', 'restarted', 'escalated', 'closed', 'expired', 'deleted')),
    summary                 TEXT NOT NULL DEFAULT '',
    summary_message_count   INTEGER NOT NULL DEFAULT 0,
    working_memory          JSONB NOT NULL DEFAULT '{}'::jsonb,
    message_count           INTEGER NOT NULL DEFAULT 0,
    last_provider           VARCHAR(40) NOT NULL DEFAULT '',
    last_model              VARCHAR(160) NOT NULL DEFAULT '',
    escalated_at            TIMESTAMPTZ,
    escalation_reason       TEXT NOT NULL DEFAULT '',
    escalation_summary      TEXT NOT NULL DEFAULT '',
    parent_conversation_id  UUID REFERENCES ai_conversations(id) ON DELETE SET NULL,
    last_message_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at              TIMESTAMPTZ NOT NULL,
    deleted_at              TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_conv_session ON ai_conversations(client_app_id, session_token_hash, status);
CREATE INDEX IF NOT EXISTS idx_ai_conv_customer ON ai_conversations(client_app_id, external_customer_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_conv_expires ON ai_conversations(expires_at, status);

-- 12. Conversation Messages
CREATE TABLE IF NOT EXISTS ai_messages (
    id                  SERIAL PRIMARY KEY,
    conversation_id     UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    request_id          VARCHAR(64) NOT NULL DEFAULT '',
    role                VARCHAR(16) NOT NULL CHECK (role IN ('system', 'user', 'assistant')),
    content             TEXT NOT NULL,
    language            VARCHAR(10) NOT NULL DEFAULT 'en',
    provider_code       VARCHAR(40) NOT NULL DEFAULT '',
    model_identifier    VARCHAR(160) NOT NULL DEFAULT '',
    api_key_id          INTEGER REFERENCES ai_api_keys(id) ON DELETE SET NULL,
    input_tokens        INTEGER NOT NULL DEFAULT 0,
    output_tokens       INTEGER NOT NULL DEFAULT 0,
    latency_ms          INTEGER NOT NULL DEFAULT 0,
    finish_reason       VARCHAR(40) NOT NULL DEFAULT '',
    knowledge_sources   JSONB NOT NULL DEFAULT '[]'::jsonb,
    failover_used       BOOLEAN NOT NULL DEFAULT FALSE,
    is_fallback_reply   BOOLEAN NOT NULL DEFAULT FALSE,
    is_summarized       BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_msg_conv ON ai_messages(conversation_id, id);

-- 13. Conversation & Message Feedback
CREATE TABLE IF NOT EXISTS ai_feedback (
    id                  SERIAL PRIMARY KEY,
    conversation_id     UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    message_id          INTEGER REFERENCES ai_messages(id) ON DELETE SET NULL,
    rating              VARCHAR(16) NOT NULL CHECK (rating IN ('positive', 'negative', '1', '2', '3', '4', '5')),
    tags                JSONB NOT NULL DEFAULT '[]'::jsonb,
    comment             TEXT NOT NULL DEFAULT '',
    provider_code       VARCHAR(40) NOT NULL DEFAULT '',
    model_identifier    VARCHAR(160) NOT NULL DEFAULT '',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_feedback_conv ON ai_feedback(conversation_id);

-- 14. Knowledge Base Documents (uploaded files outside public webroot)
CREATE TABLE IF NOT EXISTS ai_knowledge_documents (
    id              SERIAL PRIMARY KEY,
    client_app_id   INTEGER NOT NULL REFERENCES ai_client_apps(id) ON DELETE CASCADE,
    category_slug   VARCHAR(40) NOT NULL DEFAULT 'document',
    original_name   VARCHAR(220) NOT NULL,
    stored_path     TEXT NOT NULL DEFAULT '',
    mime_type       VARCHAR(120) NOT NULL DEFAULT 'text/plain',
    file_size       INTEGER NOT NULL DEFAULT 0,
    sha256_hash     VARCHAR(64) NOT NULL,
    locale          VARCHAR(10) NOT NULL DEFAULT 'both',
    parse_status    VARCHAR(20) NOT NULL DEFAULT 'pending'
                    CHECK (parse_status IN ('pending', 'indexed', 'failed')),
    chunk_count     INTEGER NOT NULL DEFAULT 0,
    error_message   TEXT NOT NULL DEFAULT '',
    uploaded_by     INTEGER REFERENCES ai_admin_users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_kb_docs_app ON ai_knowledge_documents(client_app_id, parse_status);

-- 15. Knowledge Base Entries (10 categories, provider-independent, PostgreSQL FTS)
CREATE TABLE IF NOT EXISTS ai_knowledge_entries (
    id              SERIAL PRIMARY KEY,
    client_app_id   INTEGER NOT NULL REFERENCES ai_client_apps(id) ON DELETE CASCADE,
    document_id     INTEGER REFERENCES ai_knowledge_documents(id) ON DELETE CASCADE,
    category_slug   VARCHAR(40) NOT NULL
                    CHECK (category_slug IN (
                        'faq', 'business_info', 'product_info', 'service',
                        'policy', 'delivery', 'payment', 'support',
                        'structured_entry', 'document'
                    )),
    title           VARCHAR(220) NOT NULL,
    slug            VARCHAR(180) NOT NULL DEFAULT '',
    locale          VARCHAR(10) NOT NULL DEFAULT 'both'
                    CHECK (locale IN ('en', 'fr', 'both')),
    summary         TEXT NOT NULL DEFAULT '',
    content         TEXT NOT NULL,
    structured_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    tags            TEXT NOT NULL DEFAULT '',
    source_type     VARCHAR(24) NOT NULL DEFAULT 'manual'
                    CHECK (source_type IN ('manual', 'document', 'api_sync')),
    source_ref      VARCHAR(200) NOT NULL DEFAULT '',
    priority_weight INTEGER NOT NULL DEFAULT 10,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    effective_from  TIMESTAMPTZ,
    effective_until TIMESTAMPTZ,
    search_vector   tsvector,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Trigger-maintained full-text vector (works on PostgreSQL < 12, where
-- GENERATED ... STORED columns do not exist).
CREATE OR REPLACE FUNCTION ai_kb_entries_search_vector_update()
RETURNS trigger AS $$
BEGIN
    NEW.search_vector :=
        setweight(to_tsvector('simple', coalesce(NEW.title, '')), 'A') ||
        setweight(to_tsvector('simple', coalesce(NEW.tags, '')), 'A') ||
        setweight(to_tsvector('simple', coalesce(NEW.summary, '')), 'B') ||
        setweight(to_tsvector('simple', coalesce(NEW.content, '')), 'C');
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ai_kb_entries_search_vector ON ai_knowledge_entries;
CREATE TRIGGER trg_ai_kb_entries_search_vector
    BEFORE INSERT OR UPDATE ON ai_knowledge_entries
    FOR EACH ROW EXECUTE PROCEDURE ai_kb_entries_search_vector_update();

CREATE INDEX IF NOT EXISTS idx_ai_kb_entries_fts ON ai_knowledge_entries USING GIN (search_vector);
CREATE INDEX IF NOT EXISTS idx_ai_kb_entries_filter ON ai_knowledge_entries(client_app_id, category_slug, locale, is_active);

-- 16. Knowledge Fallback Responses & Unanswered Gaps
CREATE TABLE IF NOT EXISTS ai_knowledge_fallbacks (
    id                  SERIAL PRIMARY KEY,
    client_app_id       INTEGER NOT NULL REFERENCES ai_client_apps(id) ON DELETE CASCADE,
    intent_key          VARCHAR(60) NOT NULL DEFAULT 'default',
    locale              VARCHAR(10) NOT NULL DEFAULT 'en',
    message             TEXT NOT NULL,
    suggest_escalation  BOOLEAN NOT NULL DEFAULT TRUE,
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (client_app_id, intent_key, locale)
);

-- 17. Request Usage & Error Logs (redacted, full telemetry)
CREATE TABLE IF NOT EXISTS ai_request_logs (
    id                  SERIAL PRIMARY KEY,
    request_id          VARCHAR(64) NOT NULL,
    client_app_id       INTEGER REFERENCES ai_client_apps(id) ON DELETE SET NULL,
    conversation_id     UUID REFERENCES ai_conversations(id) ON DELETE SET NULL,
    endpoint            VARCHAR(120) NOT NULL,
    provider_code       VARCHAR(40) NOT NULL DEFAULT '',
    model_identifier    VARCHAR(160) NOT NULL DEFAULT '',
    api_key_id          INTEGER REFERENCES ai_api_keys(id) ON DELETE SET NULL,
    api_key_alias       VARCHAR(120) NOT NULL DEFAULT '',
    attempt_number      INTEGER NOT NULL DEFAULT 1,
    success             BOOLEAN NOT NULL DEFAULT FALSE,
    http_status         INTEGER,
    error_class         VARCHAR(40) NOT NULL DEFAULT '',
    error_message       TEXT NOT NULL DEFAULT '',
    input_tokens        INTEGER NOT NULL DEFAULT 0,
    output_tokens       INTEGER NOT NULL DEFAULT 0,
    latency_ms          INTEGER NOT NULL DEFAULT 0,
    failover_from       VARCHAR(40) NOT NULL DEFAULT '',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_req_logs_created ON ai_request_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_req_logs_provider ON ai_request_logs(provider_code, success, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_req_logs_reqid ON ai_request_logs(request_id);

-- 18. Security & Administrative Audit Logs
CREATE TABLE IF NOT EXISTS ai_audit_logs (
    id              SERIAL PRIMARY KEY,
    request_id      VARCHAR(64) NOT NULL DEFAULT '',
    actor_type      VARCHAR(24) NOT NULL DEFAULT 'admin'
                    CHECK (actor_type IN ('admin', 'client_api', 'system', 'anonymous')),
    actor_id        VARCHAR(120) NOT NULL DEFAULT '',
    actor_label     VARCHAR(190) NOT NULL DEFAULT '',
    action          VARCHAR(100) NOT NULL,
    resource_type   VARCHAR(60) NOT NULL DEFAULT '',
    resource_id     VARCHAR(100) NOT NULL DEFAULT '',
    ip_address      VARCHAR(64) NOT NULL DEFAULT '',
    detail          JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_audit_created ON ai_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_audit_action ON ai_audit_logs(action, created_at DESC);
