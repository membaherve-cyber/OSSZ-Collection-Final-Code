import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ENGINE_ROOT = path.resolve(__dirname, "..", "..");

dotenv.config({ path: path.join(ENGINE_ROOT, ".env"), quiet: true });

function parseIntEnv(key, fallback, min = 0, max = 10_000_000) {
  const raw = process.env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseOrigins(raw) {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

/**
 * Resolves a validated 32-byte encryption key buffer.
 * Fails loudly in production if AI_ENCRYPTION_KEY is missing.
 */
function resolveSecretHex(envKey, ephemeralLabel) {
  const raw = (process.env[envKey] ?? "").trim();
  if (raw) {
    if (/^[a-f0-9]{64}$/i.test(raw)) return raw.toLowerCase();
    // Derive deterministic 32-byte key via SHA-256 for strong passphrase inputs (>= 24 chars)
    if (raw.length >= 24) {
      return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
    }
    throw new Error(`${envKey} must be a 64-character hex string or at least 24 characters long.`);
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(`${envKey} is required in production. Generate with: openssl rand -hex 32`);
  }
  // Safe deterministic dev-only derivation (never used in production)
  return crypto
    .createHash("sha256")
    .update(`ossz-ai-engine-dev-${ephemeralLabel}-${ENGINE_ROOT}`)
    .digest("hex");
}

export function loadConfig() {
  const nodeEnv = String(process.env.NODE_ENV || "development").toLowerCase();
  const dbUrl = (
    process.env.AI_DATABASE_URL ||
    "postgresql://postgres:postgres@127.0.0.1:5432/ossz_ai_engine"
  ).trim();

  // Safety guard: refuse to connect directly to the OSSZ business database `app_db`
  try {
    const parsed = new URL(dbUrl);
    const dbName = parsed.pathname.replace(/^\/+/, "").toLowerCase();
    if (dbName === "app_db" && process.env.AI_ALLOW_SHARED_DB !== "1") {
      throw new Error(
        "Architectural violation: AI_DATABASE_URL must point to an independent database, NOT OSSZ business database 'app_db'.",
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Architectural violation")) {
      throw err;
    }
  }

  return {
    nodeEnv,
    isProd: nodeEnv === "production",
    host: process.env.AI_ENGINE_HOST || "127.0.0.1",
    // Standard PORT (set by cPanel "Setup Node.js App" / Passenger / PaaS hosts)
    // wins when present; otherwise the engine's own setting, else 4100.
    port: parseIntEnv("PORT", parseIntEnv("AI_ENGINE_PORT", 4100, 1, 65535), 1, 65535),
    publicUrl: (process.env.AI_ENGINE_PUBLIC_URL || "http://127.0.0.1:4100").replace(/\/+$/, ""),
    databaseUrl: dbUrl,
    databaseSsl: (process.env.AI_DATABASE_SSL || "auto").toLowerCase(),
    databasePoolMax: parseIntEnv("AI_DATABASE_POOL_MAX", 15, 1, 100),
    encryptionKeyHex: resolveSecretHex("AI_ENCRYPTION_KEY", "enc"),
    sessionSecretHex: resolveSecretHex("AI_SESSION_SECRET", "sess"),
    encryptionKeyConfigured: Boolean((process.env.AI_ENCRYPTION_KEY ?? "").trim()),
    sessionSecretConfigured: Boolean((process.env.AI_SESSION_SECRET ?? "").trim()),
    providers: {
      groqBaseUrl: (process.env.GROQ_API_BASE_URL || "https://api.groq.com/openai/v1").replace(
        /\/+$/,
        "",
      ),
      geminiBaseUrl: (
        process.env.GEMINI_API_BASE_URL || "https://generativelanguage.googleapis.com/v1beta"
      ).replace(/\/+$/, ""),
    },
    orchestration: {
      maxAttemptsPerRequest: parseIntEnv("AI_MAX_ATTEMPTS_PER_REQUEST", 4, 1, 16),
      requestTimeoutMs: parseIntEnv("AI_REQUEST_TIMEOUT_MS", 20000, 500, 120000),
      totalDeadlineMs: parseIntEnv("AI_TOTAL_DEADLINE_MS", 45000, 1000, 180000),
      backoffBaseMs: parseIntEnv("AI_BACKOFF_BASE_MS", 250, 0, 10000),
      backoffCapMs: parseIntEnv("AI_BACKOFF_CAP_MS", 2500, 0, 30000),
      cbFailureThreshold: parseIntEnv("AI_CB_FAILURE_THRESHOLD", 5, 1, 50),
      cbWindowSeconds: parseIntEnv("AI_CB_WINDOW_SECONDS", 60, 5, 3600),
      cbCooldownSeconds: parseIntEnv("AI_CB_COOLDOWN_SECONDS", 60, 1, 3600),
      cbHalfOpenSuccessThreshold: parseIntEnv("AI_CB_HALF_OPEN_SUCCESS_THRESHOLD", 2, 1, 10),
    },
    conversation: {
      defaultHistoryLimit: parseIntEnv("AI_DEFAULT_HISTORY_LIMIT", 12, 2, 60),
      summarizeAfterMessages: parseIntEnv("AI_SUMMARIZE_AFTER_MESSAGES", 16, 4, 120),
      ttlDays: parseIntEnv("AI_CONVERSATION_TTL_DAYS", 30, 1, 365),
      logRetentionDays: parseIntEnv("AI_LOG_RETENTION_DAYS", 90, 1, 730),
    },
    corsAllowedOrigins: parseOrigins(
      process.env.AI_CORS_ALLOWED_ORIGINS ||
        "http://localhost:3000,http://127.0.0.1:3000,https://osszcollection.com,https://www.osszcollection.com",
    ),
    rateLimits: {
      clientPerMin: parseIntEnv("AI_RATE_LIMIT_CLIENT_PER_MIN", 120, 5, 10000),
      ipPerMin: parseIntEnv("AI_RATE_LIMIT_IP_PER_MIN", 60, 5, 10000),
      sessionPerMin: parseIntEnv("AI_RATE_LIMIT_SESSION_PER_MIN", 25, 2, 1000),
      adminLoginPer15Min: parseIntEnv("AI_ADMIN_LOGIN_MAX_PER_15MIN", 10, 3, 200),
    },
    logLevel: (process.env.AI_LOG_LEVEL || "info").toLowerCase(),
    logToFile: process.env.AI_LOG_TO_FILE !== "false",
    cookieSecure: (process.env.AI_COOKIE_SECURE || "auto").toLowerCase(),
    storageDir: path.join(ENGINE_ROOT, "storage"),
  };
}

export const config = loadConfig();
