import { ERROR_CLASSES, KEY_STATUSES } from "../domain/constants.mjs";
import { NotFoundError, ValidationError } from "../domain/errors.mjs";
import { query, queryOne } from "../infrastructure/db.mjs";
import {
  decryptSecret,
  encryptSecret,
  extractKeyMaskParts,
  fingerprintSecret,
  formatMaskedKey,
  redactSecrets,
} from "../infrastructure/crypto.mjs";
import { providerRegistry } from "../infrastructure/providers/provider-registry.mjs";

export function maskApiKeyRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    provider_id: row.provider_id,
    provider_code: row.provider_code ?? undefined,
    provider_name: row.provider_name ?? undefined,
    label: row.label,
    masked_key: formatMaskedKey(row.key_prefix, row.key_last4),
    key_prefix: row.key_prefix,
    key_last4: row.key_last4,
    status: row.status,
    priority: row.priority,
    is_enabled: Boolean(row.is_enabled),
    cooldown_until: row.cooldown_until,
    quota_reset_at: row.quota_reset_at,
    consecutive_failures: row.consecutive_failures,
    success_count: row.success_count,
    failure_count: row.failure_count,
    rate_limit_count: row.rate_limit_count,
    quota_exhausted_count: row.quota_exhausted_count,
    tokens_used_total: Number(row.tokens_used_total ?? 0),
    remaining_requests: row.remaining_requests,
    remaining_tokens: row.remaining_tokens,
    provider_usage_meta: row.provider_usage_meta ?? {},
    last_used_at: row.last_used_at,
    last_success_at: row.last_success_at,
    last_failure_at: row.last_failure_at,
    last_tested_at: row.last_tested_at,
    last_test_ok: row.last_test_ok,
    last_error_code: row.last_error_code,
    last_error_class: row.last_error_class,
    last_error_message: row.last_error_message,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Automatically reactivates cooldown & quota_exhausted keys whose recovery timestamp has passed.
 */
export async function recoverEligibleKeys(providerId = null) {
  const params = [];
  const filter = providerId ? (params.push(providerId), `AND provider_id = $1`) : "";
  const { rowCount } = await query(
    `UPDATE ai_api_keys
     SET
       status = 'active',
       cooldown_until = NULL,
       quota_reset_at = NULL,
       remaining_requests = CASE WHEN remaining_requests = 0 THEN NULL ELSE remaining_requests END,
       remaining_tokens = CASE WHEN remaining_tokens = 0 THEN NULL ELSE remaining_tokens END,
       consecutive_failures = 0,
       updated_at = NOW()
     WHERE is_enabled = TRUE
       ${filter}
       AND (
         (status = 'cooldown' AND (cooldown_until IS NULL OR cooldown_until <= NOW()))
         OR
         (status = 'quota_exhausted' AND (quota_reset_at IS NULL OR quota_reset_at <= NOW()))
       )`,
    params,
  );
  return rowCount ?? 0;
}

/**
 * Priority-aware & quota-aware persistent key selection for a provider pool.
 * Never returns a key listed in `excludedKeyIds` within the same request.
 * Returns decrypted secret ONLY for immediate internal provider adapter use.
 */
export async function selectNextEligibleKey(providerId, excludedKeyIds = new Set()) {
  await recoverEligibleKeys(providerId);

  const excludedArr = Array.from(excludedKeyIds)
    .map((n) => Math.trunc(Number(n)))
    .filter((n) => Number.isInteger(n) && n > 0);

  const row = await queryOne(
    `SELECT *
     FROM ai_api_keys
     WHERE provider_id = $1
       AND is_enabled = TRUE
       AND status = 'active'
       AND (remaining_requests IS NULL OR remaining_requests > 0)
       ${excludedArr.length > 0 ? "AND NOT (id = ANY($2::int[]))" : ""}
     ORDER BY
       priority ASC,
       CASE WHEN remaining_tokens IS NULL THEN 1 ELSE 0 END ASC,
       remaining_tokens DESC NULLS LAST,
       consecutive_failures ASC,
       last_used_at ASC NULLS FIRST,
       id ASC
     LIMIT 1`,
    excludedArr.length > 0 ? [providerId, excludedArr] : [providerId],
  );

  if (!row) return null;

  await query("UPDATE ai_api_keys SET last_used_at = NOW() WHERE id = $1", [row.id]);
  return {
    id: row.id,
    label: row.label,
    priority: row.priority,
    maskedKey: formatMaskedKey(row.key_prefix, row.key_last4),
    secret: decryptSecret(row.encrypted_secret),
  };
}

