import crypto from "node:crypto";
import { config } from "../config/env.mjs";
import { AppHttpError, ValidationError } from "../domain/errors.mjs";
import { logger } from "../infrastructure/logger.mjs";
import { redactSecrets } from "../infrastructure/crypto.mjs";
import { getEngineSetting } from "../application/settings-service.mjs";

const MAX_JSON_BYTES = 1 * 1024 * 1024; // 1 MB
const MAX_UPLOAD_BYTES = 6 * 1024 * 1024; // 6 MB

export function compilePathPattern(pattern) {
  const paramNames = [];
  const escaped = pattern
    .replace(/[.+*?^${}()|[\]\\]/g, "\\$&")
    .replace(/\\\{([a-zA-Z0-9_]+)\\\}/g, (_m, name) => {
      paramNames.push(name);
      return "([^/]+)";
    });
  return { regex: new RegExp(`^${escaped}$`), paramNames };
}

export function getClientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim().slice(0, 64);
  }
  const real = req.headers["x-real-ip"];
  if (typeof real === "string" && real.trim()) return real.trim().slice(0, 64);
  return String(req.socket?.remoteAddress || "127.0.0.1").slice(0, 64);
}

export function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export async function readRawBody(req, maxBytes = MAX_JSON_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new AppHttpError(413, "PAYLOAD_TOO_LARGE", `Request body exceeds ${Math.round(maxBytes / 1024)} KB limit.`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody(req, { optional = false } = {}) {
  const buf = await readRawBody(req, MAX_JSON_BYTES);
  const text = buf.toString("utf8").trim();
  if (!text) {
    if (optional) return {};
    throw new ValidationError("JSON request body is required.");
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ValidationError("Request body must be a JSON object.");
    }
    return parsed;
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError("Invalid JSON syntax in request body.");
  }
}

/**
 * Parses a multipart/form-data upload cleanly using native Buffer scanning
 * (zero third-party dependency required).
 */
export async function readMultipartBody(req) {
  const ct = String(req.headers["content-type"] || "");
  const match = ct.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!match) {
    throw new ValidationError("Missing multipart boundary header.");
  }
  const boundary = match[1] || match[2];
  const raw = await readRawBody(req, MAX_UPLOAD_BYTES);
  const delim = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from("\r\n\r\n");

  const fields = {};
  const files = {};

  let pos = raw.indexOf(delim);
  while (pos !== -1) {
    pos += delim.length;
    if (raw.subarray(pos, pos + 2).toString("ascii") === "--") break;
    if (raw.subarray(pos, pos + 2).toString("ascii") === "\r\n") pos += 2;
    const next = raw.indexOf(delim, pos);
    if (next === -1) break;
    const part = raw.subarray(pos, next - 2); // strip trailing CRLF
    const sepIdx = part.indexOf(headerSep);
    if (sepIdx !== -1) {
      const headerStr = part.subarray(0, sepIdx).toString("utf8");
      const contentBuf = part.subarray(sepIdx + 4);
      const disp = headerStr.match(/content-disposition:\s*form-data;([^\r\n]+)/i)?.[1] || "";
      const name = disp.match(/name="([^"]+)"/i)?.[1];
      const filename = disp.match(/filename="([^"]*)"/i)?.[1];
      const mimeType =
        headerStr.match(/content-type:\s*([^\r\n;]+)/i)?.[1]?.trim() ||
        "application/octet-stream";
      if (name) {
        if (filename !== undefined) {
          files[name] = { filename, mimeType, buffer: Buffer.from(contentBuf) };
        } else {
          fields[name] = contentBuf.toString("utf8");
        }
      }
    }
    pos = next;
  }
  return { fields, files };
}

export function setSecurityHeaders(res, requestId) {
  res.setHeader("X-Request-Id", requestId);
  res.setHeader("X-API-Version", "1.0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Cache-Control", "no-store");
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(JSON.stringify(payload));
}

export function sendHtml(res, status, html) {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'",
  );
  res.end(html);
}

