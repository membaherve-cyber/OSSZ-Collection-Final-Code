import { config } from "../config/env.mjs";
import { ROLE_RANK } from "../domain/constants.mjs";
import { AuthError, ForbiddenError, RateLimitError } from "../domain/errors.mjs";
import { query, queryOne } from "../infrastructure/db.mjs";
import {
  hashOpaqueToken,
  safeEqual,
  verifyAdminSessionToken,
} from "../infrastructure/crypto.mjs";
import { checkRateLimit } from "../infrastructure/rate-limiter.mjs";
import { getEngineSetting } from "../application/settings-service.mjs";
import { writeAuditLog } from "../application/analytics-service.mjs";

export const ADMIN_SESSION_COOKIE = "ossz_ai_admin_session";

/** Strips dangerous control characters while leaving UTF-8 text intact. */
export function sanitizeString(raw, maxLen = 4000) {
  return String(raw ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, maxLen);
}

/**
 * Authenticates external REST API v1 client requests using a scoped SHA-256
 * hashed client API key sent via `Authorization: Bearer <key>` or `X-AI-Engine-Key`.
 */
export async function requireClientApiKey(ctx, requiredScope = null) {
  const authHeader = String(ctx.req.headers.authorization || "").trim();
  const customHeader = String(ctx.req.headers["x-ai-engine-key"] || "").trim();
  let rawKey = "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    rawKey = authHeader.slice(7).trim();
  } else if (customHeader) {
    rawKey = customHeader;
  }

  // Enforce per-IP baseline rate limit even on failed auth attempts
  const ipLimit = Math.max(
    5,
    Number(await getEngineSetting("rate_limit_ip_per_min", config.rateLimits.ipPerMin)) || 60,
  );
  const ipRl = checkRateLimit("api-ip", ctx.ip, ipLimit, 60_000);
  ctx.res.setHeader("X-RateLimit-Limit", String(ipRl.limit));
  ctx.res.setHeader("X-RateLimit-Remaining", String(ipRl.remaining));
  if (!ipRl.allowed) {
    await writeAuditLog({
      requestId: ctx.requestId,
      actorType: "anonymous",
      action: "api.rate_limited.ip",
      ipAddress: ctx.ip,
      detail: { path: ctx.pathname },
    });
    throw new RateLimitError(ipRl.retryAfterSec);
  }

  if (!rawKey) {
    await writeAuditLog({
      requestId: ctx.requestId,
      actorType: "anonymous",
      action: "api.auth_missing",
      ipAddress: ctx.ip,
      detail: { path: ctx.pathname },
    });
    throw new AuthError("Missing API key. Supply Authorization: Bearer <key> or X-AI-Engine-Key.");
  }

  const keyHash = hashOpaqueToken(rawKey);
  const row = await queryOne(
    `SELECT
       k.id AS key_id, k.label AS key_label, k.key_prefix, k.key_last4, k.scopes,
       k.is_active AS key_active, k.expires_at,
       a.id AS app_id, a.slug AS app_slug, a.name AS app_name,
       a.rate_limit_per_min, a.default_locale, a.escalation_config,
       a.allowed_origins, a.is_active AS app_active
     FROM ai_client_api_keys k
     INNER JOIN ai_client_apps a ON a.id = k.client_app_id
     WHERE k.key_hash = $1
     LIMIT 1`,
    [keyHash],
  );

  if (!row || !row.key_active || !row.app_active) {
    await writeAuditLog({
      requestId: ctx.requestId,
      actorType: "anonymous",
      action: "api.auth_invalid",
      ipAddress: ctx.ip,
      detail: { path: ctx.pathname },
    });
    throw new AuthError("Invalid or revoked API key.");
  }

  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    throw new AuthError("API key has expired.");
  }

  const scopes = Array.isArray(row.scopes) ? row.scopes : [];
  if (requiredScope && !scopes.includes(requiredScope) && !scopes.includes("*")) {
    await writeAuditLog({
      requestId: ctx.requestId,
      actorType: "client_api",
      actorId: String(row.key_id),
      actorLabel: `${row.app_slug}:${row.key_label}`,
      action: "api.scope_denied",
      ipAddress: ctx.ip,
      detail: { requiredScope, path: ctx.pathname },
    });
    throw new ForbiddenError(`API key lacks required scope "${requiredScope}".`);
  }

  // Per-client rate limit
  const clientRl = checkRateLimit(
    "api-client",
    `app:${row.app_id}`,
    Math.max(10, row.rate_limit_per_min || config.rateLimits.clientPerMin),
    60_000,
  );
  if (!clientRl.allowed) {
    throw new RateLimitError(clientRl.retryAfterSec, "Client application rate limit exceeded.");
  }

  // Update last_used_at asynchronously (non-blocking)
  void query("UPDATE ai_client_api_keys SET last_used_at = NOW() WHERE id = $1", [row.key_id]).catch(
    () => {},
  );

  return {
    keyId: row.key_id,
    keyLabel: row.key_label,
    scopes,
    clientApp: {
      id: row.app_id,
      slug: row.app_slug,
      name: row.app_name,
      default_locale: row.default_locale || "en",
      escalation_config: row.escalation_config ?? {},
      allowed_origins: row.allowed_origins ?? [],
    },
  };
}

export async function enforceSessionRateLimit(ctx, sessionKey) {
  if (!sessionKey) return;
  const limit = Math.max(
    2,
    Number(await getEngineSetting("rate_limit_session_per_min", config.rateLimits.sessionPerMin)) ||
      25,
  );
  const rl = checkRateLimit("api-session", sessionKey, limit, 60_000);
  if (!rl.allowed) {
    throw new RateLimitError(rl.retryAfterSec, "Too many messages sent. Please pause briefly.");
  }
}

/**
 * Authenticates Admin Dashboard requests using signed HttpOnly cookie +
 * CSRF token validation on state-changing HTTP methods.
 */
export async function requireAdminSession(ctx, minimumRole = "viewer") {
  const token = ctx.cookies[ADMIN_SESSION_COOKIE];
  const session = verifyAdminSessionToken(token);
  if (!session) {
    throw new AuthError("Admin session required. Please sign in at /admin.");
  }

  const admin = await queryOne(
    "SELECT id, email, full_name, role, is_active FROM ai_admin_users WHERE id = $1 LIMIT 1",
    [session.uid],
  );
  if (!admin || !admin.is_active) {
    throw new AuthError("Admin account is inactive or no longer exists.");
  }

  // CSRF check on mutating requests (POST, PUT, PATCH, DELETE)
  if (!["GET", "HEAD", "OPTIONS"].includes(ctx.method)) {
    const providedCsrf = String(ctx.req.headers["x-csrf-token"] || "").trim();
    if (!providedCsrf || !safeEqual(providedCsrf, session.csrf)) {
      throw new ForbiddenError("Invalid or missing CSRF token.");
    }
  }

  const userRank = ROLE_RANK[admin.role] ?? 0;
  const reqRank = ROLE_RANK[minimumRole] ?? 99;
  if (userRank < reqRank) {
    throw new ForbiddenError(`Role "${minimumRole}" or higher is required for this action.`);
  }

  return { admin, csrf: session.csrf };
}

export function isRequestHttps(req) {
  if (config.cookieSecure === "true" || config.cookieSecure === "1") return true;
  if (config.cookieSecure === "false" || config.cookieSecure === "0") return false;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https";
}

export function buildAdminCookieHeader(req, token, maxAgeSec) {
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.trunc(maxAgeSec))}`,
  ];
  if (isRequestHttps(req)) parts.push("Secure");
  return parts.join("; ");
}
