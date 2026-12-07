import Link from "next/link";
import type { Metadata } from "next";
import { AlertCircle, Sparkles, Truck } from "lucide-react";
import { clearCartCouponNotice } from "@/lib/actions";
import { PromoMediaStrip } from "@/components/promo-media-strip";
import { getCart, getSettings, listDeliveryZones } from "@/lib/store";
import { evaluateCartDiscounts } from "@/lib/discounts";
import { getLocale } from "@/lib/locale-server";
import { getCurrentUser } from "@/lib/auth";
import { t } from "@/lib/i18n-pages";
import { CartLines } from "@/components/cart-lines";
import { CouponForm } from "@/components/coupon-form";
import { EmptyState } from "@/components/ui";
import { formatXAF } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your cart" };

export default async function CartPage() {
  const [cart, zones, settings, locale, user] = await Promise.all([
    getCart(),
    listDeliveryZones(),
    getSettings(),
    getLocale(),
    getCurrentUser(),
  ]);

  const cheapest = zones.filter((z) => z.fee > 0).sort((a, b) => a.fee - b.fee)[0];
  const baseEstimate = cheapest?.fee ?? 6500;
  const estimateMethod = cheapest?.method ?? "national";

  const pricing =
    cart.lines.length > 0
      ? await evaluateCartDiscounts({
          lines: cart.lines,
          couponCodes: cart.couponCodes,
          customer: user
            ? { userId: user.id, email: user.email, phone: user.phone }
            : undefined,
          deliveryMethod: estimateMethod,
          baseDeliveryFee: baseEstimate,
          freeDeliveryThreshold: Number(settings.free_delivery_threshold) || 0,
          mode: "cart_preview",
        })
      : cart.pricing;

  const productPromos = pricing.appliedPromotions.filter((p) => p.discountAmount > 0);
  const shippingPromos = pricing.appliedPromotions.filter((p) => p.shippingDiscount > 0);

  return (
    <div className="wrap py-12 md:py-16">
      <h1 className="display text-4xl">{t(locale, "cart.title")}</h1>

      {/* 8. Cart Page promotional media */}
      <PromoMediaStrip placement="cart_page" compact className="mt-6" />

      {cart.couponNotice ? (
        <div
          role="alert"
          className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-amber-300 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-950"
        >
          <span className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden />
            <span>{cart.couponNotice}</span>
          </span>
          <form action={clearCartCouponNotice}>
            <button type="submit" className="text-[0.68rem] font-medium uppercase tracking-wider underline">
              Dismiss
            </button>
          </form>
        </div>
      ) : null}

      {cart.lines.length === 0 ? (
        <div className="mt-10">
          <EmptyState
            title={t(locale, "cart.empty")}
            body={t(locale, "cart.emptyBody")}
            action={
              <Link href="/shop" className="btn btn-primary mt-2">
                {t(locale, "cart.browse")}
              </Link>
            }
          />
        </div>
      ) : (
        <div className="mt-8 grid gap-10 lg:grid-cols-[1.6fr_1fr]">
          <div>
            {pricing.automaticHint ? (
              <div className="mb-5 flex items-start gap-2.5 rounded-sm border border-accent/30 bg-accent-soft/60 px-4 py-3 text-xs text-ink-soft">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                <span>{pricing.automaticHint.message}</span>
              </div>
            ) : null}

            <CartLines lines={cart.lines} />
            <Link
              href="/shop"
              className="mt-6 inline-block text-xs tracking-[0.14em] uppercase text-ink-soft link-underline"
            >
              {t(locale, "cart.continue")}
            </Link>
          </div>

          <aside className="card h-fit p-6 lg:sticky lg:top-32">
            <h2 className="display text-2xl">{t(locale, "cart.summary")}</h2>
            <dl className="mt-5 space-y-2.5 text-sm">
              <Row label={t(locale, "cart.subtotal")} value={formatXAF(pricing.subtotal)} />

              {productPromos.map((promo) => (
                <div
                  key={promo.couponId}
                  className="flex items-start justify-between gap-2 text-emerald-800"
                >
                  <dt className="flex flex-wrap items-center gap-1.5">
                    <span>
                      {promo.isAutomatic
                        ? promo.name
                        : `${t(locale, "cart.discount")} (${promo.code})`}
                    </span>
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

              <div className="flex items-start justify-between gap-2 text-ink-soft">
                <dt className="flex items-center gap-1.5">
                  <span>{t(locale, "cart.deliveryEstimate")}</span>
                  {shippingPromos.length > 0 ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[0.6rem] font-medium uppercase tracking-wider text-emerald-800">
                      <Truck className="h-2.5 w-2.5" />
                      Waived
                    </span>
                  ) : null}
                </dt>
                <dd className="whitespace-nowrap">
                  {pricing.shippingDiscount > 0 ? (
                    <span className="text-emerald-800">
                      <span className="mr-1.5 text-xs text-muted line-through">
                        {formatXAF(pricing.baseDeliveryFee)}
                      </span>
                      {t(locale, "cart.complimentary")}
                    </span>
                  ) : pricing.deliveryFee === 0 ? (
                    t(locale, "cart.complimentary")
                  ) : (
                    formatXAF(pricing.deliveryFee)
                  )}
                </dd>
              </div>

              <Row label={t(locale, "cart.vat")} value={t(locale, "cart.vatIncluded")} />
              <div className="mt-3 flex justify-between border-t border-line pt-3 text-base text-ink">
                <dt>{t(locale, "cart.total")}</dt>
                <dd className="font-medium">{formatXAF(pricing.total)}</dd>
              </div>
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

            <CouponForm
              appliedCodes={cart.couponCodes}
              appliedPromotions={pricing.appliedPromotions}
              rejectedCodes={pricing.rejectedCodes}
              label={t(locale, "cart.coupon")}
              context={{
                zoneId: cheapest?.id,
                deliveryMethod: estimateMethod,
              }}
            />
            <p className="mt-2.5 text-xs text-muted">
              <Link href="/offers-rewards#coupons" className="text-accent link-underline">
                {locale === "fr"
                  ? "Voir les codes promo et récompenses disponibles →"
                  : "Browse available coupon codes & rewards →"}
              </Link>
            </p>

            {user ? (
              <Link href="/checkout" className="btn btn-primary mt-6 w-full">
                {t(locale, "cart.checkoutAccount")}
              </Link>
            ) : (
              <>
                <Link href="/checkout?guest=1" className="btn btn-primary mt-6 w-full">
                  {t(locale, "cart.checkoutGuest")}
                </Link>
                <p className="mt-2 text-center text-xs text-muted">{t(locale, "cart.guestNote")}</p>
                <Link href="/register?next=/checkout" className="btn btn-secondary mt-3 w-full">
                  {t(locale, "choose.account")}
                </Link>
                <Link
                  href="/login?next=/checkout"
                  className="mt-3 block text-center text-xs text-accent link-underline"
                >
                  {t(locale, "choose.signin")}
                </Link>
              </>
            )}
            <p className="mt-4 text-xs leading-relaxed text-muted">
              {t(locale, "cart.freeAbove")}
            </p>
          </aside>
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-ink-soft">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
