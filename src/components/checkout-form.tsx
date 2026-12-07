"use client";

import Link from "next/link";
import { useActionState, useCallback, useEffect, useRef, useState } from "react";
import { Sparkles, Truck } from "lucide-react";
import { createPendingOrderAction, type ActionState } from "@/lib/payment-actions";
import type { DiscountEvaluationResult } from "@/lib/discount-types";
import { CouponForm } from "@/components/coupon-form";
import { formatXAF } from "@/lib/utils";
import { t, type Locale } from "@/lib/i18n";

const initial: ActionState = { ok: false, message: "" };

type Zone = { id: number; name: string; method: string; fee: number; etaLabel: string };
type Address = {
  id: number;
  label: string;
  fullName: string;
  phone: string;
  city: string;
  area: string;
  street: string;
};

export function CheckoutForm({
  zones,
  initialPricing,
  initialCouponCodes,
  user,
  addresses,
  codEnabled,
  locale,
  guestMode,
  preferredPayment,
}: {
  zones: Zone[];
  initialPricing: DiscountEvaluationResult;
  initialCouponCodes: string[];
  user: { email: string; fullName: string; phone: string | null } | null;
  addresses: Address[];
  codEnabled: boolean;
  locale: Locale;
  guestMode: boolean;
  preferredPayment?: string;
}) {
  const [state, action, pending] = useActionState(createPendingOrderAction, initial);
  const [zoneId, setZoneId] = useState(zones[0]?.id ?? 0);
  const [payment, setPayment] = useState(preferredPayment || "mobile_money_mtn");
  const [createAccount, setCreateAccount] = useState(false);
  const [addressId, setAddressId] = useState(addresses[0]?.id ?? 0);
  const [addressConfirmed, setAddressConfirmed] = useState(false);
  const [email, setEmail] = useState(user?.email ?? "");
  const [phone, setPhone] = useState(user?.phone ?? "");
  const [addr, setAddr] = useState({ city: "Douala", area: "", street: "", name: "" });

  const [pricing, setPricing] = useState<DiscountEvaluationResult>(initialPricing);
  const [couponCodes, setCouponCodes] = useState<string[]>(initialCouponCodes);
  const [refreshingPricing, setRefreshingPricing] = useState(false);
  const previewSeqRef = useRef(0);
  const didMountRef = useRef(false);

  const zone = zones.find((z) => z.id === zoneId);
  const chosen = addresses.find((a) => a.id === addressId);

  const refreshPricing = useCallback(
    async (override?: {
      zoneId?: number;
      method?: string;
      email?: string;
      phone?: string;
      createAccount?: boolean;
    }) => {
      const seq = ++previewSeqRef.current;
      const targetZoneId = override?.zoneId ?? zoneId;
      const targetZone = zones.find((z) => z.id === targetZoneId);
      setRefreshingPricing(true);
      try {
        const res = await fetch("/api/checkout/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            zoneId: targetZoneId,
            deliveryMethod: override?.method ?? targetZone?.method ?? "national",
            email: override?.email ?? email,
            phone: override?.phone ?? phone,
            createAccount: override?.createAccount ?? createAccount,
          }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          ok?: boolean;
          couponCodes?: string[];
          pricing?: DiscountEvaluationResult;
        };
        if (seq === previewSeqRef.current && data.ok && data.pricing) {
          setPricing(data.pricing);
          if (Array.isArray(data.couponCodes)) setCouponCodes(data.couponCodes);
        }
      } catch {
        // Keep last verified server pricing if offline
      } finally {
        if (seq === previewSeqRef.current) setRefreshingPricing(false);
      }
    },
    [createAccount, email, phone, zoneId, zones],
  );

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    void refreshPricing();
  }, [zoneId, createAccount]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!email && !phone) return;
    const handle = window.setTimeout(() => {
      void refreshPricing();
    }, 450);
    return () => window.clearTimeout(handle);
  }, [email, phone]); // eslint-disable-line react-hooks/exhaustive-deps

  const productPromos = pricing.appliedPromotions.filter((p) => p.discountAmount > 0);
  const shippingPromos = pricing.appliedPromotions.filter((p) => p.shippingDiscount > 0);
  const hasBlockingRejection = pricing.rejectedCodes.some(
    (r) =>
      !(
        zone?.method === "pickup" &&
        r.reason.toLowerCase().includes("free shipping applies only")
      ),
  );

  return (
    <form action={action} className="grid gap-10 lg:grid-cols-[1.4fr_1fr]">
      <div className="space-y-10">
        {guestMode && !user ? (
          <p className="rounded-sm border border-line bg-accent-soft/50 px-4 py-3 text-sm text-ink-soft">
            {t(locale, "checkout.guestBanner")}
          </p>
        ) : null}

        {/* 1. Identity */}
        <section>
          <h2 className="display text-2xl">1 · Your details</h2>
          {!user ? (
            <p className="mt-2 text-sm text-ink-soft">
              Checking out as a guest. Already with us?{" "}
              <Link href="/login?next=/checkout" className="text-accent link-underline">
                Sign in
              </Link>{" "}
              for saved addresses.
            </p>
          ) : (
            <p className="mt-2 text-sm text-ink-soft">Signed in as {user.email}.</p>
          )}
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="customerName">Full name</label>
              <input
                id="customerName"
                name="customerName"
                required
                defaultValue={user?.fullName ?? ""}
                onChange={(e) => setAddr((a) => ({ ...a, name: e.target.value }))}
                className="field"
              />
            </div>
            <div>
              <label className="label" htmlFor="phone">Phone (required for MoMo/Orange Money)</label>
              <input
                id="phone"
                name="phone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="field"
                placeholder="+237 6.. .. .. .."
              />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="email">Email (for order updates)</label>
              <input
                id="email"
                name="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="field"
                placeholder="your@email.com"
              />
              <p className="mt-1 text-xs text-muted">
                Optional — provide email or phone (or both) so we can send order updates and verify welcome discounts.
              </p>
            </div>
          </div>

          {!user ? (
            <div className="mt-4 rounded-sm border border-line bg-accent-soft/40 p-4">
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  name="createAccount"
                  checked={createAccount}
                  onChange={(e) => setCreateAccount(e.target.checked)}
                  className="mt-1"
                />
                <span>
                  Create an account to save these details, track this order and keep a wishlist.
                  <span className="block text-xs text-muted">Entirely optional — your order is placed either way.</span>
                </span>
              </label>
              {createAccount ? (
                <div className="mt-3">
                  <label className="label" htmlFor="password">Choose a password</label>
                  <input id="password" name="password" type="password" minLength={6} className="field" />
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* 2. Delivery */}
        <section>
          <h2 className="display text-2xl">2 · Delivery</h2>
          <div className="mt-5 grid gap-3">
            {zones.map((z) => {
              const isSelected = zoneId === z.id;
              const isWaived = isSelected && pricing.shippingDiscount > 0 && z.fee > 0;
              return (
                <label
                  key={z.id}
                  className={`flex cursor-pointer items-center justify-between gap-4 border p-4 text-sm transition-colors ${
                    isSelected ? "border-ink bg-paper" : "border-line"
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <input
                      type="radio"
                      name="zoneId"
                      value={z.id}
                      checked={isSelected}
                      onChange={() => setZoneId(z.id)}
                    />
                    <span>
                      {z.name}
                      <span className="block text-xs text-muted">{z.etaLabel}</span>
                    </span>
                  </span>
                  <span className="whitespace-nowrap">
                    {z.fee === 0 ? (
                      "Free"
                    ) : isWaived ? (
                      <span className="text-emerald-800">
                        <span className="mr-1.5 text-xs text-muted line-through">
                          {formatXAF(z.fee)}
                        </span>
                        Free
                      </span>
                    ) : (
                      formatXAF(z.fee)
                    )}
                  </span>
                </label>
              );
            })}
          </div>
          <input type="hidden" name="deliveryMethod" value={zone?.method ?? "national"} />

          {addresses.length > 0 ? (
            <div className="mt-5">
              <label className="label" htmlFor="savedAddress">Saved address</label>
              <select
                id="savedAddress"
                className="field"
                value={addressId}
                onChange={(e) => setAddressId(Number(e.target.value))}
              >
                {addresses.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label} — {a.area}, {a.city}
                  </option>
                ))}
                <option value={0}>Use a new address</option>
              </select>
            </div>
          ) : null}

          {zone?.method !== "pickup" ? (
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="city">City</label>
                <input
                  id="city"
                  name="city"
                  defaultValue={chosen?.city ?? "Douala"}
                  key={`city-${addressId}`}
                  onChange={(e) => setAddr((a) => ({ ...a, city: e.target.value }))}
                  className="field"
                />
              </div>
              <div>
                <label className="label" htmlFor="area">Neighbourhood / quartier</label>
                <input
                  id="area"
                  name="area"
                  defaultValue={chosen?.area ?? ""}
                  key={`area-${addressId}`}
                  onChange={(e) => setAddr((a) => ({ ...a, area: e.target.value }))}
                  className="field"
                  placeholder="Ange Raphael"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="street">Street & landmark</label>
                <input
                  id="street"
                  name="street"
                  defaultValue={chosen?.street ?? ""}
                  key={`street-${addressId}`}
                  onChange={(e) => setAddr((a) => ({ ...a, street: e.target.value }))}
                  className="field"
                  placeholder="Rue Joss, opposite the pharmacy"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="notes">Delivery notes (optional)</label>
                <textarea id="notes" name="notes" rows={2} className="field" />
              </div>
            </div>
          ) : (
            <p className="mt-4 text-sm text-ink-soft">
              We will send a message the moment your order is ready at the Ange Raphael boutique.
            </p>
          )}
        </section>

        {/* Confirm delivery address */}
        <section className="rounded-sm border border-ink/20 bg-accent-soft/30 p-5">
          <h2 className="display text-2xl">{t(locale, "checkout.confirmAddress")}</h2>
          <p className="mt-2 text-sm text-ink-soft">{t(locale, "checkout.confirmAddressBody")}</p>
          <div className="mt-4 border-l-2 border-accent pl-4 text-sm">
            <p className="font-medium">{addr.name || user?.fullName || "—"}</p>
            <p className="text-ink-soft">{phone || "—"}</p>
            {zone?.method === "pickup" ? (
              <p className="text-ink-soft">{zone?.name}</p>
            ) : (
              <>
                <p className="text-ink-soft">{addr.street || chosen?.street || "—"}</p>
                <p className="text-ink-soft">
                  {(addr.area || chosen?.area) ?? ""}
                  {addr.area || chosen?.area ? ", " : ""}
                  {addr.city || chosen?.city || "Douala"}
                </p>
                <p className="mt-1 text-xs text-muted">
                  {zone?.name} · {zone?.etaLabel}
                </p>
              </>
            )}
          </div>
          <label className="mt-4 flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={addressConfirmed}
              onChange={(e) => setAddressConfirmed(e.target.checked)}
              className="mt-1"
            />
            <span>{t(locale, "checkout.confirmTick")}</span>
          </label>
        </section>

        {/* 3. Payment */}
        <section>
          <h2 className="display text-2xl">3 · Payment</h2>
          <p className="mt-2 text-sm text-ink-soft">
            Mobile money and card are equally welcome. Payments are processed securely; we never
            store your card details.
          </p>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            {[
              ["mobile_money_mtn", "MTN Mobile Money", "Prompt sent to your phone"],
              ["mobile_money_orange", "Orange Money", "Prompt sent to your phone"],
              ["card", "Visa / Mastercard", "Secure card payment"],
              ...(codEnabled
                ? [["cash_on_delivery", "Pay on delivery", "Cash or MoMo, at pickup"]]
                : []),
            ].map(([value, label, hint]) => (
              <label
                key={value}
                className={`flex cursor-pointer items-start gap-3 border p-4 text-sm transition-colors ${
                  payment === value ? "border-ink bg-paper" : "border-line"
                }`}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value={value}
                  checked={payment === value}
                  onChange={() => setPayment(value)}
                  className="mt-1"
                />
                <span>
                  {label}
                  <span className="block text-xs text-muted">{hint}</span>
                </span>
              </label>
            ))}
          </div>
        </section>
      </div>

      {/* Summary */}
      <aside className="card h-fit p-6 lg:sticky lg:top-32">
        <div className="flex items-center justify-between gap-2">
          <h2 className="display text-2xl">Order review</h2>
          {refreshingPricing ? (
            <span className="text-[0.68rem] uppercase tracking-wider text-muted">Updating…</span>
          ) : null}
        </div>

        <dl className="mt-5 space-y-2.5 text-sm text-ink-soft">
          <div className="flex justify-between">
            <dt>Subtotal ({pricing.totalQuantity} items)</dt>
            <dd>{formatXAF(pricing.subtotal)}</dd>
          </div>

          {productPromos.map((promo) => (
            <div
              key={promo.couponId}
              className="flex items-start justify-between gap-2 text-emerald-800"
            >
              <dt className="flex flex-wrap items-center gap-1.5">
                <span>{promo.label}</span>
                {promo.isAutomatic ? (
                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[0.6rem] font-medium uppercase tracking-wider">
                    Auto
                  </span>
                ) : null}
              </dt>
              <dd className="whitespace-nowrap font-medium">
                − {formatXAF(promo.discountAmount)}
              </dd>
            </div>
          ))}

          <div className="flex items-start justify-between gap-2">
            <dt className="flex flex-wrap items-center gap-1.5">
              <span>Delivery</span>
              {shippingPromos.length > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[0.6rem] font-medium uppercase tracking-wider text-emerald-800">
                  <Truck className="h-2.5 w-2.5" />
                  {shippingPromos[0].code}
                </span>
              ) : pricing.freeDeliveryReason === "threshold" ? (
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[0.6rem] font-medium uppercase tracking-wider text-emerald-800">
                  Complimentary
                </span>
              ) : null}
            </dt>
            <dd className="whitespace-nowrap">
              {pricing.shippingDiscount > 0 ? (
                <span className="text-emerald-800">
                  <span className="mr-1.5 text-xs text-muted line-through">
                    {formatXAF(pricing.baseDeliveryFee)}
                  </span>
                  Complimentary
                </span>
              ) : pricing.deliveryFee === 0 ? (
                "Complimentary"
              ) : (
                formatXAF(pricing.deliveryFee)
              )}
            </dd>
          </div>

          <div className="mt-3 flex justify-between border-t border-line pt-3 text-base text-ink">
            <dt>Total due</dt>
            <dd className="font-medium">{formatXAF(pricing.total)}</dd>
          </div>
          {pricing.productDiscount + pricing.shippingDiscount > 0 ? (
            <p className="text-right text-[0.72rem] text-emerald-800">
              Total savings: {formatXAF(pricing.productDiscount + pricing.shippingDiscount)}
            </p>
          ) : null}
        </dl>

        {pricing.pendingVerificationNote ? (
          <p className="mt-3 rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-[0.72rem] leading-relaxed text-amber-900">
            {pricing.pendingVerificationNote}
          </p>
        ) : null}

        {pricing.skippedPromotions.length > 0 ? (
          <p className="mt-2.5 text-[0.72rem] leading-relaxed text-muted">
            {pricing.skippedPromotions
              .map(
                (s) =>
                  `${s.isAutomatic ? s.name : s.code} was not combined (best eligible discount applied).`,
              )
              .join(" ")}
          </p>
        ) : null}

        {pricing.automaticHint ? (
          <div className="mt-3 flex items-start gap-2 rounded-sm border border-accent/25 bg-accent-soft/50 px-3 py-2 text-[0.72rem] text-ink-soft">
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
            <span>{pricing.automaticHint.message}</span>
          </div>
        ) : null}

        <CouponForm
          inlineMode
          appliedCodes={couponCodes}
          appliedPromotions={pricing.appliedPromotions}
          rejectedCodes={pricing.rejectedCodes}
          context={{
            email,
            phone,
            zoneId,
            deliveryMethod: zone?.method,
          }}
          onUpdated={() => refreshPricing()}
        />

        <button
          className="btn btn-primary mt-6 w-full"
          disabled={pending || !addressConfirmed || hasBlockingRejection}
        >
          {pending ? "Preparing payment..." : "Continue to Payment"}
        </button>
        {hasBlockingRejection ? (
          <p className="mt-2 text-center text-xs text-red-600">
            Remove the ineligible coupon code above before continuing.
          </p>
        ) : !addressConfirmed ? (
          <p className="mt-2 text-center text-xs text-muted">{t(locale, "checkout.mustConfirm")}</p>
        ) : null}
        {state.message && !state.ok ? (
          <p className="mt-3 text-xs text-red-600">{state.message}</p>
        ) : null}
        <p className="mt-4 text-xs leading-relaxed text-muted">
          All discounts and shipping waivers are verified server-side. You will be taken to a
          payment confirmation page to upload proof of payment.
        </p>
      </aside>
    </form>
  );
}