export async function recordKeySuccess(keyId, { totalTokens = 0, rateLimits = null } = {}) {
  const safeTokens = Math.max(0, Math.trunc(Number(totalTokens) || 0));
  const remReq = rateLimits?.remainingRequests ?? null;
  const remTok = rateLimits?.remainingTokens ?? null;
  const meta = rateLimits ? JSON.stringify(rateLimits) : null;

  await query(
    `UPDATE ai_api_keys
     SET
       status = CASE WHEN is_enabled THEN 'active' ELSE 'disabled' END,
       consecutive_failures = 0,
       success_count = success_count + 1,
       tokens_used_total = tokens_used_total + $2,
       remaining_requests = COALESCE($3, remaining_requests),
       remaining_tokens = COALESCE($4, remaining_tokens),
       provider_usage_meta = CASE WHEN $5::jsonb IS NOT NULL THEN $5::jsonb ELSE provider_usage_meta END,
       cooldown_until = NULL,
       quota_reset_at = NULL,
       last_used_at = NOW(),
       last_success_at = NOW(),
       last_error_code = NULL,
       last_error_class = '',
       last_error_message = '',
       updated_at = NOW()
     WHERE id = $1`,
    [keyId, safeTokens, remReq, remTok, meta],
  );
}

/**
 * Records a classified error against an API key without corrupting healthy keys
 * on client-side malformed requests or invalid model identifiers.
 */
