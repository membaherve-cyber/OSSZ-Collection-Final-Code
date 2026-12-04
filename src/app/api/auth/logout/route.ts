import { NextResponse } from "next/server";
import { GUEST_COOKIE, SESSION_COOKIE, cookieFlags } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const flags = await cookieFlags();
  const url = new URL(request.url);
  const clearAll = url.searchParams.get("all") === "1";

  const response = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } },
  );

  const names = clearAll ? [SESSION_COOKIE, GUEST_COOKIE] : [SESSION_COOKIE];

  for (const name of names) {
    response.cookies.set(name, "", {
      httpOnly: true,
      path: "/",
      maxAge: 0,
      sameSite: flags.sameSite,
      secure: flags.secure,
      ...(flags.partitioned ? { partitioned: true } : {}),
    });
  }

  // Append legacy unpartitioned clears after all `response.cookies.set()` calls
  // so NextResponse's cookie serializer does not overwrite appended headers.
  if (flags.partitioned) {
    for (const name of names) {
      response.headers.append(
        "Set-Cookie",
        `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None`,
      );
    }
  }

  return response;
}
