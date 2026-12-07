import { config } from "../config/env.mjs";
import { ERROR_CLASSES, PROVIDER_CODES } from "../domain/constants.mjs";
import { AppHttpError } from "../domain/errors.mjs";
import { query } from "../infrastructure/db.mjs";
import { redactSecrets } from "../infrastructure/crypto.mjs";
import { logger } from "../infrastructure/logger.mjs";
import { providerRegistry } from "../infrastructure/providers/provider-registry.mjs";
import { getEngineSetting } from "./settings-service.mjs";
import {
  recordKeyFailure,
  recordKeyRotationEvent,
  recordKeySuccess,
  selectNextEligibleKey,
} from "./key-rotation-service.mjs";
import {
  evaluateProviderCircuit,
  recordFailoverEvent,
  recordProviderFailure,
  recordProviderSuccess,
} from "./circuit-breaker-service.mjs";
import {
  getEligibleModelsForProvider,
  markModelUnavailable,
  recordModelUsage,
} from "./model-service.mjs";

function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Full-jitter exponential backoff preventing thundering-herd retry spikes. */
function computeBackoffMs(attemptIndex, baseMs, capMs) {
  if (baseMs <= 0 || capMs <= 0) return 0;
  const ceiling = Math.min(capMs, baseMs * Math.pow(2, attemptIndex));
  return Math.floor(Math.random() * ceiling);
}

