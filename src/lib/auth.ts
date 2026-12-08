import { cache } from "react";
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";

export const SESSION_COOKIE = "ossz_session";
export const GUEST_COOKIE = "ossz_guest";
export const SESSION_HEADER = "x-ossz-session";
const NEXT_PATH_HEADER = "x-ossz-next";

/**
 * Builds a safe `/login?next=...` redirect URL preserving the exact requested
 * internal route & query string (set by `src/proxy.ts`) so navigating or
 * refreshing inside `/admin/*` or `/account/*` never bounces back to `/admin`.
 */
export async function getLoginRedirectUrl(fallback: string): Promise<string> {
  try {
    const hdrs = await headers();
    const raw = hdrs.get(NEXT_PATH_HEADER)?.trim() ?? "";
    const isSafe =
      raw.startsWith("/") &&
      !raw.startsWith("//") &&
      !raw.startsWith("/\\") &&
      !raw.startsWith("/login") &&
      !raw.startsWith("/api/");
    const target = isSafe ? raw : fallback;
    return `/login?next=${encodeURIComponent(target)}`;
  } catch {
    return `/login?next=${encodeURIComponent(fallback)}`;
  }
}

/**
 * Enabled by default so preview/embed iframes work out of the box.
 * Set `COOKIE_CROSS_SITE=0` in standalone production to strictly disable
 * cross-site cookies and the embedded-frame header fallback.
 */
export function isCrossSiteEnabled(): boolean {
  return process.env.COOKIE_CROSS_SITE !== "0";
}

let warnedMissingSecret = false;

/**
 * Session-signing secret read dynamically at runtime so rotating SESSION_SECRET
 * immediately invalidates old cookies without relying on build-time evaluation.
 */
function getSecret(): string {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === "production") {
    // Fail closed in production: a missing SESSION_SECRET would silently make
    // every signed session forgeable. Refuse to issue/verify sessions instead.
    throw new Error(
      "SESSION_SECRET is not set. Refusing to start session handling with the insecure built-in default. " +
        "Set SESSION_SECRET in your host's environment variables (generate with `openssl rand -hex 32`).",
    );
  }
  return "ossz-collections-douala-dev-secret";
}

export type Role = "customer" | "uploader" | "staff" | "admin";

export type SessionUser = {
  id: number;
  email: string;
  fullName: string;
  phone: string | null;
  role: Role;
};


/**
 * Protocol- and iframe-aware cookie flags.
 *
 * Preview and embed tools often host the site inside a cross-origin HTTPS
 * iframe. Modern browsers (Chrome, Edge, Brave, Firefox) block plain
 * `SameSite=None; Secure` third-party cookies unless they also carry the
 * `Partitioned` (CHIPS) attribute. Over top-level HTTPS tabs, `Partitioned`
 * cookies also work normally (keyed to the top-level origin).
 *
 * Over plain-HTTP localhost (`http://127.0.0.1:3000` / `http://localhost:3000`)
 * browsers reject `Secure` cookies, so we automatically fall back to `lax`
 * without `secure`.
 */
export async function cookieFlags() {
  const hdrs = await headers();
  const forwardedProto = hdrs.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const origin = hdrs.get("origin") ?? "";
  const referer = hdrs.get("referer") ?? "";
  const host = (hdrs.get("x-forwarded-host") ?? hdrs.get("host") ?? "").split(",")[0].trim();
  const isLocalHost = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?$/i.test(host);

  const isHttps =
    forwardedProto === "https" ||
    origin.startsWith("https://") ||
    referer.startsWith("https://") ||
    process.env.VERCEL === "1" ||
    (host !== "" && !isLocalHost && forwardedProto !== "http");

  if (!isHttps) {
    return { sameSite: "lax" as const, secure: false, partitioned: false };
  }

  return isCrossSiteEnabled()
    ? { sameSite: "none" as const, secure: true, partitioned: true }
    : { sameSite: "lax" as const, secure: true, partitioned: false };
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, key] = stored.split(":");
  if (!salt || !key) return false;
  const derived = scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, "hex");
  if (keyBuf.length !== derived.length) return false;
  return timingSafeEqual(derived, keyBuf);
}

function sign(value: string): string {
  return createHmac("sha256", getSecret()).update(value).digest("hex").slice(0, 32);
}

