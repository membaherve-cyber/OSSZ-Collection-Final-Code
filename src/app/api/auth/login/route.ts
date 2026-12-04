import { NextResponse } from "next/server";
import {
  SESSION_COOKIE,
  buildSessionToken,
  cookieFlags,
  isCrossSiteEnabled,
  verifyPassword,
  type Role,
} from "@/lib/auth";
import {
  findUserByIdentifier,
  mergeGuestCart,
  resolvePostAuthTarget,
} from "@/lib/auth-helpers";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    let identifier = "";
    let password = "";
    let next = "";

    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as Record<string, unknown>;
      identifier = String(body.email ?? body.identifier ?? "").trim();
      password = String(body.password ?? "");
      next = String(body.next ?? "");
    } else {
      const form = await request.formData();
      identifier = String(form.get("email") ?? form.get("identifier") ?? "").trim();
      password = String(form.get("password") ?? "");
      next = String(form.get("next") ?? "");
    }

    if (!identifier || !password) {
      return NextResponse.json(
        { ok: false, message: "Please enter your email or username and password." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const ip = getClientIp(request);
    const rl = checkRateLimit("auth-login", `${ip}:${identifier.toLowerCase()}`, 25, 5 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { ok: false, message: "Too many sign-in attempts. Please wait a few minutes and try again." },
        {
          status: 429,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": String(rl.retryAfterSec),
          },
        },
      );
    }

    const user = await findUserByIdentifier(identifier);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return NextResponse.json(
        { ok: false, message: "Those details did not match our records." },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    await mergeGuestCart(user.id);

    const role = user.role as Role;
    const redirectTo = resolvePostAuthTarget(next, role);
    const token = buildSessionToken(user.id);
    const flags = await cookieFlags();

    const response = NextResponse.json(
      {
        ok: true,
        message: "Signed in.",
        redirectTo,
        ...(isCrossSiteEnabled() ? { sessionToken: token } : {}),
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          role,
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
    console.error("[ossz] /api/auth/login error:", error);
    return NextResponse.json(
      { ok: false, message: "Could not complete sign-in. Please try again." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
