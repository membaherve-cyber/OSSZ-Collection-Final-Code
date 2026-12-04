import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import {
  SESSION_COOKIE,
  buildSessionToken,
  cookieFlags,
  hashPassword,
  isCrossSiteEnabled,
} from "@/lib/auth";
import { mergeGuestCart, resolvePostAuthTarget } from "@/lib/auth-helpers";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = checkRateLimit("auth-register", ip, 12, 15 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { ok: false, message: "Too many registration attempts. Please try again shortly." },
        {
          status: 429,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": String(rl.retryAfterSec),
          },
        },
      );
    }

    let email = "";
    let password = "";
    let fullName = "";
    let phone = "";
    let next = "/account";

    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as Record<string, unknown>;
      email = String(body.email ?? "").trim().toLowerCase();
      password = String(body.password ?? "");
      fullName = String(body.fullName ?? "").trim();
      phone = String(body.phone ?? "").trim();
      next = String(body.next ?? "/account");
    } else {
      const form = await request.formData();
      email = String(form.get("email") ?? "").trim().toLowerCase();
      password = String(form.get("password") ?? "");
      fullName = String(form.get("fullName") ?? "").trim();
      phone = String(form.get("phone") ?? "").trim();
      next = String(form.get("next") ?? "/account");
    }

    if (!email || !password || password.length < 6) {
      return NextResponse.json(
        { ok: false, message: "Please enter an email and a password of at least 6 characters." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing[0]) {
      return NextResponse.json(
        { ok: false, message: "An account with that email already exists. Please sign in." },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    const inserted = await db
      .insert(users)
      .values({ email, phone, fullName, passwordHash: hashPassword(password), role: "customer" })
      .returning();

    const created = inserted[0];
    await mergeGuestCart(created.id);

    const redirectTo = resolvePostAuthTarget(next, "customer");
    const token = buildSessionToken(created.id);
    const flags = await cookieFlags();

    const response = NextResponse.json(
      {
        ok: true,
        message: "Account created.",
        redirectTo,
        ...(isCrossSiteEnabled() ? { sessionToken: token } : {}),
        user: {
          id: created.id,
          email: created.email,
          fullName: created.fullName,
          role: "customer",
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );

    response.cookies.set(SESSION_COOKIE, token, {
      httpOnly: true,
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
      sameSite: flags.sameSite,
      secure: flags.secure,
      ...(flags.partitioned ? { partitioned: true } : {}),
    });

    return response;
  } catch (error) {
    console.error("[ossz] /api/auth/register error:", error);
    return NextResponse.json(
      { ok: false, message: "Could not create your account. Please try again." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