function safeSigEqual(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Generates a unique, freshly signed session token on every authentication
 * (`<userId>.<nonce>.<hmac>`), preventing session fixation and ensuring cookie
 * regeneration on every sign-in.
 */
export function buildSessionToken(userId: number): string {
  const nonce = randomBytes(8).toString("hex");
  const payload = `${userId}.${nonce}`;
  return `${payload}.${sign(payload)}`;
}

/** HMAC-signs an arbitrary JSON payload for tamper-proof HttpOnly cookies. */
export function signJsonPayload(data: unknown): string {
  const encoded = Buffer.from(JSON.stringify(data), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded)}`;
}

/** Verifies and parses an HMAC-signed JSON payload cookie using timingSafeEqual. */
export function verifyJsonPayload<T>(raw: string | undefined): T | null {
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const encoded = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  if (!encoded || !signature || !safeSigEqual(sign(encoded), signature)) return null;
  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

export async function createSession(userId: number) {
  const token = buildSessionToken(userId);
  const flags = await cookieFlags();
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
    sameSite: flags.sameSite,
    secure: flags.secure,
    ...(flags.partitioned ? { partitioned: true } : {}),
  });
}

export async function destroySession() {
  const flags = await cookieFlags();
  const jar = await cookies();
  jar.set(SESSION_COOKIE, "", {
    httpOnly: true,
    path: "/",
    maxAge: 0,
    sameSite: flags.sameSite,
    secure: flags.secure,
    ...(flags.partitioned ? { partitioned: true } : {}),
  });
}

function parseValidSessionUserId(raw: string | undefined): number | null {
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 3) return null;
  const [userIdPart, nonce, signature] = parts;
  if (!userIdPart || !nonce || !signature) return null;
  const payload = `${userIdPart}.${nonce}`;
  if (!safeSigEqual(sign(payload), signature)) return null;
  const id = Number(userIdPart);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export type SessionSource = "cookie" | "header" | "query" | null;

export type SessionContext = {
  user: SessionUser | null;
  via: SessionSource;
};

/**
 * Resolves the authenticated user once per request (React `cache()`).
 * Primary source is the signed `HttpOnly` cookie. When an embedded preview
 * iframe blocks third-party cookies (and `COOKIE_CROSS_SITE !== "0"`), falls
 * back to the identically HMAC-signed token from `x-ossz-session` (including
 * internal forwarding from `src/proxy.ts` for `_os` query params) or
 * `Authorization: Bearer`.
 */
export const getSessionContext = cache(async (): Promise<SessionContext> => {
  const jar = await cookies();
  const candidates = jar.getAll(SESSION_COOKIE);
  let id: number | null = null;
  let via: SessionSource = null;

  for (let i = candidates.length - 1; i >= 0; i--) {
    id = parseValidSessionUserId(candidates[i]?.value);
    if (id !== null) {
      via = "cookie";
      break;
    }
  }

  if (id === null && isCrossSiteEnabled()) {
    const hdrs = await headers();
    const headerToken = hdrs.get(SESSION_HEADER)?.trim();
    const headerId = parseValidSessionUserId(headerToken);
    if (headerId !== null) {
      id = headerId;
      via = hdrs.get("x-ossz-session-source") === "query" ? "query" : "header";
    }
  }

  if (id === null) return { user: null, via: null };
  const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
  const found = rows[0];
  if (!found) return { user: null, via: null };
  return {
    via,
    user: {
      id: found.id,
      email: found.email,
      fullName: found.fullName,
      phone: found.phone,
      role: found.role as Role,
    },
  };
});

/**
 * Called by the header, the account/admin layouts and individual pages on the
 * same render. `cache()` keeps that to a single lookup per request.
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const ctx = await getSessionContext();
  return ctx.user;
});

const RANK: Record<Role, number> = { customer: 0, uploader: 1, staff: 2, admin: 3 };

export function hasAtLeast(role: Role, minimum: Role): boolean {
  return RANK[role] >= RANK[minimum];
}

/** Back-office access: uploader, staff and admin all reach /admin, with different menus. */
export function canEnterBackOffice(role: Role): boolean {
  return role === "uploader" || role === "staff" || role === "admin";
}

export function canManageCatalogue(role: Role): boolean {
  return role === "uploader" || role === "admin";
}

export function canFulfilOrders(role: Role): boolean {
  return role === "staff" || role === "admin";
}

export function isAdmin(role: Role): boolean {
  return role === "admin";
}

/** Stable anonymous id used for guest carts and concierge sessions. */
export async function getGuestId(): Promise<string> {
  const jar = await cookies();
  const existing = jar.get(GUEST_COOKIE)?.value;
  if (existing) return existing;
  const fresh = randomBytes(12).toString("hex");
  const flags = await cookieFlags();
  jar.set(GUEST_COOKIE, fresh, {
    httpOnly: true,
    path: "/",
    maxAge: 60 * 60 * 24 * 90,
    sameSite: flags.sameSite,
    secure: flags.secure,
    ...(flags.partitioned ? { partitioned: true } : {}),
  });
  return fresh;
}

export async function peekGuestId(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(GUEST_COOKIE)?.value ?? null;
}
