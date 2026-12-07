import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { evaluateCartDiscounts } from "@/lib/discounts";
import { getCart, getSettings, listDeliveryZones } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/checkout/preview
 * Authoritative server-side calculation of cart subtotal, automatic promotions,
 * manual coupon codes, first-order customer eligibility, waived shipping, and
 * final payable total. Never trusts any client-provided discount or price value.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      zoneId?: number;
      deliveryMethod?: string;
      email?: string;
      phone?: string;
      createAccount?: boolean;
    };

    const [user, cart, zones, settings] = await Promise.all([
      getCurrentUser(),
      getCart(),
      listDeliveryZones(),
      getSettings(),
    ]);

    const zoneId = Number(body.zoneId ?? 0);
    const rawMethod = typeof body.deliveryMethod === "string" ? body.deliveryMethod.trim() : "";
    const zone =
      zones.find((z) => z.id === zoneId) ??
      (rawMethod ? zones.find((z) => z.method === rawMethod) : zones[0]);
    const deliveryMethod = zone?.method ?? (rawMethod || "national");
    const baseDeliveryFee = deliveryMethod === "pickup" ? 0 : (zone?.fee ?? 0);

    const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 160) : "";
    const phone = typeof body.phone === "string" ? body.phone.trim().slice(0, 40) : "";
    const hasIdentity = Boolean(user || email || phone);

    const pricing = await evaluateCartDiscounts({
      lines: cart.lines,
      couponCodes: cart.couponCodes,
      customer: {
        userId: user?.id ?? null,
        email: email || user?.email || null,
        phone: phone || user?.phone || null,
        isCreatingAccount: Boolean(body.createAccount),
      },
      deliveryMethod,
      baseDeliveryFee,
      freeDeliveryThreshold: Number(settings.free_delivery_threshold) || 0,
      mode: hasIdentity ? "checkout_strict" : "cart_preview",
    });

    return NextResponse.json(
      {
        ok: true,
        couponCodes: cart.couponCodes,
        pricing,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[ossz] /api/checkout/preview error:", err);
    return NextResponse.json(
      { ok: false, error: "Could not compute order preview." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
