import fs from "node:fs";
import path from "node:path";
import { config } from "../config/env.mjs";
import { redactSecrets } from "./crypto.mjs";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const minLevel = LEVELS[config.logLevel] ?? LEVELS.info;
const logDir = path.join(config.storageDir, "logs");

function ensureLogDir() {
  if (!config.logToFile) return;
  try {
    fs.mkdirSync(logDir, { recursive: true });
  } catch {
    // non-fatal if filesystem is read-only
  }
}
ensureLogDir();

function sanitizeMeta(value, depth = 0) {
  if (depth > 4) return "[truncated]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactSecrets(value).slice(0, 1000);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 30).map((v) => sanitizeMeta(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(api[_-]?key|secret|password|encrypted_secret|authorization|x-goog-api-key|token)$/i.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeMeta(v, depth + 1);
      }
    }
    return out;
  }
  return redactSecrets(String(value));
}

function write(level, message, meta = {}) {
  if ((LEVELS[level] ?? 20) < minLevel) return;
  const record = {
    ts: new Date().toISOString(),
    level,
    service: "ossz-ai-engine",
    msg: redactSecrets(String(message ?? "")).slice(0, 600),
    ...(meta && Object.keys(meta).length > 0 ? { meta: sanitizeMeta(meta) } : {}),
  };
  const line = `${JSON.stringify(record)}\n`;

  if (level === "error") {
    process.stderr.write(line);
  } else if (process.env.AI_LOG_SILENT_STDOUT !== "1") {
    process.stdout.write(line);
  }

  if (config.logToFile) {
    const day = record.ts.slice(0, 10);
    const filePath = path.join(logDir, `ai-engine-${day}.log`);
    fs.appendFile(filePath, line, "utf8", () => {});
  }
}

export const logger = {
  debug: (msg, meta) => write("debug", msg, meta),
  info: (msg, meta) => write("info", msg, meta),
  warn: (msg, meta) => write("warn", msg, meta),
  error: (msg, meta) => write("error", msg, meta),
  logDir,
};
