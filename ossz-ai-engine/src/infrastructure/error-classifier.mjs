import { ERROR_CLASSES } from "../domain/constants.mjs";
import { ProviderExecutionError } from "../domain/errors.mjs";
import { redactSecrets } from "./crypto.mjs";

function parseRetryAfterSeconds(headers) {
  if (!headers) return null;
  const raw =
    typeof headers.get === "function"
      ? headers.get("retry-after") || headers.get("x-ratelimit-reset-requests")
      : headers["retry-after"];
  if (!raw) return null;
  const num = Number(raw);
  if (Number.isFinite(num) && num >= 0) return Math.min(3600, Math.max(1, Math.ceil(num)));
  // Duration format from Groq headers like "2m30s", "12.4s", "450ms"
  const mMatch = String(raw).match(/(\d+(?:\.\d+)?)m(?!s)/i);
  const sMatch = String(raw).match(/(\d+(?:\.\d+)?)s/i);
  const msMatch = String(raw).match(/(\d+(?:\.\d+)?)ms/i);
  if (mMatch || sMatch || msMatch) {
    const secs =
      (mMatch ? Number(mMatch[1]) * 60 : 0) +
      (sMatch ? Number(sMatch[1]) : 0) +
      (msMatch ? Number(msMatch[1]) / 1000 : 0);
    return Math.min(3600, Math.max(1, Math.ceil(secs)));
  }
  const dateTs = Date.parse(raw);
  if (!Number.isNaN(dateTs)) {
    return Math.min(3600, Math.max(1, Math.ceil((dateTs - Date.now()) / 1000)));
  }
  return null;
}

/**
 * Extracts Groq / OpenAI style rate-limit quota telemetry headers when present.
 */
export function extractRateLimitHeaders(headers) {
  if (!headers || typeof headers.get !== "function") return null;
  const remReq = headers.get("x-ratelimit-remaining-requests");
  const remTok = headers.get("x-ratelimit-remaining-tokens");
  const limReq = headers.get("x-ratelimit-limit-requests");
  const limTok = headers.get("x-ratelimit-limit-tokens");
  const resetReq = headers.get("x-ratelimit-reset-requests");
  const resetTok = headers.get("x-ratelimit-reset-tokens");
  if (!remReq && !remTok && !limReq && !limTok) return null;
  return {
    remainingRequests: remReq !== null && Number.isFinite(Number(remReq)) ? Math.trunc(Number(remReq)) : null,
    remainingTokens: remTok !== null && Number.isFinite(Number(remTok)) ? Math.trunc(Number(remTok)) : null,
    limitRequests: limReq !== null && Number.isFinite(Number(limReq)) ? Math.trunc(Number(limReq)) : null,
    limitTokens: limTok !== null && Number.isFinite(Number(limTok)) ? Math.trunc(Number(limTok)) : null,
    resetRequests: resetReq || null,
    resetTokens: resetTok || null,
  };
}

/**
 * Deterministic vendor-error classifier enforcing Part 2 Section 4 rules:
 * - Differentiates 401, 403, 429 (rate_limited vs quota_exhausted), 500, 502/503/504,
 *   timeout, DNS/network, invalid_model, malformed_request, invalid_response.
 * - NEVER rotates API keys or trips circuit breakers for malformed_request (400/422).
 * - NEVER penalizes an API key when a model is deprecated/not found (invalid_model).
 */