export async function recordKeyFailure(keyId, providerErr) {
  const errClass = providerErr.errorClass || ERROR_CLASSES.UNKNOWN;
  const httpStatus = providerErr.httpStatus ?? null;
  const safeMsg = redactSecrets(providerErr.message || "").slice(0, 350);
  const remReq = providerErr.rateLimits?.remainingRequests ?? null;
  const remTok = providerErr.rateLimits?.remainingTokens ?? null;
  const meta = providerErr.rateLimits ? JSON.stringify(providerErr.rateLimits) : null;

  // Malformed request or invalid model does NOT blame or deactivate the API key
  if (errClass === ERROR_CLASSES.MALFORMED_REQUEST || errClass === ERROR_CLASSES.INVALID_MODEL) {
    await query(
      `UPDATE ai_api_keys
       SET
         remaining_requests = COALESCE($2, remaining_requests),
         remaining_tokens = COALESCE($3, remaining_tokens),
         provider_usage_meta = CASE WHEN $4::jsonb IS NOT NULL THEN $4::jsonb ELSE provider_usage_meta END,
         updated_at = NOW()
       WHERE id = $1`,
      [keyId, remReq, remTok, meta],
    );
    return;
  }

  let nextStatus = null;
  let cooldownUntil = null;
  let quotaResetAt = null;
  let incRateLimit = 0;
  let incQuota = 0;

  if (providerErr.invalidateKey) {
    nextStatus = KEY_STATUSES.INVALID;
  } else if (providerErr.markQuotaExhausted || errClass === ERROR_CLASSES.QUOTA_EXHAUSTED) {
    nextStatus = KEY_STATUSES.QUOTA_EXHAUSTED;
    incQuota = 1;
    incRateLimit = 1;
    quotaResetAt =
      providerErr.quotaResetAt ||
      new Date(Date.now() + Math.max(60, providerErr.cooldownSeconds || 3600) * 1000);
  } else if (errClass === ERROR_CLASSES.RATE_LIMITED) {
    nextStatus = KEY_STATUSES.COOLDOWN;
    incRateLimit = 1;
    cooldownUntil = new Date(
      Date.now() + Math.max(5, providerErr.cooldownSeconds || 45) * 1000,
    );
  } else if (providerErr.cooldownSeconds > 0) {
    nextStatus = KEY_STATUSES.COOLDOWN;
    cooldownUntil = new Date(Date.now() + providerErr.cooldownSeconds * 1000);
  }

  await query(
    `UPDATE ai_api_keys
     SET
       status = CASE
         WHEN NOT is_enabled THEN 'disabled'
         WHEN $2::varchar IS NOT NULL THEN $2::varchar
         ELSE status
       END,
       cooldown_until = COALESCE($3::timestamptz, cooldown_until),
       quota_reset_at = COALESCE($4::timestamptz, quota_reset_at),
       consecutive_failures = consecutive_failures + 1,
       failure_count = failure_count + 1,
       rate_limit_count = rate_limit_count + $5,
       quota_exhausted_count = quota_exhausted_count + $6,
       remaining_requests = COALESCE($7, remaining_requests),
       remaining_tokens = COALESCE($8, remaining_tokens),
       provider_usage_meta = CASE WHEN $9::jsonb IS NOT NULL THEN $9::jsonb ELSE provider_usage_meta END,
       last_failure_at = NOW(),
       last_error_code = $10,
       last_error_class = $11,
       last_error_message = $12,
       updated_at = NOW()
     WHERE id = $1`,
    [
      keyId,
      nextStatus,
      cooldownUntil,
      quotaResetAt,
      incRateLimit,
      incQuota,
      remReq,
      remTok,
      meta,
      httpStatus,
      errClass,
      safeMsg,
    ],
  );
}