export function sendCsv(res, filename, rows, headers) {
  const esc = (v) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const cols = rows.length > 0 ? Object.keys(rows[0]) : headers;
  const csv =
    "\uFEFF" +
    [cols.map(esc).join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.end(csv);
}

/** Strict CORS handler honoring configured origin allowlist (no wildcard with credentials). */
async function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!origin) return;
  const normalized = String(origin).trim().replace(/\/+$/, "");
  let allowed = config.corsAllowedOrigins;
  try {
    const dbOrigins = await getEngineSetting("cors_allowed_origins", null);
    if (Array.isArray(dbOrigins) && dbOrigins.length > 0) {
      allowed = dbOrigins.map((o) => String(o).trim().replace(/\/+$/, "")).filter(Boolean);
    }
  } catch {
    // fallback to env allowlist
  }
  if (allowed.includes(normalized)) {
    res.setHeader("Access-Control-Allow-Origin", normalized);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-AI-Engine-Key, X-Session-Id, X-Customer-Id, X-Request-Id, X-CSRF-Token",
    );
    res.setHeader("Access-Control-Expose-Headers", "X-Request-Id, X-API-Version, Retry-After");
    res.setHeader("Access-Control-Max-Age", "600");
  }
}

export class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const { regex, paramNames } = compilePathPattern(pattern);
    this.routes.push({ method: method.toUpperCase(), pattern, regex, paramNames, handler });
  }

  get(pattern, handler) { this.add("GET", pattern, handler); }
  post(pattern, handler) { this.add("POST", pattern, handler); }
  put(pattern, handler) { this.add("PUT", pattern, handler); }
  patch(pattern, handler) { this.add("PATCH", pattern, handler); }
  delete(pattern, handler) { this.add("DELETE", pattern, handler); }

  async handle(req, res) {
    const incomingId = String(req.headers["x-request-id"] || "").trim();
    const requestId =
      /^[a-zA-Z0-9_-]{8,64}$/.test(incomingId)
        ? incomingId
        : `req_${crypto.randomBytes(10).toString("hex")}`;

    setSecurityHeaders(res, requestId);

    const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = parsedUrl.pathname.replace(/\/+$/, "") || "/";
    const method = (req.method || "GET").toUpperCase();

    if (pathname.startsWith("/api/")) {
      await applyCors(req, res);
      if (method === "OPTIONS") {
        res.statusCode = 204;
        res.end();
        return;
      }
    }

    const ctx = {
      req,
      res,
      requestId,
      method,
      pathname,
      searchParams: parsedUrl.searchParams,
      params: {},
      ip: getClientIp(req),
      cookies: parseCookies(req),
    };

    try {
      for (const route of this.routes) {
        if (route.method !== method) continue;
        const m = route.regex.exec(pathname);
        if (!m) continue;
        const params = {};
        for (let i = 0; i < route.paramNames.length; i += 1) {
          params[route.paramNames[i]] = decodeURIComponent(m[i + 1]);
        }
        ctx.params = params;
        await route.handler(ctx);
        return;
      }

      sendJson(res, 404, {
        success: false,
        request_id: requestId,
        error: {
          code: "ROUTE_NOT_FOUND",
          message: `Endpoint ${method} ${pathname} does not exist.`,
          retryable: false,
        },
      });
    } catch (err) {
      if (res.writableEnded) return;
      if (err instanceof AppHttpError) {
        const extra = {};
        if (err.retryAfterSeconds) extra["Retry-After"] = String(err.retryAfterSeconds);
        sendJson(
          res,
          err.status,
          {
            success: false,
            request_id: requestId,
            error: {
              code: err.code,
              message: redactSecrets(err.message),
              retryable: Boolean(err.retryable),
              ...(err.retryAfterSeconds ? { retry_after_seconds: err.retryAfterSeconds } : {}),
            },
          },
          extra,
        );
        return;
      }

      // PostgreSQL unique violation -> clean 409 without leaking SQL schema
      if (err && err.code === "23505") {
        sendJson(res, 409, {
          success: false,
          request_id: requestId,
          error: {
            code: "CONFLICT",
            message: "A record with that unique value already exists.",
            retryable: false,
          },
        });
        return;
      }

      logger.error("Unhandled HTTP error", {
        requestId,
        method,
        pathname,
        error: redactSecrets(err?.message || String(err)),
      });

      sendJson(res, 500, {
        success: false,
        request_id: requestId,
        error: {
          code: "INTERNAL_ERROR",
          message: "An unexpected internal error occurred.",
          retryable: false,
        },
      });
    }
  }
}
