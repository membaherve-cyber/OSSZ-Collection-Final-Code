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

-- Mirrors ai_conversations, ai_messages, ai_feedback, ai_instruction_profiles,
-- ai_key_rotation_events, ai_failover_events, ai_engine_settings,
-- ai_knowledge_documents, ai_knowledge_fallbacks, ai_request_logs, and ai_audit_logs
-- identically to database/schema.postgres.sql using CHAR(36) UUID primary keys.