export async function recordKeyRotationEvent({
  requestId,
  providerCode,
  fromKeyId = null,
  fromKeyLabel = "",
  toKeyId = null,
  toKeyLabel = "",
  reasonClass,
  httpStatus = null,
  cooldownSec = null,
}) {
  await query(
    `INSERT INTO ai_key_rotation_events
      (request_id, provider_code, from_key_id, from_key_label, to_key_id, to_key_label, reason_class, http_status, cooldown_sec)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      requestId,
      providerCode,
      fromKeyId,
      fromKeyLabel,
      toKeyId,
      toKeyLabel,
      reasonClass,
      httpStatus,
      cooldownSec,
    ],
  );
}

/* ------------------------------------------------------------------ */
/* Admin CRUD & Dedicated Connection Testing                           */
/* ------------------------------------------------------------------ */

export async function listApiKeys(providerCode = null) {
  await recoverEligibleKeys();
  const params = [];
  const where = providerCode
    ? (params.push(String(providerCode).toLowerCase()), "WHERE p.code = $1")
    : "";
  const { rows } = await query(
    `SELECT k.*, p.code AS provider_code, p.name AS provider_name
     FROM ai_api_keys k
     INNER JOIN ai_providers p ON p.id = k.provider_id
     ${where}
     ORDER BY p.priority ASC, k.priority ASC, k.id ASC`,
    params,
  );
  return rows.map(maskApiKeyRow);
}

export async function addApiKey({ providerCode, label, apiKey, priority = 10, isEnabled = true }) {
  const cleanProvider = String(providerCode ?? "").trim().toLowerCase();
  const cleanLabel = String(label ?? "").trim().slice(0, 120);
  const cleanSecret = String(apiKey ?? "").trim();
  const cleanPriority = Math.max(1, Math.min(999, Math.trunc(Number(priority) || 10)));

  if (!cleanProvider) throw new ValidationError("provider_code is required.");
  if (!cleanLabel) throw new ValidationError("Key label / alias is required.");
  if (cleanSecret.length < 8) {
    throw new ValidationError("API key appears too short (minimum 8 characters).");
  }

  const provider = await queryOne("SELECT id, code, name FROM ai_providers WHERE code = $1", [
    cleanProvider,
  ]);
  if (!provider) throw new NotFoundError(`Provider "${cleanProvider}" does not exist.`);

  const fp = fingerprintSecret(cleanSecret);
  const dup = await queryOne("SELECT id, label FROM ai_api_keys WHERE key_fingerprint = $1", [fp]);
  if (dup) {
    throw new ValidationError(`This API key is already registered as "${dup.label}".`);
  }

  const { prefix, last4 } = extractKeyMaskParts(cleanSecret);
  const encrypted = encryptSecret(cleanSecret);
  const enabled = Boolean(isEnabled);

  const inserted = await queryOne(
    `INSERT INTO ai_api_keys
      (provider_id, label, encrypted_secret, key_prefix, key_last4, key_fingerprint, status, priority, is_enabled)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING *`,
    [
      provider.id,
      cleanLabel,
      encrypted,
      prefix,
      last4,
      fp,
      enabled ? KEY_STATUSES.ACTIVE : KEY_STATUSES.DISABLED,
      cleanPriority,
      enabled,
    ],
  );
  return maskApiKeyRow({
    ...inserted,
    provider_code: provider.code,
    provider_name: provider.name,
  });
}

export async function updateApiKey(id, { label, priority, isEnabled, apiKey, reactivate = false }) {
  const cleanId = Math.trunc(Number(id));
  const existing = await queryOne(
    `SELECT k.*, p.code AS provider_code, p.name AS provider_name
     FROM ai_api_keys k
     INNER JOIN ai_providers p ON p.id = k.provider_id
     WHERE k.id = $1`,
    [cleanId],
  );
  if (!existing) throw new NotFoundError("API key not found.");

  const nextLabel = label !== undefined ? String(label).trim().slice(0, 120) : existing.label;
  if (!nextLabel) throw new ValidationError("Key label cannot be empty.");
  const nextPriority =
    priority !== undefined
      ? Math.max(1, Math.min(999, Math.trunc(Number(priority) || 10)))
      : existing.priority;
  const nextEnabled = isEnabled !== undefined ? Boolean(isEnabled) : existing.is_enabled;

  let encSecret = existing.encrypted_secret;
  let prefix = existing.key_prefix;
  let last4 = existing.key_last4;
  let fp = existing.key_fingerprint;
  let nextStatus = existing.status;
  let resetWindow = Boolean(reactivate);

  if (apiKey !== undefined && String(apiKey).trim() !== "") {
    const cleanSecret = String(apiKey).trim();
    if (cleanSecret.length < 8) {
      throw new ValidationError("Replacement API key must be at least 8 characters.");
    }
    const nextFp = fingerprintSecret(cleanSecret);
    const clash = await queryOne(
      "SELECT id FROM ai_api_keys WHERE key_fingerprint = $1 AND id <> $2",
      [nextFp, cleanId],
    );
    if (clash) throw new ValidationError("Replacement API key is already registered.");
    encSecret = encryptSecret(cleanSecret);
    const parts = extractKeyMaskParts(cleanSecret);
    prefix = parts.prefix;
    last4 = parts.last4;
    fp = nextFp;
    resetWindow = true;
  }

  if (!nextEnabled) {
    nextStatus = KEY_STATUSES.DISABLED;
  } else if (resetWindow || existing.status === KEY_STATUSES.DISABLED) {
    nextStatus = KEY_STATUSES.ACTIVE;
  }

  const updated = await queryOne(
    `UPDATE ai_api_keys
     SET
       label = $2,
       priority = $3,
       is_enabled = $4,
       encrypted_secret = $5,
       key_prefix = $6,
       key_last4 = $7,
       key_fingerprint = $8,
       status = $9,
       cooldown_until = CASE WHEN $10 THEN NULL ELSE cooldown_until END,
       quota_reset_at = CASE WHEN $10 THEN NULL ELSE quota_reset_at END,
       consecutive_failures = CASE WHEN $10 THEN 0 ELSE consecutive_failures END,
       remaining_requests = CASE WHEN $10 THEN NULL ELSE remaining_requests END,
       remaining_tokens = CASE WHEN $10 THEN NULL ELSE remaining_tokens END,
       last_error_class = CASE WHEN $10 THEN '' ELSE last_error_class END,
       last_error_message = CASE WHEN $10 THEN '' ELSE last_error_message END,
       updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      cleanId,
      nextLabel,
      nextPriority,
      nextEnabled,
      encSecret,
      prefix,
      last4,
      fp,
      nextStatus,
      resetWindow,
    ],
  );
  return maskApiKeyRow({
    ...updated,
    provider_code: existing.provider_code,
    provider_name: existing.provider_name,
  });
}

