import { cache } from "react";
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";

const SESSION_COOKIE = "ossz_session";
const GUEST_COOKIE = "ossz_guest";
/**
 * Session-signing secret. A stable per-deployment value is required so sessions
 * survive restarts and are not forgeable. In production we insist on a real
 * secret; locally we fall back to a fixed dev value for convenience.
 */
const SECRET = ((): string => {
  const provided = process.env.SESSION_SECRET;
  if (provided) return provided;

  // Outside production a fixed value keeps the dev server usable across restarts.
  if (process.env.NODE_ENV !== "production") {
    return "ossz-collections-douala-dev-secret";
  }

  /**
   * Never fall back to a known constant in production. A hard-coded signing key
   * is published with the source, which would let anyone mint a valid
   * `ossz_session` cookie for any user id — including administrators.
   *
   * A per-process random key keeps sessions unforgeable even when the operator
   * forgets the variable. The trade-off is deliberate and safe: existing
   * sessions are invalidated on restart rather than left forgeable.
   */
  console.warn(
    "[ossz] SESSION_SECRET is not set — sessions cannot survive a restart. " +
      "Set it in your host's environment variables (openssl rand -hex 32).",
  );
  return randomBytes(32).toString("hex");
})();

export type Role = "customer" | "uploader" | "staff" | "admin";

export type SessionUser = {
  id: number;
  email: string;
  fullName: string;
  phone: string | null;
  role: Role;
};


/**
 * Cookie flags.
 *
 * The site is viewed inside a cross-origin iframe in preview and embed tools.
 * A `SameSite=lax` cookie is not sent on those requests, so a visitor could
 * sign in successfully and still arrive logged out — the redirect worked, the
 * cookie simply never came back.
 *
 * `SameSite=none` fixes that, but browsers only accept it together with
 * `Secure`, which in turn requires HTTPS. That makes the two attributes
 * inseparable: emitting `Secure` on a plain-HTTP origin means the browser
 * silently discards the cookie and sign-in can never stick. Plain-HTTP
 * localhost therefore keeps `lax`, which is correct there anyway (no iframe, no
 * HTTPS).
 *
 * Both decisions are taken from what the request actually carries rather than
 * from a fixed default, so the same deployment signs visitors in whether it is
 * reached over HTTPS in an embed or over plain HTTP directly:
 *
 *   • `x-forwarded-proto` / `Origin` tell us whether the browser will honour a
 *     `Secure` cookie at all.
 *   • `Sec-Fetch-Site: cross-site` is the browser's own word for "this request
 *     came from another origin", which is the only case that needs
 *     `SameSite=none`.
 */
function requestCookieContext(headersList: Headers): { secure: boolean; crossSite: boolean } {
  const proto = (headersList.get("x-forwarded-proto") ?? "").split(",")[0].trim();
  const origin = headersList.get("origin") ?? "";
  const secure = proto === "https" || origin.startsWith("https://");
  const crossSite = headersList.get("sec-fetch-site") === "cross-site";
  return { secure, crossSite };
}

function cookieFlags(ctx: { secure: boolean; crossSite: boolean }) {
  const forced = process.env.COOKIE_CROSS_SITE;
  const crossSite = forced === "0" ? false : forced === "1" ? true : ctx.crossSite;

  // `SameSite=none` is only accepted alongside `Secure`; without a secure
  // origin the browser would drop the cookie entirely, so fall back to `lax`.
  //
  // `Partitioned` (CHIPS) is what actually makes sign-in survive the embedded
  // preview frame. Browsers now block *third-party* cookies outright, and
  // `SameSite=none` alone does not exempt a cookie from that policy — it is
  // still refused. A partitioned cookie is stored in a jar scoped to the
  // top-level site, which is allowed even when third-party cookies are blocked,
  // so the session comes back on the very next request inside the frame.
  if (crossSite && ctx.secure) {
    return { sameSite: "none" as const, secure: true as const, partitioned: true as const };
  }
  return { sameSite: "lax" as const, secure: ctx.secure };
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
  return createHmac("sha256", SECRET).update(value).digest("hex").slice(0, 32);
}

/**
 * Request header used to carry the session token when a cookie cannot — see
 * `src/middleware.ts`. Same value, same signature, same verification.
 */
const SESSION_HEADER = "x-ossz-session";

/** The signed session value, usable as either a cookie or a URL token. */
export function createSessionToken(userId: number): string {
  const payload = String(userId);
  return `${payload}.${sign(payload)}`;
}

export async function createSession(userId: number) {
  const token = createSessionToken(userId);
  const jar = await cookies();
  const ctx = requestCookieContext(await headers());
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
    ...cookieFlags(ctx),
  });

  // Returned so a caller can hand the session back another way when the cookie
  // is destined to be refused (embedded third-party frame).
  return token;
}

export async function destroySession() {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
}

/**
 * Called by the header, the account/admin layouts and individual pages on the
 * same render. `cache()` keeps that to a single lookup per request.
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const jar = await cookies();
  const raw = jar.get(SESSION_COOKIE)?.value ?? (await headers()).get(SESSION_HEADER);
  if (!raw) return null;
  const [payload, signature] = raw.split(".");
  if (!payload || !signature || sign(payload) !== signature) return null;
  const id = Number(payload);
  if (!Number.isFinite(id)) return null;
  const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
  const found = rows[0];
  if (!found) return null;
  return {
    id: found.id,
    email: found.email,
    fullName: found.fullName,
    phone: found.phone,
    role: found.role as Role,
  };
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
  const ctx = requestCookieContext(await headers());
  jar.set(GUEST_COOKIE, fresh, {
    httpOnly: true,
    path: "/",
    maxAge: 60 * 60 * 24 * 90,
    ...cookieFlags(ctx),
  });
  return fresh;
}

export async function peekGuestId(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(GUEST_COOKIE)?.value ?? null;
}
