-- =============================================================================
-- OSSZ Independent AI Engine — Reference MySQL 8.0+ / MariaDB 10.6+ Schema
-- Provided for portable deployment on MySQL/MariaDB hosts alongside the active
-- PostgreSQL schema (database/schema.postgres.sql).
-- =============================================================================

CREATE DATABASE IF NOT EXISTS ossz_ai_engine
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE ossz_ai_engine;

CREATE TABLE IF NOT EXISTS ai_admin_users (
    id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    email           VARCHAR(190) NOT NULL UNIQUE,
    full_name       VARCHAR(160) NOT NULL,
    password_hash   TEXT NOT NULL,
    role            ENUM('super_admin', 'ai_operator', 'knowledge_editor', 'viewer') NOT NULL DEFAULT 'viewer',
    is_active       TINYINT(1) NOT NULL DEFAULT 1,
    failed_logins   INT NOT NULL DEFAULT 0,
    locked_until    DATETIME NULL,
    last_login_at   DATETIME NULL,
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS ai_client_apps (
    id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    slug                VARCHAR(80) NOT NULL UNIQUE,
    name                VARCHAR(160) NOT NULL,
    description         TEXT NOT NULL,
    allowed_origins     JSON NOT NULL,
    rate_limit_per_min  INT NOT NULL DEFAULT 120,
    default_locale      VARCHAR(10) NOT NULL DEFAULT 'en',
    escalation_config   JSON NOT NULL,
    is_active           TINYINT(1) NOT NULL DEFAULT 1,
    created_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS ai_client_api_keys (
    id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    client_app_id   INT UNSIGNED NOT NULL,
    label           VARCHAR(120) NOT NULL,
    key_prefix      VARCHAR(24) NOT NULL,
    key_last4       VARCHAR(8) NOT NULL,
    key_hash        VARCHAR(128) NOT NULL UNIQUE,
    scopes          JSON NOT NULL,
    is_active       TINYINT(1) NOT NULL DEFAULT 1,
    last_used_at    DATETIME NULL,
    expires_at      DATETIME NULL,
    created_by      INT UNSIGNED NULL,
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (client_app_id) REFERENCES ai_client_apps(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES ai_admin_users(id) ON DELETE SET NULL,
    INDEX idx_client_keys_app (client_app_id, is_active)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS ai_providers (
    id                              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    code                            VARCHAR(40) NOT NULL UNIQUE,
    name                            VARCHAR(120) NOT NULL,
    role                            ENUM('primary', 'secondary', 'standby') NOT NULL DEFAULT 'secondary',
    priority                        INT NOT NULL DEFAULT 10,
    base_url                        VARCHAR(512) NOT NULL,
    timeout_ms                      INT NOT NULL DEFAULT 20000,
    max_retries                     INT NOT NULL DEFAULT 2,
    supports_streaming              TINYINT(1) NOT NULL DEFAULT 1,
    is_enabled                      TINYINT(1) NOT NULL DEFAULT 1,
    circuit_state                   ENUM('CLOSED', 'OPEN', 'HALF_OPEN') NOT NULL DEFAULT 'CLOSED',
    failure_threshold               INT NOT NULL DEFAULT 5,
    failure_window_seconds          INT NOT NULL DEFAULT 60,
    cooldown_seconds                INT NOT NULL DEFAULT 60,
    half_open_success_threshold     INT NOT NULL DEFAULT 2,
    consecutive_failures            INT NOT NULL DEFAULT 0,
    half_open_successes             INT NOT NULL DEFAULT 0,
    window_failures                 INT NOT NULL DEFAULT 0,
    window_started_at               DATETIME NULL,
    circuit_opened_at               DATETIME NULL,
    circuit_cooldown_until          DATETIME NULL,
    half_open_probe_leased_until    DATETIME NULL,
    last_health_status              ENUM('healthy', 'degraded', 'unavailable', 'unknown') NOT NULL DEFAULT 'unknown',
    last_latency_ms                 INT NULL,
    last_checked_at                 DATETIME NULL,
    last_success_at                 DATETIME NULL,
    last_failure_at                 DATETIME NULL,
    last_error_summary              TEXT NULL,
    created_at                      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_providers_priority (is_enabled, priority)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS ai_models (
    id                      INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    provider_id             INT UNSIGNED NOT NULL,
    model_identifier        VARCHAR(160) NOT NULL,
    display_name            VARCHAR(160) NOT NULL,
    priority                INT NOT NULL DEFAULT 10,
    max_context_tokens      INT NOT NULL DEFAULT 32768,
    max_output_tokens       INT NOT NULL DEFAULT 1024,
    default_temperature     DECIMAL(3,2) NOT NULL DEFAULT 0.40,
    supports_streaming      TINYINT(1) NOT NULL DEFAULT 1,
    use_for_summarization   TINYINT(1) NOT NULL DEFAULT 0,
    is_enabled              TINYINT(1) NOT NULL DEFAULT 1,
    availability_status     ENUM('verified', 'unavailable', 'unverified') NOT NULL DEFAULT 'unverified',
    last_verified_at        DATETIME NULL,
    last_unavailable_at     DATETIME NULL,
    unavailable_until       DATETIME NULL,
    last_error              TEXT NULL,
    total_requests          INT NOT NULL DEFAULT 0,
    total_input_tokens      BIGINT NOT NULL DEFAULT 0,
    total_output_tokens     BIGINT NOT NULL DEFAULT 0,
    created_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_provider_model (provider_id, model_identifier),
    FOREIGN KEY (provider_id) REFERENCES ai_providers(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS ai_api_keys (
    id                      INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    provider_id             INT UNSIGNED NOT NULL,
    label                   VARCHAR(120) NOT NULL,
    encrypted_secret        TEXT NOT NULL,
    key_prefix              VARCHAR(16) NOT NULL,
    key_last4               VARCHAR(8) NOT NULL,
    key_fingerprint         VARCHAR(128) NOT NULL UNIQUE,
    status                  ENUM('active', 'cooldown', 'quota_exhausted', 'invalid', 'disabled') NOT NULL DEFAULT 'active',
    priority                INT NOT NULL DEFAULT 10,
    is_enabled              TINYINT(1) NOT NULL DEFAULT 1,
    cooldown_until          DATETIME NULL,
    quota_reset_at          DATETIME NULL,
    consecutive_failures    INT NOT NULL DEFAULT 0,
    success_count           INT NOT NULL DEFAULT 0,
    failure_count           INT NOT NULL DEFAULT 0,
    rate_limit_count        INT NOT NULL DEFAULT 0,
    quota_exhausted_count   INT NOT NULL DEFAULT 0,
    tokens_used_total       BIGINT NOT NULL DEFAULT 0,
    remaining_requests      INT NULL,
    remaining_tokens        INT NULL,
    provider_usage_meta     JSON NULL,
    last_used_at            DATETIME NULL,
    last_success_at         DATETIME NULL,
    last_failure_at         DATETIME NULL,
    last_tested_at          DATETIME NULL,
    last_test_ok            TINYINT(1) NULL,
    last_error_code         INT NULL,
    last_error_class        VARCHAR(40) NOT NULL DEFAULT '',
    last_error_message      TEXT NULL,
    created_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (provider_id) REFERENCES ai_providers(id) ON DELETE CASCADE,
    INDEX idx_api_keys_pool (provider_id, is_enabled, status, priority)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS ai_knowledge_entries (
    id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    client_app_id   INT UNSIGNED NOT NULL,
    document_id     INT UNSIGNED NULL,
    category_slug   ENUM('faq','business_info','product_info','service','policy','delivery','payment','support','structured_entry','document') NOT NULL,
    title           VARCHAR(220) NOT NULL,
    slug            VARCHAR(180) NOT NULL DEFAULT '',
    locale          ENUM('en','fr','both') NOT NULL DEFAULT 'both',
    summary         TEXT NULL,
    content         LONGTEXT NOT NULL,
    structured_data JSON NULL,
    tags            VARCHAR(500) NOT NULL DEFAULT '',
    source_type     ENUM('manual','document','api_sync') NOT NULL DEFAULT 'manual',
    source_ref      VARCHAR(200) NOT NULL DEFAULT '',
    priority_weight INT NOT NULL DEFAULT 10,
    is_active       TINYINT(1) NOT NULL DEFAULT 1,
    effective_from  DATETIME NULL,
    effective_until DATETIME NULL,
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FULLTEXT KEY ft_kb_search (title, tags, content),
    FOREIGN KEY (client_app_id) REFERENCES ai_client_apps(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- =============================================================================
-- Section B — tables 8–18, mirroring database/schema.postgres.sql exactly.
--
-- Dialect translations applied throughout:
--   UUID          -> CHAR(36)
--   TIMESTAMPTZ   -> DATETIME
--   JSONB         -> JSON
--   BOOLEAN       -> TINYINT(1)
--   CHECK (...)   -> ENUM(...)
--   SERIAL        -> INT UNSIGNED AUTO_INCREMENT
--   DESC index    -> plain index (MariaDB ignores/omits DESC sort directives)
--   TEXT/JSON columns with a non-empty DEFAULT -> nullable, because MySQL 8.0
--       and MariaDB 10.6 both reject DEFAULT on TEXT/LONGTEXT/JSON. The
--       application layer treats NULL as '' / '{}' exactly as the PostgreSQL
--       DEFAULT does, so semantics are preserved.
-- =============================================================================

-- 9. Engine Settings (key/value config editable from the Admin Dashboard)
CREATE TABLE IF NOT EXISTS ai_engine_settings (
    `key`          VARCHAR(100) NOT NULL PRIMARY KEY,
    `value`        TEXT NULL,
    value_type     ENUM('string', 'integer', 'float', 'boolean', 'json') NOT NULL DEFAULT 'string',
    description    TEXT NULL,
    updated_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 10. Configurable System Instruction Profiles (versioned, zero business hardcoding)
CREATE TABLE IF NOT EXISTS ai_instruction_profiles (
    id                              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    client_app_id                   INT UNSIGNED NOT NULL,
    name                            VARCHAR(140) NOT NULL,
    version                         INT NOT NULL DEFAULT 1,
    is_active                       TINYINT(1) NOT NULL DEFAULT 0,
    personality                     TEXT NULL,
    tone                            TEXT NULL,
    response_length                 ENUM('concise', 'balanced', 'detailed') NOT NULL DEFAULT 'balanced',
    max_response_tokens             INT NOT NULL DEFAULT 600,
    language_behaviour              TEXT NULL,
    business_instructions           TEXT NULL,
    knowledge_retrieval_behaviour   TEXT NULL,
    escalation_rules                TEXT NULL,
    restricted_topics               TEXT NULL,
    response_formatting             TEXT NULL,
    updated_by                      INT UNSIGNED NULL,
    created_at                      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (client_app_id) REFERENCES ai_client_apps(id) ON DELETE CASCADE,
    FOREIGN KEY (updated_by) REFERENCES ai_admin_users(id) ON DELETE SET NULL,
    INDEX idx_ai_instructions_active (client_app_id, is_active)
) ENGINE=InnoDB;

-- 11. Conversations & Visitor Sessions
CREATE TABLE IF NOT EXISTS ai_conversations (
    id                      CHAR(36) NOT NULL PRIMARY KEY,
    client_app_id           INT UNSIGNED NOT NULL,
    session_token_hash      VARCHAR(128) NOT NULL DEFAULT '',
    external_customer_id    VARCHAR(120) NOT NULL DEFAULT '',
    visitor_type            ENUM('anonymous', 'authenticated') NOT NULL DEFAULT 'anonymous',
    visitor_metadata        JSON NULL,
    title                   VARCHAR(200) NOT NULL DEFAULT '',
    language                VARCHAR(10) NOT NULL DEFAULT 'en',
    preferred_language      VARCHAR(10) NULL,
    status                  ENUM('active', 'restarted', 'escalated', 'closed', 'expired', 'deleted') NOT NULL DEFAULT 'active',
    summary                 TEXT NULL,
    summary_message_count   INT NOT NULL DEFAULT 0,
    working_memory          JSON NULL,
    message_count           INT NOT NULL DEFAULT 0,
    last_provider           VARCHAR(40) NOT NULL DEFAULT '',
    last_model              VARCHAR(160) NOT NULL DEFAULT '',
    escalated_at            DATETIME NULL,
    escalation_reason       VARCHAR(500) NOT NULL DEFAULT '',
    escalation_summary      TEXT NULL,
    parent_conversation_id  CHAR(36) NULL,
    last_message_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at              DATETIME NOT NULL,
    deleted_at              DATETIME NULL,
    created_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (client_app_id) REFERENCES ai_client_apps(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_conversation_id) REFERENCES ai_conversations(id) ON DELETE SET NULL,
    INDEX idx_ai_conv_session (client_app_id, session_token_hash, status),
    INDEX idx_ai_conv_customer (client_app_id, external_customer_id, status),
    INDEX idx_ai_conv_expires (expires_at, status)
) ENGINE=InnoDB;

-- 12. Conversation Messages
CREATE TABLE IF NOT EXISTS ai_messages (
    id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    conversation_id     CHAR(36) NOT NULL,
    request_id          VARCHAR(64) NOT NULL DEFAULT '',
    role                ENUM('system', 'user', 'assistant') NOT NULL,
    content             LONGTEXT NOT NULL,
    language            VARCHAR(10) NOT NULL DEFAULT 'en',
    provider_code       VARCHAR(40) NOT NULL DEFAULT '',
    model_identifier    VARCHAR(160) NOT NULL DEFAULT '',
    api_key_id          INT UNSIGNED NULL,
    input_tokens        INT NOT NULL DEFAULT 0,
    output_tokens       INT NOT NULL DEFAULT 0,
    latency_ms          INT NOT NULL DEFAULT 0,
    finish_reason       VARCHAR(40) NOT NULL DEFAULT '',
    knowledge_sources   JSON NULL,
    failover_used       TINYINT(1) NOT NULL DEFAULT 0,
    is_fallback_reply   TINYINT(1) NOT NULL DEFAULT 0,
    is_summarized       TINYINT(1) NOT NULL DEFAULT 0,
    created_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (api_key_id) REFERENCES ai_api_keys(id) ON DELETE SET NULL,
    INDEX idx_ai_msg_conv (conversation_id, id)
) ENGINE=InnoDB;

-- 13. Conversation & Message Feedback
CREATE TABLE IF NOT EXISTS ai_feedback (
    id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    conversation_id     CHAR(36) NOT NULL,
    message_id          INT UNSIGNED NULL,
    rating              ENUM('positive', 'negative', '1', '2', '3', '4', '5') NOT NULL,
    tags                JSON NULL,
    comment             TEXT NULL,
    provider_code       VARCHAR(40) NOT NULL DEFAULT '',
    model_identifier    VARCHAR(160) NOT NULL DEFAULT '',
    created_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (message_id) REFERENCES ai_messages(id) ON DELETE SET NULL,
    INDEX idx_ai_feedback_conv (conversation_id)
) ENGINE=InnoDB;

-- 14. Knowledge Base Documents (uploaded files outside the public webroot)
CREATE TABLE IF NOT EXISTS ai_knowledge_documents (
    id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    client_app_id   INT UNSIGNED NOT NULL,
    category_slug   VARCHAR(40) NOT NULL DEFAULT 'document',
    original_name   VARCHAR(220) NOT NULL,
    stored_path     TEXT NULL,
    mime_type       VARCHAR(120) NOT NULL DEFAULT 'text/plain',
    file_size       INT NOT NULL DEFAULT 0,
    sha256_hash     VARCHAR(64) NOT NULL,
    locale          VARCHAR(10) NOT NULL DEFAULT 'both',
    parse_status    ENUM('pending', 'indexed', 'failed') NOT NULL DEFAULT 'pending',
    chunk_count     INT NOT NULL DEFAULT 0,
    error_message   TEXT NULL,
    uploaded_by     INT UNSIGNED NULL,
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (client_app_id) REFERENCES ai_client_apps(id) ON DELETE CASCADE,
    FOREIGN KEY (uploaded_by) REFERENCES ai_admin_users(id) ON DELETE SET NULL,
    INDEX idx_ai_kb_docs_app (client_app_id, parse_status)
) ENGINE=InnoDB;

-- 15b. Knowledge entries -> documents (FK omitted above so this file stays
--      definition-ordered; added once ai_knowledge_documents exists)
ALTER TABLE ai_knowledge_entries
    ADD CONSTRAINT fk_ai_kb_entries_document
    FOREIGN KEY (document_id) REFERENCES ai_knowledge_documents(id) ON DELETE CASCADE;

-- 16. Knowledge Fallback Responses & Unanswered Gaps
CREATE TABLE IF NOT EXISTS ai_knowledge_fallbacks (
    id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    client_app_id       INT UNSIGNED NOT NULL,
    intent_key          VARCHAR(60) NOT NULL DEFAULT 'default',
    locale              VARCHAR(10) NOT NULL DEFAULT 'en',
    message             LONGTEXT NOT NULL,
    suggest_escalation  TINYINT(1) NOT NULL DEFAULT 1,
    is_active           TINYINT(1) NOT NULL DEFAULT 1,
    updated_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_ai_kb_fallback (client_app_id, intent_key, locale),
    FOREIGN KEY (client_app_id) REFERENCES ai_client_apps(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 7. Provider API Key Rotation Events
CREATE TABLE IF NOT EXISTS ai_key_rotation_events (
    id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    request_id      VARCHAR(64) NOT NULL,
    provider_code   VARCHAR(40) NOT NULL,
    from_key_id     INT UNSIGNED NULL,
    from_key_label  VARCHAR(120) NOT NULL DEFAULT '',
    to_key_id       INT UNSIGNED NULL,
    to_key_label    VARCHAR(120) NOT NULL DEFAULT '',
    reason_class    VARCHAR(40) NOT NULL,
    http_status     INT NULL,
    cooldown_sec    INT NULL,
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (from_key_id) REFERENCES ai_api_keys(id) ON DELETE SET NULL,
    FOREIGN KEY (to_key_id) REFERENCES ai_api_keys(id) ON DELETE SET NULL,
    INDEX idx_ai_key_rot_created (created_at)
) ENGINE=InnoDB;

-- 8. Provider Failover & Circuit Breaker Audit Events
CREATE TABLE IF NOT EXISTS ai_failover_events (
    id                      INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    request_id              VARCHAR(64) NOT NULL,
    event_type              ENUM('provider_failover', 'model_fallback', 'circuit_opened', 'circuit_half_open', 'circuit_closed', 'provider_recovered') NOT NULL,
    from_provider           VARCHAR(40) NOT NULL DEFAULT '',
    from_model              VARCHAR(160) NOT NULL DEFAULT '',
    to_provider             VARCHAR(40) NOT NULL DEFAULT '',
    to_model                VARCHAR(160) NOT NULL DEFAULT '',
    trigger_error_class     VARCHAR(40) NOT NULL DEFAULT '',
    http_status             INT NULL,
    key_alias               VARCHAR(120) NOT NULL DEFAULT '',
    circuit_state_before    VARCHAR(16) NOT NULL DEFAULT '',
    circuit_state_after     VARCHAR(16) NOT NULL DEFAULT '',
    latency_ms              INT NULL,
    detail                  TEXT NULL,
    created_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_ai_failover_created (created_at)
) ENGINE=InnoDB;

-- 17. Request Usage & Error Logs (redacted, full telemetry)
CREATE TABLE IF NOT EXISTS ai_request_logs (
    id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    request_id          VARCHAR(64) NOT NULL,
    client_app_id       INT UNSIGNED NULL,
    conversation_id     CHAR(36) NULL,
    endpoint            VARCHAR(120) NOT NULL,
    provider_code       VARCHAR(40) NOT NULL DEFAULT '',
    model_identifier    VARCHAR(160) NOT NULL DEFAULT '',
    api_key_id          INT UNSIGNED NULL,
    api_key_alias       VARCHAR(120) NOT NULL DEFAULT '',
    attempt_number      INT NOT NULL DEFAULT 1,
    success             TINYINT(1) NOT NULL DEFAULT 0,
    http_status         INT NULL,
    error_class         VARCHAR(40) NOT NULL DEFAULT '',
    error_message       TEXT NULL,
    input_tokens        INT NOT NULL DEFAULT 0,
    output_tokens       INT NOT NULL DEFAULT 0,
    latency_ms          INT NOT NULL DEFAULT 0,
    failover_from       VARCHAR(40) NOT NULL DEFAULT '',
    created_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (client_app_id) REFERENCES ai_client_apps(id) ON DELETE SET NULL,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE SET NULL,
    FOREIGN KEY (api_key_id) REFERENCES ai_api_keys(id) ON DELETE SET NULL,
    INDEX idx_ai_req_logs_created (created_at),
    INDEX idx_ai_req_logs_provider (provider_code, success, created_at),
    INDEX idx_ai_req_logs_reqid (request_id)
) ENGINE=InnoDB;

-- 18. Security & Administrative Audit Logs
CREATE TABLE IF NOT EXISTS ai_audit_logs (
    id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    request_id      VARCHAR(64) NOT NULL DEFAULT '',
    actor_type      ENUM('admin', 'client_api', 'system', 'anonymous') NOT NULL DEFAULT 'admin',
    actor_id        VARCHAR(120) NOT NULL DEFAULT '',
    actor_label     VARCHAR(190) NOT NULL DEFAULT '',
    action          VARCHAR(100) NOT NULL,
    resource_type   VARCHAR(60) NOT NULL DEFAULT '',
    resource_id     VARCHAR(100) NOT NULL DEFAULT '',
    ip_address      VARCHAR(64) NOT NULL DEFAULT '',
    detail          JSON NULL,
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_ai_audit_created (created_at),
    INDEX idx_ai_audit_action (action, created_at)
) ENGINE=InnoDB;