export async function deleteApiKey(id) {
  const cleanId = Math.trunc(Number(id));
  const row = await queryOne(
    "DELETE FROM ai_api_keys WHERE id = $1 RETURNING id, label, key_prefix, key_last4",
    [cleanId],
  );
  if (!row) throw new NotFoundError("API key not found.");
  return { id: row.id, label: row.label, masked_key: formatMaskedKey(row.key_prefix, row.key_last4) };
}

/**
 * Dedicated live connection test for an individual registered API key.
 */
export async function testRegisteredApiKey(id) {
  const cleanId = Math.trunc(Number(id));
  const row = await queryOne(
    `SELECT k.*, p.code AS provider_code, p.base_url, p.timeout_ms
     FROM ai_api_keys k
     INNER JOIN ai_providers p ON p.id = k.provider_id
     WHERE k.id = $1`,
    [cleanId],
  );
  if (!row) throw new NotFoundError("API key not found.");

  const adapter = providerRegistry.get(row.provider_code);
  if (!adapter) throw new ValidationError(`No adapter registered for provider "${row.provider_code}".`);

  const topModel = await queryOne(
    `SELECT model_identifier FROM ai_models
     WHERE provider_id = $1 AND is_enabled = TRUE
     ORDER BY priority ASC LIMIT 1`,
    [row.provider_id],
  );

  const secret = decryptSecret(row.encrypted_secret);
  const result = await adapter.testConnection(secret, {
    baseUrl: row.base_url,
    model: topModel?.model_identifier ?? null,
    timeoutMs: Math.min(row.timeout_ms || 12_000, 15_000),
  });

  await query(
    `UPDATE ai_api_keys
     SET
       last_tested_at = NOW(),
       last_test_ok = $2,
       status = CASE
         WHEN NOT is_enabled THEN 'disabled'
         WHEN $2 = TRUE THEN 'active'
         WHEN $3 IN ('auth_invalid', 'permission_denied') THEN 'invalid'
         WHEN $3 = 'quota_exhausted' THEN 'quota_exhausted'
         WHEN $3 = 'rate_limited' THEN 'cooldown'
         ELSE status
       END,
       cooldown_until = CASE WHEN $2 = TRUE THEN NULL ELSE cooldown_until END,
       last_error_code = $4,
       last_error_class = COALESCE($3, ''),
       last_error_message = CASE WHEN $2 = TRUE THEN '' ELSE $5 END,
       updated_at = NOW()
     WHERE id = $1`,
    [
      cleanId,
      result.ok,
      result.errorClass,
      result.httpStatus,
      redactSecrets(result.message).slice(0, 350),
    ],
  );

  return {
    key_id: row.id,
    label: row.label,
    masked_key: formatMaskedKey(row.key_prefix, row.key_last4),
    ...result,
  };
}
