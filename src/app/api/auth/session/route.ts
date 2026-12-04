import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, cookieFlags, getSessionContext } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  const { user, via } = await getSessionContext();
  const response = NextResponse.json(
    {
      authenticated: Boolean(user),
      via,
      user: user
        ? {
            id: user.id,
            email: user.email,
            fullName: user.fullName,
            role: user.role,
          }
        : null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );

  // If the browser sent stale or invalidated session cookies (e.g. from before
  // a SESSION_SECRET rotation), expire them automatically so they don't linger.
  if (via !== "cookie") {
    const jar = await cookies();
    if (jar.getAll(SESSION_COOKIE).length > 0) {
      const flags = await cookieFlags();
      response.cookies.set(SESSION_COOKIE, "", {
        httpOnly: true,
        path: "/",
        maxAge: 0,
        sameSite: flags.sameSite,
        secure: flags.secure,
        ...(flags.partitioned ? { partitioned: true } : {}),
      });
      if (flags.partitioned) {
        response.headers.append(
          "Set-Cookie",
          `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None`,
        );
      }
    }
  }

  return response;
}
