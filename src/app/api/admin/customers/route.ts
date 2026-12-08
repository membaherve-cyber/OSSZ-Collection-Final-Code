import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getCurrentUser, hashPassword } from "@/lib/auth";
import { isAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Admin-only: manual customer creation + activate/deactivate. Never exposes passwords. */
export async function GET() {
  const me = await getCurrentUser();
  if (!me || !isAdmin(me.role)) {
    return NextResponse.json({ ok: false }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const me = await getCurrentUser();
  if (!me || !isAdmin(me.role)) {
    return NextResponse.json({ ok: false, message: "Forbidden" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const fullName = String(body.fullName ?? "").trim().slice(0, 120);
    const email = String(body.email ?? "").trim().toLowerCase();
    const phone = String(body.phone ?? "").replace(/[^\d+ ]/g, "").trim().slice(0, 32) || null;
    const password = String(body.password ?? "");

    if (!fullName || !email || password.length < 6) {
      return NextResponse.json(
        { ok: false, message: "Name, email and a password of at least 6 characters are required." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!/^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,24}$/.test(email)) {
      return NextResponse.json(
        { ok: false, message: "That email address doesn't look valid." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing[0]) {
      return NextResponse.json(
        { ok: false, message: "An account with that email already exists." },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    const inserted = await db
      .insert(users)
      .values({
        email,
        fullName,
        phone,
        passwordHash: hashPassword(password),
        role: "customer",
        registrationMethod: "manual",
        emailVerifiedAt: new Date(),
        isActive: true,
      })
      .returning({ id: users.id });

    return NextResponse.json(
      { ok: true, id: inserted[0]?.id, message: "Customer created." },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("[ossz] admin create customer error:", error);
    return NextResponse.json(
      { ok: false, message: "Could not create the customer." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function PATCH(request: Request) {
  const me = await getCurrentUser();
  if (!me || !isAdmin(me.role)) {
    return NextResponse.json({ ok: false, message: "Forbidden" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const userId = Number(body.userId);
    const action = String(body.action ?? "");

    if (!Number.isInteger(userId) || userId <= 0 || (action !== "activate" && action !== "deactivate")) {
      return NextResponse.json(
        { ok: false, message: "Invalid request." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const target = (await db.select().from(users).where(eq(users.id, userId)).limit(1))[0];
    if (!target) {
      return NextResponse.json(
        { ok: false, message: "Account not found." },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (target.role === "admin") {
      return NextResponse.json(
        { ok: false, message: "Back-office administrators cannot be deactivated here." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    await db
      .update(users)
      .set({ isActive: action === "activate" })
      .where(eq(users.id, userId));

    return NextResponse.json(
      { ok: true, isActive: action === "activate" },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("[ossz] admin toggle customer error:", error);
    return NextResponse.json(
      { ok: false, message: "Could not update the account." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