export function classifyProviderError({
  provider,
  model = "",
  httpStatus = null,
  rawBody = "",
  headers = null,
  error = null,
  latencyMs = 0,
}) {
  const rateLimits = extractRateLimitHeaders(headers);
  const bodyText = redactSecrets(
    typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody ?? ""),
  ).slice(0, 600);
  const lower = bodyText.toLowerCase();

  // 1. Network / Timeout exceptions (no HTTP response received)
  if (error && httpStatus === null) {
    const name = String(error.name || "");
    const code = String(error.code || error.cause?.code || "");
    const msg = redactSecrets(error.message || String(error)).slice(0, 300);

    if (
      name === "TimeoutError" ||
      name === "AbortError" ||
      /timeout|timed out|UND_ERR_HEADERS_TIMEOUT|UND_ERR_CONNECT_TIMEOUT/i.test(`${code} ${msg}`)
    ) {
      return new ProviderExecutionError({
        provider,
        model,
        errorClass: ERROR_CLASSES.TIMEOUT,
        httpStatus: null,
        message: `Provider request timed out (${latencyMs}ms).`,
        rotateKey: false,
        fallbackProvider: true,
        retryWithBackoff: true,
        tripCircuitBreaker: true,
        latencyMs,
      });
    }

    if (
      /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ETIMEDOUT|fetch failed|network/i.test(
        `${code} ${msg}`,
      )
    ) {
      return new ProviderExecutionError({
        provider,
        model,
        errorClass: ERROR_CLASSES.NETWORK_ERROR,
        httpStatus: null,
        message: `Network/DNS error reaching ${provider}: ${code || "connection failed"}.`,
        rotateKey: false,
        fallbackProvider: true,
        retryWithBackoff: true,
        tripCircuitBreaker: true,
        latencyMs,
      });
    }

    return new ProviderExecutionError({
      provider,
      model,
      errorClass: ERROR_CLASSES.INVALID_RESPONSE,
      httpStatus: null,
      message: msg || "Invalid provider response.",
      rotateKey: true,
      fallbackModel: true,
      fallbackProvider: true,
      retryWithBackoff: true,
      tripCircuitBreaker: false,
      latencyMs,
    });
  }

  // 2. HTTP 401 — Invalid Authentication
  if (httpStatus === 401) {
    return new ProviderExecutionError({
      provider,
      model,
      errorClass: ERROR_CLASSES.AUTH_INVALID,
      httpStatus: 401,
      message: `HTTP 401: Invalid authentication credential for ${provider}.`,
      rotateKey: true,
      invalidateKey: true,
      fallbackProvider: true,
      tripCircuitBreaker: false,
      rateLimits,
      latencyMs,
    });
  }

  // 3. HTTP 403 — Permission or access restriction
  if (httpStatus === 403) {
    const isModelRestricted = /model|access.*model|not allowed.*model/i.test(lower);
    return new ProviderExecutionError({
      provider,
      model,
      errorClass: ERROR_CLASSES.PERMISSION_DENIED,
      httpStatus: 403,
      message: `HTTP 403: Permission or access restriction on ${provider}.`,
      rotateKey: !isModelRestricted,
      invalidateKey: !isModelRestricted,
      fallbackModel: isModelRestricted,
      fallbackProvider: true,
      tripCircuitBreaker: false,
      rateLimits,
      latencyMs,
    });
  }

  // 4. HTTP 404 — Usually invalid / decommissioned model
  if (
    httpStatus === 404 ||
    ((httpStatus === 400 || httpStatus === 422) &&
      /(model[_\s-]?not[_\s-]?found|model.*does not exist|decommissioned|deprecated model|not supported for generatecontent|unknown model|invalid model)/i.test(
        lower,
      ))
  ) {
    return new ProviderExecutionError({
      provider,
      model,
      errorClass: ERROR_CLASSES.INVALID_MODEL,
      httpStatus: httpStatus ?? 404,
      message: `Model "${model}" is unavailable or unsupported on ${provider}.`,
      rotateKey: false,
      fallbackModel: true,
      fallbackProvider: true,
      tripCircuitBreaker: false,
      rateLimits,
      latencyMs,
    });
  }

  // 5. Gemini returns HTTP 400 with API_KEY_INVALID in body
  if (httpStatus === 400 && /api[_\s-]?key[_\s-]?invalid|invalid api key|api key expired/i.test(lower)) {
    return new ProviderExecutionError({
      provider,
      model,
      errorClass: ERROR_CLASSES.AUTH_INVALID,
      httpStatus: 401,
      message: `Invalid or expired API key reported by ${provider}.`,
      rotateKey: true,
      invalidateKey: true,
      fallbackProvider: true,
      tripCircuitBreaker: false,
      rateLimits,
      latencyMs,
    });
  }

  // 6. HTTP 400 / 422 — Malformed request payload (DO NOT rotate keys or trip breaker!)
  if (httpStatus === 400 || httpStatus === 422) {
    return new ProviderExecutionError({
      provider,
      model,
      errorClass: ERROR_CLASSES.MALFORMED_REQUEST,
      httpStatus,
      message: `HTTP ${httpStatus}: Malformed request payload rejected by ${provider}.`,
      rotateKey: false,
      invalidateKey: false,
      fallbackModel: false,
      fallbackProvider: false,
      retryWithBackoff: false,
      tripCircuitBreaker: false,
      rateLimits,
      latencyMs,
    });
  }

  // 7. HTTP 429 — Differentiate quota exhaustion vs transient rate limit
  if (httpStatus === 429) {
    const isQuota =
      /(insufficient_quota|quota.*exceeded|exceeded your current quota|daily.*limit|monthly.*limit|billing|credit|tokens per day|requests per day|tpd|rpd)/i.test(
        lower,
      );
    const retryAfter = parseRetryAfterSeconds(headers);
    if (isQuota) {
      const resetSeconds = retryAfter && retryAfter > 60 ? retryAfter : 3600;
      return new ProviderExecutionError({
        provider,
        model,
        errorClass: ERROR_CLASSES.QUOTA_EXHAUSTED,
        httpStatus: 429,
        message: `HTTP 429: API key quota exhausted on ${provider}.`,
        rotateKey: true,
        markQuotaExhausted: true,
        fallbackProvider: true,
        cooldownSeconds: resetSeconds,
        quotaResetAt: new Date(Date.now() + resetSeconds * 1000),
        tripCircuitBreaker: false,
        rateLimits,
        latencyMs,
      });
    }
    const cooldownSeconds = retryAfter ?? 45;
    return new ProviderExecutionError({
      provider,
      model,
      errorClass: ERROR_CLASSES.RATE_LIMITED,
      httpStatus: 429,
      message: `HTTP 429: Rate limit reached on ${provider} (cooldown ${cooldownSeconds}s).`,
      rotateKey: true,
      fallbackProvider: true,
      retryWithBackoff: false,
      cooldownSeconds,
      tripCircuitBreaker: false,
      rateLimits,
      latencyMs,
    });
  }

  // 8. HTTP 500 — Provider internal error (key excluded within this request only; do not leave healthy key in persistent cooldown)
  if (httpStatus === 500) {
    return new ProviderExecutionError({
      provider,
      model,
      errorClass: ERROR_CLASSES.PROVIDER_INTERNAL,
      httpStatus: 500,
      message: `HTTP 500: Internal server error on ${provider}.`,
      rotateKey: true,
      fallbackModel: true,
      fallbackProvider: true,
      retryWithBackoff: true,
      tripCircuitBreaker: true,
      cooldownSeconds: 0,
      rateLimits,
      latencyMs,
    });
  }

  // 9. HTTP 502 / 503 / 504 — Provider availability outage (managed by circuit breaker, NOT key cooldown)
  if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return new ProviderExecutionError({
      provider,
      model,
      errorClass: ERROR_CLASSES.PROVIDER_UNAVAILABLE,
      httpStatus,
      message: `HTTP ${httpStatus}: ${provider} temporarily unavailable.`,
      rotateKey: false,
      fallbackProvider: true,
      retryWithBackoff: true,
      tripCircuitBreaker: true,
      cooldownSeconds: 0,
      rateLimits,
      latencyMs,
    });
  }

  // 10. Anything else
  return new ProviderExecutionError({
    provider,
    model,
    errorClass: ERROR_CLASSES.UNKNOWN,
    httpStatus,
    message: `Unexpected HTTP ${httpStatus ?? "?"} response from ${provider}.`,
    rotateKey: true,
    fallbackProvider: true,
    retryWithBackoff: true,
    tripCircuitBreaker: httpStatus !== null && httpStatus >= 500,
    rateLimits,
    latencyMs,
  });
}
