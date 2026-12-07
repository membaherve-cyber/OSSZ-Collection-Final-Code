import { ERROR_CLASSES } from "./constants.mjs";

export class AppHttpError extends Error {
  constructor(status, code, message, { retryable = false, retryAfterSeconds = null, details = null } = {}) {
    super(message);
    this.name = "AppHttpError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.retryAfterSeconds = retryAfterSeconds;
    this.details = details;
  }
}

export class ValidationError extends AppHttpError {
  constructor(message, details = null) {
    super(422, "VALIDATION_ERROR", message, { retryable: false, details });
    this.name = "ValidationError";
  }
}

export class AuthError extends AppHttpError {
  constructor(message = "Authentication required.", status = 401, code = "UNAUTHORIZED") {
    super(status, code, message, { retryable: false });
    this.name = "AuthError";
  }
}

export class ForbiddenError extends AppHttpError {
  constructor(message = "Insufficient permissions for this resource.") {
    super(403, "FORBIDDEN", message, { retryable: false });
    this.name = "ForbiddenError";
  }
}

export class NotFoundError extends AppHttpError {
  constructor(message = "Requested resource was not found.") {
    super(404, "NOT_FOUND", message, { retryable: false });
    this.name = "NotFoundError";
  }
}

export class RateLimitError extends AppHttpError {
  constructor(retryAfterSeconds = 60, message = "Rate limit exceeded. Please wait before retrying.") {
    super(429, "RATE_LIMIT_EXCEEDED", message, {
      retryable: true,
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)),
    });
    this.name = "RateLimitError";
  }
}

export class ProviderExecutionError extends Error {
  constructor({
    provider,
    model = "",
    errorClass = ERROR_CLASSES.UNKNOWN,
    httpStatus = null,
    message = "Provider request failed.",
    rotateKey = false,
    invalidateKey = false,
    markQuotaExhausted = false,
    fallbackModel = false,
    fallbackProvider = false,
    retryWithBackoff = false,
    tripCircuitBreaker = false,
    cooldownSeconds = 0,
    quotaResetAt = null,
    rateLimits = null,
    latencyMs = 0,
  }) {
    super(message);
    this.name = "ProviderExecutionError";
    this.provider = provider;
    this.model = model;
    this.errorClass = errorClass;
    this.httpStatus = httpStatus;
    this.rotateKey = rotateKey;
    this.invalidateKey = invalidateKey;
    this.markQuotaExhausted = markQuotaExhausted;
    this.fallbackModel = fallbackModel;
    this.fallbackProvider = fallbackProvider;
    this.retryWithBackoff = retryWithBackoff;
    this.tripCircuitBreaker = tripCircuitBreaker;
    this.cooldownSeconds = cooldownSeconds;
    this.quotaResetAt = quotaResetAt;
    this.rateLimits = rateLimits;
    this.latencyMs = latencyMs;
  }
}