async function logRequestAttempt({
  requestId,
  clientAppId = null,
  conversationId = null,
  endpoint = "/api/v1/chat",
  providerCode = "",
  modelIdentifier = "",
  apiKeyId = null,
  apiKeyAlias = "",
  attemptNumber = 1,
  success = false,
  httpStatus = null,
  errorClass = "",
  errorMessage = "",
  inputTokens = 0,
  outputTokens = 0,
  latencyMs = 0,
  failoverFrom = "",
}) {
  try {
    await query(
      `INSERT INTO ai_request_logs
        (request_id, client_app_id, conversation_id, endpoint, provider_code, model_identifier,
         api_key_id, api_key_alias, attempt_number, success, http_status, error_class, error_message,
         input_tokens, output_tokens, latency_ms, failover_from)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [
        requestId,
        clientAppId,
        conversationId,
        endpoint,
        providerCode,
        modelIdentifier,
        apiKeyId,
        apiKeyAlias,
        attemptNumber,
        success,
        httpStatus,
        errorClass,
        redactSecrets(errorMessage).slice(0, 450),
        Math.max(0, Math.trunc(inputTokens || 0)),
        Math.max(0, Math.trunc(outputTokens || 0)),
        Math.max(0, Math.round(latencyMs || 0)),
        failoverFrom,
      ],
    );
  } catch (err) {
    logger.warn("Failed to write ai_request_logs row", { error: err.message });
  }
}

/**
 * Fault-Tolerant Multi-Provider Orchestrator.
 *
 * Enforces exact strict priority hierarchy:
 *   PRIMARY: GROQ (models ordered by priority, rotating healthy Groq keys)
 *   SECONDARY: GOOGLE GEMINI (failover only when Groq cannot fulfill request)
 *
 * Never reverses priority: once Groq's circuit breaker closes after recovery
 * probes, subsequent requests automatically resume using Groq first.
 */
export async function executeWithFailover({
  requestId,
  clientAppId = null,
  conversationId = null,
  endpoint = "/api/v1/chat",
  systemPrompt = "",
  messages,
  temperature = null,
  maxTokens = null,
  preferredModel = null,
  summarization = false,
  stream = false,
  onChunk = null,
  maxAttemptsOverride = null,
}) {
  const [maxAttemptsCfg, defaultTimeoutCfg, totalDeadlineCfg, backoffBaseCfg, backoffCapCfg] =
    await Promise.all([
      getEngineSetting("max_attempts_per_request", config.orchestration.maxAttemptsPerRequest),
      getEngineSetting("request_timeout_ms", config.orchestration.requestTimeoutMs),
      getEngineSetting("total_deadline_ms", config.orchestration.totalDeadlineMs),
      getEngineSetting("backoff_base_ms", config.orchestration.backoffBaseMs),
      getEngineSetting("backoff_cap_ms", config.orchestration.backoffCapMs),
    ]);

  const maxAttempts = Math.max(
    1,
    Math.min(16, Math.trunc(Number(maxAttemptsOverride ?? maxAttemptsCfg) || 4)),
  );
  const deadlineTs = Date.now() + Math.max(2000, Number(totalDeadlineCfg) || 45_000);

  // Strict ordering: groq (primary, priority 1) ALWAYS precedes gemini (secondary, priority 2)
  const { rows: providers } = await query(
    `SELECT * FROM ai_providers
     WHERE is_enabled = TRUE
     ORDER BY
       CASE WHEN code = $1 THEN 0 WHEN code = $2 THEN 1 ELSE 2 END ASC,
       priority ASC,
       id ASC`,
    [PROVIDER_CODES.GROQ, PROVIDER_CODES.GEMINI],
  );

  if (providers.length === 0) {
    throw new AppHttpError(503, "NO_PROVIDERS_ENABLED", "No AI providers are currently enabled.", {
      retryable: true,
      retryAfterSeconds: 60,
    });
  }

  let attemptsUsed = 0;
  let failoverFrom = "";
  let lastError = null;
  let lastFailoverReason = "";
  let lastFailoverStatus = null;
  const failoverTrail = [];

  for (let pIdx = 0; pIdx < providers.length; pIdx += 1) {
    const providerRow = providers[pIdx];
    const adapter = providerRegistry.get(providerRow.code);
    if (!adapter) continue;

    // Reserve at least 1 attempt for secondary provider if Groq fails and maxAttempts >= 2
    const hasNextProvider = pIdx < providers.length - 1;
    const providerAttemptCap =
      hasNextProvider && maxAttempts >= 2
        ? Math.max(1, maxAttempts - 1)
        : maxAttempts;

    // 1. Evaluate persistent circuit breaker
    const circuit = await evaluateProviderCircuit(providerRow.code, requestId);
    if (!circuit.allowed) {
      failoverTrail.push({
        provider: providerRow.code,
        skipped: true,
        reason: `circuit_${circuit.state.toLowerCase()}`,
      });
      if (!failoverFrom) {
        failoverFrom = providerRow.code;
        lastFailoverReason = `circuit_${circuit.state.toLowerCase()}`;
        lastFailoverStatus = 503;
      }
      continue;
    }

    // 2. Fetch eligible ordered models for this provider
    const models = await getEligibleModelsForProvider(providerRow.id, {
      summarizationOnly: summarization,
    });
    if (models.length === 0) {
      failoverTrail.push({ provider: providerRow.code, skipped: true, reason: "no_eligible_models" });
      if (!failoverFrom) {
        failoverFrom = providerRow.code;
        lastFailoverReason = "no_eligible_models";
      }
      continue;
    }

    // If transitioning from a previous failed/open provider, record audit failover event
    if (failoverFrom && failoverFrom !== providerRow.code) {
      await recordFailoverEvent({
        requestId,
        eventType: "provider_failover",
        fromProvider: failoverFrom,
        toProvider: providerRow.code,
        toModel: models[0].model_identifier,
        triggerErrorClass: lastFailoverReason || "provider_unavailable",
        httpStatus: lastFailoverStatus,
        circuitStateAfter: circuit.state,
        detail: `Automatic failover from ${failoverFrom} to ${providerRow.code} (${lastFailoverReason || "exhausted"}).`,
      });
      logger.warn(`Provider failover ${failoverFrom} -> ${providerRow.code}`, {
        requestId,
        reason: lastFailoverReason,
      });
    }

    const excludedKeyIds = new Set();
    const excludedModels = new Set();
    let activeKey = null;
    let lastFailedKey = null;
    let lastKeyErr = null;
    let hadStreamDelta = false;
    let providerFailedAttempts = 0;

    while (attemptsUsed < providerAttemptCap && Date.now() < deadlineTs) {
      const selectedModel = adapter.selectModel(models, preferredModel, excludedModels);
      if (!selectedModel) break;

      if (!activeKey) {
        const nextKey = await selectNextEligibleKey(providerRow.id, excludedKeyIds);
        if (!nextKey) {
          if (providerFailedAttempts === 0) {
            failoverTrail.push({
              provider: providerRow.code,
              skipped: true,
              reason: "no_eligible_keys",
            });
            lastFailoverReason = "no_eligible_keys";
          }
          break;
        }
        if (lastFailedKey && lastFailedKey.id !== nextKey.id && lastKeyErr) {
          await recordKeyRotationEvent({
            requestId,
            providerCode: providerRow.code,
            fromKeyId: lastFailedKey.id,
            fromKeyLabel: lastFailedKey.label,
            toKeyId: nextKey.id,
            toKeyLabel: nextKey.label,
            reasonClass: lastKeyErr.errorClass,
            httpStatus: lastKeyErr.httpStatus,
            cooldownSec: lastKeyErr.cooldownSeconds || null,
          });
        }
        activeKey = nextKey;
      }

      attemptsUsed += 1;
      const remainingDeadline = Math.max(500, deadlineTs - Date.now());
      const perAttemptTimeout = Math.min(
        providerRow.timeout_ms || Number(defaultTimeoutCfg) || 20_000,
        remainingDeadline,
      );
      const effectiveTemp =
        temperature !== null && temperature !== undefined
          ? Number(temperature)
          : Number(selectedModel.default_temperature ?? 0.35);
      const effectiveMaxTokens =
        maxTokens !== null && maxTokens !== undefined
          ? Math.min(Number(maxTokens), selectedModel.max_output_tokens || 2048)
          : Math.min(650, selectedModel.max_output_tokens || 2048);

      const useStreaming = Boolean(
        stream && providerRow.supports_streaming && selectedModel.supports_streaming && adapter.supportsStreaming,
      );

      try {
        const completion = useStreaming
          ? await adapter.streamChat(
              {
                apiKey: activeKey.secret,
                model: selectedModel.model_identifier,
                messages,
                systemPrompt,
                temperature: effectiveTemp,
                maxTokens: effectiveMaxTokens,
                baseUrl: providerRow.base_url,
                timeoutMs: perAttemptTimeout,
              },
              async (chunk) => {
                hadStreamDelta = true;
                if (typeof onChunk === "function") await onChunk(chunk);
              },
            )
          : await adapter.completeChat({
              apiKey: activeKey.secret,
              model: selectedModel.model_identifier,
              messages,
              systemPrompt,
              temperature: effectiveTemp,
              maxTokens: effectiveMaxTokens,
              baseUrl: providerRow.base_url,
              timeoutMs: perAttemptTimeout,
            });

        // Success: record key, model, circuit breaker, and request telemetry
        await Promise.all([
          recordKeySuccess(activeKey.id, {
            totalTokens: completion.usage.total_tokens,
            rateLimits: completion.rateLimits,
          }),
          recordModelUsage(
            selectedModel.id,
            completion.usage.input_tokens,
            completion.usage.output_tokens,
          ),
          recordProviderSuccess(providerRow.code, {
            latencyMs: completion.latencyMs,
            requestId,
          }),
          logRequestAttempt({
            requestId,
            clientAppId,
            conversationId,
            endpoint,
            providerCode: providerRow.code,
            modelIdentifier: selectedModel.model_identifier,
            apiKeyId: activeKey.id,
            apiKeyAlias: activeKey.label,
            attemptNumber: attemptsUsed,
            success: true,
            httpStatus: 200,
            inputTokens: completion.usage.input_tokens,
            outputTokens: completion.usage.output_tokens,
            latencyMs: completion.latencyMs,
            failoverFrom,
          }),
        ]);

        return {
          ...completion,
          apiKeyId: activeKey.id,
          apiKeyAlias: activeKey.label,
          modelId: selectedModel.id,
          attemptsUsed,
          failoverUsed: Boolean(failoverFrom && failoverFrom !== providerRow.code),
          failoverFrom: failoverFrom || null,
          failoverTrail,
        };
      } catch (err) {
        const providerErr =
          err && err.errorClass
            ? err
            : adapter.classifyError({
                model: selectedModel.model_identifier,
                error: err,
              });

        lastError = providerErr;
        lastFailoverReason = providerErr.errorClass;
        lastFailoverStatus = providerErr.httpStatus;
        providerFailedAttempts += 1;

        failoverTrail.push({
          provider: providerRow.code,
          model: selectedModel.model_identifier,
          keyAlias: activeKey.label,
          attempt: attemptsUsed,
          errorClass: providerErr.errorClass,
          httpStatus: providerErr.httpStatus,
          latencyMs: providerErr.latencyMs,
        });

        await Promise.all([
          recordKeyFailure(activeKey.id, providerErr),
          logRequestAttempt({
            requestId,
            clientAppId,
            conversationId,
            endpoint,
            providerCode: providerRow.code,
            modelIdentifier: selectedModel.model_identifier,
            apiKeyId: activeKey.id,
            apiKeyAlias: activeKey.label,
            attemptNumber: attemptsUsed,
            success: false,
            httpStatus: providerErr.httpStatus,
            errorClass: providerErr.errorClass,
            errorMessage: providerErr.message,
            latencyMs: providerErr.latencyMs,
            failoverFrom,
          }),
        ]);

        // If stream chunks were already emitted to client, do not silently concatenate another completion
        if (hadStreamDelta) {
          throw new AppHttpError(
            502,
            "STREAM_INTERRUPTED",
            "Response stream was interrupted by the upstream provider.",
            { retryable: true },
          );
        }

        // Malformed request (400/422): NEVER rotate key, NEVER fallback provider, fail fast!
        if (providerErr.errorClass === ERROR_CLASSES.MALFORMED_REQUEST) {
          throw new AppHttpError(
            400,
            "MALFORMED_AI_REQUEST",
            "The AI request could not be processed due to invalid input parameters.",
            { retryable: false },
          );
        }

        // Trip/update provider circuit breaker on provider-wide outages/timeouts/5xx
        if (providerErr.tripCircuitBreaker) {
          await recordProviderFailure(providerRow.code, {
            errorClass: providerErr.errorClass,
            httpStatus: providerErr.httpStatus,
            message: providerErr.message,
            requestId,
          });
          // If this was a HALF_OPEN probe and it failed, stop probing this provider and failover immediately
          if (circuit.isProbe) {
            break;
          }
        }

        // Invalid / unavailable model: keep the SAME healthy key, mark model unavailable, advance to next model!
        if (providerErr.errorClass === ERROR_CLASSES.INVALID_MODEL || (providerErr.fallbackModel && !providerErr.rotateKey)) {
          await markModelUnavailable(selectedModel.id, providerErr.message, 300);
          excludedModels.add(selectedModel.model_identifier);
          const nextModel = adapter.selectModel(models, null, excludedModels);
          if (nextModel) {
            await recordFailoverEvent({
              requestId,
              eventType: "model_fallback",
              fromProvider: providerRow.code,
              fromModel: selectedModel.model_identifier,
              toProvider: providerRow.code,
              toModel: nextModel.model_identifier,
              triggerErrorClass: providerErr.errorClass,
              httpStatus: providerErr.httpStatus,
              keyAlias: activeKey.label,
              detail: `Model "${selectedModel.model_identifier}" unavailable; fell back to "${nextModel.model_identifier}".`,
            });
            continue;
          }
          break;
        }

        // Key-level error (401, 403, 429 rate limit / quota): exclude key so it is NEVER retried in this request
        if (providerErr.rotateKey) {
          excludedKeyIds.add(activeKey.id);
          lastFailedKey = activeKey;
          lastKeyErr = providerErr;
          activeKey = null;
          if (providerErr.retryWithBackoff && attemptsUsed < providerAttemptCap) {
            const delay = computeBackoffMs(
              providerFailedAttempts - 1,
              Number(backoffBaseCfg) || 0,
              Number(backoffCapCfg) || 0,
            );
            await sleep(Math.min(delay, Math.max(0, deadlineTs - Date.now() - 500)));
          }
          continue;
        }

        // Provider-level transient error (502/503/504, timeout, network): backoff + optional retry, else failover
        if (
          providerErr.retryWithBackoff &&
          providerFailedAttempts <= Math.min(1, providerRow.max_retries ?? 1) &&
          attemptsUsed < providerAttemptCap &&
          Date.now() + 1000 < deadlineTs
        ) {
          const delay = computeBackoffMs(
            providerFailedAttempts - 1,
            Number(backoffBaseCfg) || 0,
            Number(backoffCapCfg) || 0,
          );
          await sleep(Math.min(delay, Math.max(0, deadlineTs - Date.now() - 500)));
          continue;
        }

        break;
      }
    }

    if (!failoverFrom) {
      failoverFrom = providerRow.code;
    }
  }

  logger.error("All AI providers failed to complete request", {
    requestId,
    attemptsUsed,
    lastErrorClass: lastError?.errorClass || "unavailable",
    trailLength: failoverTrail.length,
  });

  throw new AppHttpError(
    503,
    "AI_PROVIDERS_UNAVAILABLE",
    "Our AI assistant is temporarily unavailable. Please try again shortly or request human assistance.",
    {
      retryable: true,
      retryAfterSeconds: 30,
      details: { attempts: attemptsUsed, reason: lastError?.errorClass || lastFailoverReason || "unavailable" },
    },
  );
}
