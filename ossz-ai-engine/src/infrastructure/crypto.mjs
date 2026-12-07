import crypto from "node:crypto";
import { config } from "../config/env.mjs";

const ENC_PREFIX = "v1:aes256gcm:";

function getEncKey() {
  return Buffer.from(config.encryptionKeyHex, "hex");
}

function getSessionKey() {
  return Buffer.from(config.sessionSecretHex, "hex");
}

/**
 * Encrypts an API key or sensitive secret at rest using authenticated AES-256-GCM.
 * Format: v1:aes256gcm:<iv_base64url>:<tag_base64url>:<ciphertext_base64url>
 */
export function encryptSecret(plaintext) {
  const clean = String(plaintext ?? "").trim();
  if (!clean) throw new Error("Cannot encrypt empty secret.");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncKey(), iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

/**
 * Decrypts a stored AES-256-GCM secret strictly inside server-side execution paths.
 */
export function decryptSecret(stored) {
  const raw = String(stored ?? "");
  if (!raw.startsWith(ENC_PREFIX)) {
    throw new Error("Invalid encrypted credential envelope.");
  }
  const body = raw.slice(ENC_PREFIX.length);
  const parts = body.split(":");
  if (parts.length !== 3) {
    throw new Error("Corrupted encrypted credential envelope.");
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, "base64url");
  const tag = Buffer.from(tagB64, "base64url");
  const data = Buffer.from(dataB64, "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", getEncKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

/**
 * Computes a keyed HMAC-SHA256 fingerprint for duplicate detection without storing plaintext.
 */
export function fingerprintSecret(plaintext) {
  return crypto
    .createHmac("sha256", getEncKey())
    .update(String(plaintext ?? "").trim(), "utf8")
    .digest("hex");
}

/**
 * Extracts safe prefix & last4 slices for masked display (e.g., gsk_••••9a4f).
 */
export function extractKeyMaskParts(plaintext) {
  const s = String(plaintext ?? "").trim();
  if (s.length <= 8) {
    return { prefix: s.slice(0, 2) || "***", last4: s.slice(-2) || "**" };
  }
  const prefix = s.startsWith("gsk_")
    ? "gsk_"
    : s.startsWith("AIza")
      ? "AIza"
      : s.startsWith("ossz_ai_")
        ? "ossz_ai_"
        : s.slice(0, 4);
  return { prefix: prefix.slice(0, 12), last4: s.slice(-4) };
}

export function formatMaskedKey(prefix, last4) {
  return `${prefix || "key_"}••••••••••••${last4 || "****"}`;
}

/** Hash passwords using Node scrypt + 16-byte random salt. */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  const [salt, keyHex] = String(storedHash ?? "").split(":");
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const stored = Buffer.from(keyHex, "hex");
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

/** Generate a scoped client API key (plaintext returned once at creation). */
export function generateClientApiKey() {
  const random = crypto.randomBytes(24).toString("base64url");
  const plaintext = `ossz_ai_${random}`;
  const hash = hashOpaqueToken(plaintext);
  const { prefix, last4 } = extractKeyMaskParts(plaintext);
  return { plaintext, hash, prefix, last4 };
}

export function hashOpaqueToken(raw) {
  return crypto.createHash("sha256").update(String(raw ?? "").trim(), "utf8").digest("hex");
}

/** Signed Admin Dashboard session token with embedded expiry (exp). */
export function createAdminSessionToken(adminUserId, ttlSeconds = 60 * 60 * 12) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const nonce = crypto.randomBytes(12).toString("hex");
  const csrf = crypto.randomBytes(16).toString("hex");
  const payload = Buffer.from(
    JSON.stringify({ uid: adminUserId, exp, nonce, csrf }),
    "utf8",
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSessionKey())
    .update(payload)
    .digest("base64url");
  return { token: `${payload}.${sig}`, csrf, exp };
}

export function verifyAdminSessionToken(rawToken) {
  if (!rawToken || typeof rawToken !== "string") return null;
  const dot = rawToken.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = rawToken.slice(0, dot);
  const sig = rawToken.slice(dot + 1);
  const expected = crypto
    .createHmac("sha256", getSessionKey())
    .update(payload)
    .digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!parsed || !Number.isInteger(parsed.uid) || parsed.uid <= 0) return null;
    if (!Number.isFinite(parsed.exp) || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ""), "utf8");
  const bb = Buffer.from(String(b ?? ""), "utf8");
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Scrubs any known API key format, Bearer header, or x-goog-api-key header from strings
 * before logging or persisting error messages.
 */
export function redactSecrets(input) {
  let str = typeof input === "string" ? input : JSON.stringify(input ?? "");
  if (!str) return "";
  str = str.replace(/\bgsk_[A-Za-z0-9_-]{8,}\b/g, "gsk_[REDACTED]");
  str = str.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, "AIza[REDACTED]");
  str = str.replace(/\bossz_ai_[A-Za-z0-9_-]{8,}\b/g, "ossz_ai_[REDACTED]");
  str = str.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-[REDACTED]");
  str = str.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[REDACTED]");
  str = str.replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]");
  str = str.replace(/("?(?:api[_-]?key|x-goog-api-key|authorization|password|secret|encrypted_secret)"?\s*[:=]\s*"?)[^",}\s]+/gi, "$1[REDACTED]");
  return str;
}
