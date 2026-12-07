import { NotFoundError, ValidationError } from "../domain/errors.mjs";
import { query, queryOne } from "../infrastructure/db.mjs";
import { redactSecrets } from "../infrastructure/crypto.mjs";
import { providerRegistry } from "../infrastructure/providers/provider-registry.mjs";
import { selectNextEligibleKey } from "./key-rotation-service.mjs";

export async function listModels(providerCode = null) {
  const params = [];
  const where = providerCode
    ? (params.push(String(providerCode).toLowerCase()), "WHERE p.code = $1")
    : "";
  const { rows } = await query(
    `SELECT m.*, p.code AS provider_code, p.name AS provider_name, p.role AS provider_role
     FROM ai_models m
     INNER JOIN ai_providers p ON p.id = m.provider_id
     ${where}
     ORDER BY p.priority ASC, m.priority ASC, m.id ASC`,
    params,
  );
  return rows;
}

export async function getEligibleModelsForProvider(providerId, { summarizationOnly = false } = {}) {
  const { rows } = await query(
    `SELECT *
     FROM ai_models
     WHERE provider_id = $1
       AND is_enabled = TRUE
       AND (unavailable_until IS NULL OR unavailable_until <= NOW())
     ORDER BY
       ${summarizationOnly ? "use_for_summarization DESC," : ""}
       priority ASC,
       id ASC`,
    [providerId],
  );
  return rows;
}

export async function markModelUnavailable(modelId, reason = "", cooldownSeconds = 300) {
  const until = new Date(Date.now() + Math.max(30, cooldownSeconds) * 1000);
  await query(
    `UPDATE ai_models
     SET
       availability_status = 'unavailable',
       last_unavailable_at = NOW(),
       unavailable_until = $2,
       last_error = $3,
       updated_at = NOW()
     WHERE id = $1`,
    [modelId, until, redactSecrets(reason).slice(0, 300)],
  );
}

export async function recordModelUsage(modelId, inputTokens = 0, outputTokens = 0) {
  await query(
    `UPDATE ai_models
     SET
       availability_status = 'verified',
       unavailable_until = NULL,
       last_verified_at = COALESCE(last_verified_at, NOW()),
       last_error = '',
       total_requests = total_requests + 1,
       total_input_tokens = total_input_tokens + $2,
       total_output_tokens = total_output_tokens + $3,
       updated_at = NOW()
     WHERE id = $1`,
    [
      modelId,
      Math.max(0, Math.trunc(Number(inputTokens) || 0)),
      Math.max(0, Math.trunc(Number(outputTokens) || 0)),
    ],
  );
}

/**
 * Verifies a model's live availability through the provider API before activating (Part 1 §3A).
 */
export async function verifyModelViaProviderApi(modelId) {
  const cleanId = Math.trunc(Number(modelId));
  const row = await queryOne(
    `SELECT m.*, p.code AS provider_code, p.base_url, p.timeout_ms
     FROM ai_models m
     INNER JOIN ai_providers p ON p.id = m.provider_id
     WHERE m.id = $1`,
    [cleanId],
  );
  if (!row) throw new NotFoundError("Model not found.");

  const adapter = providerRegistry.get(row.provider_code);
  if (!adapter) {
    throw new ValidationError(`No adapter registered for provider "${row.provider_code}".`);
  }

  const key = await selectNextEligibleKey(row.provider_id);
  if (!key) {
    return {
      ok: false,
      verified: false,
      available: false,
      model_id: row.id,
      model_identifier: row.model_identifier,
      provider: row.provider_code,
      message: `No active API key configured for ${row.provider_code} to verify model availability.`,
    };
  }

  try {
    const res = await adapter.verifyModelAvailability(key.secret, row.model_identifier, {
      baseUrl: row.base_url,
      timeoutMs: Math.min(row.timeout_ms || 12_000, 15_000),
    });

    await query(
      `UPDATE ai_models
       SET
         availability_status = $2,
         last_verified_at = NOW(),
         unavailable_until = CASE WHEN $3 THEN NULL ELSE NOW() + INTERVAL '5 minutes' END,
         last_unavailable_at = CASE WHEN $3 THEN last_unavailable_at ELSE NOW() END,
         last_error = $4,
         updated_at = NOW()
       WHERE id = $1`,
      [
        row.id,
        res.available ? "verified" : "unavailable",
        res.available,
        res.available ? "" : `Model "${row.model_identifier}" was not returned by ${row.provider_code} /models.`,
      ],
    );

    return {
      ok: true,
      verified: true,
      available: res.available,
      model_id: row.id,
      model_identifier: row.model_identifier,
      provider: row.provider_code,
      context_window: res.contextWindow,
      total_catalog_models: res.totalCatalogModels,
      latency_ms: res.latencyMs,
      message: res.available
        ? `Model "${row.model_identifier}" verified available on ${row.provider_code} (${res.latencyMs}ms).`
        : `Model "${row.model_identifier}" is NOT currently available on ${row.provider_code}.`,
    };
  } catch (err) {
    const msg = redactSecrets(err.message || "Model verification failed.").slice(0, 300);
    await query(
      `UPDATE ai_models SET last_error = $2, updated_at = NOW() WHERE id = $1`,
      [row.id, msg],
    );
    return {
      ok: false,
      verified: false,
      available: false,
      model_id: row.id,
      model_identifier: row.model_identifier,
      provider: row.provider_code,
      error_class: err.errorClass || "unknown",
      message: msg,
    };
  }
}

export async function createModel({
  providerCode,
  modelIdentifier,
  displayName,
  priority = 10,
  maxContextTokens = 32768,
  maxOutputTokens = 2048,
  defaultTemperature = 0.35,
  useForSummarization = false,
  isEnabled = false,
  verifyBeforeActivate = false,
}) {
  const cleanCode = String(providerCode ?? "").trim().toLowerCase();
  const cleanId = String(modelIdentifier ?? "").trim().slice(0, 160);
  if (!cleanCode || !cleanId) {
    throw new ValidationError("provider_code and model_identifier are required.");
  }
  const provider = await queryOne("SELECT id, code FROM ai_providers WHERE code = $1", [cleanCode]);
  if (!provider) throw new NotFoundError(`Provider "${cleanCode}" not found.`);

  const row = await queryOne(
    `INSERT INTO ai_models
      (provider_id, model_identifier, display_name, priority, max_context_tokens,
       max_output_tokens, default_temperature, use_for_summarization, is_enabled)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING *`,
    [
      provider.id,
      cleanId,
      String(displayName || cleanId).trim().slice(0, 160),
      Math.max(1, Math.min(999, Math.trunc(Number(priority) || 10))),
      Math.max(512, Math.trunc(Number(maxContextTokens) || 32768)),
      Math.max(64, Math.trunc(Number(maxOutputTokens) || 2048)),
      Math.max(0, Math.min(2, Number(defaultTemperature ?? 0.35))),
      Boolean(useForSummarization),
      verifyBeforeActivate ? false : Boolean(isEnabled),
    ],
  );

  let verification = null;
  if (verifyBeforeActivate) {
    verification = await verifyModelViaProviderApi(row.id);
    if (verification.available && isEnabled) {
      await query("UPDATE ai_models SET is_enabled = TRUE WHERE id = $1", [row.id]);
      row.is_enabled = true;
      row.availability_status = "verified";
    }
  }
  return { model: row, verification };
}

export async function updateModel(id, patch = {}) {
  const cleanId = Math.trunc(Number(id));
  const existing = await queryOne("SELECT * FROM ai_models WHERE id = $1", [cleanId]);
  if (!existing) throw new NotFoundError("Model not found.");

  let verification = null;
  let nextEnabled = patch.is_enabled !== undefined ? Boolean(patch.is_enabled) : existing.is_enabled;
  if (patch.verify_before_activate && nextEnabled) {
    verification = await verifyModelViaProviderApi(cleanId);
    if (!verification.available) {
      throw new ValidationError(
        `Cannot activate "${existing.model_identifier}": ${verification.message}`,
      );
    }
  }

  const updated = await queryOne(
    `UPDATE ai_models
     SET
       display_name = $2,
       priority = $3,
       max_context_tokens = $4,
       max_output_tokens = $5,
       default_temperature = $6,
       use_for_summarization = $7,
       is_enabled = $8,
       unavailable_until = CASE WHEN $9 THEN NULL ELSE unavailable_until END,
       updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      cleanId,
      patch.display_name !== undefined
        ? String(patch.display_name).trim().slice(0, 160) || existing.model_identifier
        : existing.display_name,
      patch.priority !== undefined
        ? Math.max(1, Math.min(999, Math.trunc(Number(patch.priority) || existing.priority)))
        : existing.priority,
      patch.max_context_tokens !== undefined
        ? Math.max(512, Math.trunc(Number(patch.max_context_tokens) || existing.max_context_tokens))
        : existing.max_context_tokens,
      patch.max_output_tokens !== undefined
        ? Math.max(64, Math.trunc(Number(patch.max_output_tokens) || existing.max_output_tokens))
        : existing.max_output_tokens,
      patch.default_temperature !== undefined
        ? Math.max(0, Math.min(2, Number(patch.default_temperature)))
        : Number(existing.default_temperature),
      patch.use_for_summarization !== undefined
        ? Boolean(patch.use_for_summarization)
        : existing.use_for_summarization,
      nextEnabled,
      Boolean(patch.clear_unavailable),
    ],
  );
  return { model: updated, verification };
}

export async function deleteModel(id) {
  const cleanId = Math.trunc(Number(id));
  const row = await queryOne("DELETE FROM ai_models WHERE id = $1 RETURNING id, model_identifier", [
    cleanId,
  ]);
  if (!row) throw new NotFoundError("Model not found.");
  return row;
}
