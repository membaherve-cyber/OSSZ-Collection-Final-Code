import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { verifyJsonPayload, getCurrentUser } from "@/lib/auth";
import { getCart, getSettings, listDeliveryZones } from "@/lib/store";
import { evaluateCartDiscounts } from "@/lib/discounts";
import { parseCodeList } from "@/lib/discount-types";
import type { PendingOrderData } from "@/lib/payment-actions";
import { PaymentProofForm } from "@/components/payment-proof-form";
import { formatXAF } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Payment Proof — OSSZ Collections" };

const PENDING_ORDER_COOKIE = "ossz_pending_order";

const PAYMENT_INFO: Record<string, { title: string; instructions: string[]; icon: string }> = {
  mobile_money_mtn: {
    title: "MTN Mobile Money",
    instructions: [
      "Dial *126# on your MTN line",
      "Select 'Pay Bill' or 'Send Money'",
      "Enter the exact amount shown above",
      "Use your order number as reference",
      "You will receive a confirmation SMS",
      "Take a screenshot of the confirmation and upload below",
    ],
    icon: "📱",
  },
  mobile_money_orange: {
    title: "Orange Money",
    instructions: [
      "Dial #150*1# on your Orange line",
      "Select 'Pay' or 'Transfer'",
      "Enter the exact amount shown above",
      "Use your order number as reference",
      "You will receive a confirmation SMS",
      "Take a screenshot of the confirmation and upload below",
    ],
    icon: "🟠",
  },
  card: {
    title: "Visa / Mastercard",
    instructions: [
      "Complete the card payment on your banking app or website",
      "Ensure the amount matches your order total",
      "Take a screenshot of the transaction confirmation",
      "Upload the screenshot below",
    ],
    icon: "💳",
  },
  cash_on_delivery: {
    title: "Pay on Delivery",
    instructions: [
      "No online payment needed",
      "Pay cash or mobile money when your order is delivered",
      "You can skip uploading proof and confirm directly",
    ],
    icon: "💰",
  },
};

function isSessionExpired(issuedAt: number): boolean {
  return new Date().getTime() - issuedAt > 1000 * 60 * 35;
}

export default async function PaymentProofPage() {
  const cookieStore = await cookies();
  const raw = cookieStore.get(PENDING_ORDER_COOKIE)?.value;
  if (!raw) {
    redirect("/checkout");
  }

  // Verify HMAC-signed pending order cookie (never trust raw query-string totals)
  const pending = verifyJsonPayload<PendingOrderData>(raw);
  if (!pending || !pending.orderNumber || isSessionExpired(pending.issuedAt)) {
    redirect("/checkout");
  }

  const [user, cart, zones, settings] = await Promise.all([
    getCurrentUser(),
    getCart(),
    listDeliveryZones(),
    getSettings(),
  ]);

  if (!cart.id || cart.lines.length === 0) {
    redirect("/cart");
  }

  const zone =
    zones.find((z) => z.id === pending.zoneId) ??
    zones.find((z) => z.method === pending.deliveryMethod);
  const baseDeliveryFee = pending.deliveryMethod === "pickup" ? 0 : (zone?.fee ?? 6500);
  const couponCodes =
    cart.couponCodes.length > 0
      ? cart.couponCodes
      : parseCodeList(pending.couponCode, pending.couponCodes);

  // Authoritative server-side recalculation so payment prompt always matches the persisted order
  const pricing = await evaluateCartDiscounts({
    lines: cart.lines,
    couponCodes,
    customer: {
      userId: user?.id ?? null,
      email: pending.email || user?.email || null,
      phone: pending.phone || user?.phone || null,
      isCreatingAccount: pending.createAccount,
    },
    deliveryMethod: pending.deliveryMethod,
    baseDeliveryFee,
    freeDeliveryThreshold: Number(settings.free_delivery_threshold) || 0,
    mode: "checkout_strict",
  });

  const method = pending.paymentMethod || "mobile_money_mtn";
  const orderNumber = pending.orderNumber;
  const info = PAYMENT_INFO[method] ?? PAYMENT_INFO.mobile_money_mtn;

  return (
    <div className="wrap py-12 md:py-16 max-w-2xl mx-auto">
      <header className="text-center mb-10">
        <p className="eyebrow">Step 2 of 2</p>
        <h1 className="display mt-2 text-3xl md:text-4xl">Confirm Your Payment</h1>
        <p className="mt-3 text-sm text-ink-soft">
          Complete the payment using {info.title}, then upload a screenshot of your confirmation below.
        </p>
      </header>

      <div className="rounded-lg border-2 border-accent bg-accent-soft/30 p-5 mb-8 text-center">
        <p className="text-sm text-ink-soft mb-1">Your order number</p>
        <p className="text-2xl font-mono font-bold text-ink tracking-wider">{orderNumber}</p>
        <p className="text-xs text-muted mt-2">Use this as your payment reference</p>
      </div>

      <div className="rounded-lg border border-line bg-paper p-6 mb-8">
        <div className="flex items-center gap-3 mb-4">
          <span className="text-3xl">{info.icon}</span>
          <div>
            <h2 className="display text-xl">{info.title}</h2>
            <p className="text-sm text-ink-soft">Follow the steps below to complete your payment</p>
          </div>
        </div>

        <div className="bg-accent-soft/50 rounded-md p-4 mb-5">
          <p className="text-sm text-ink-soft">Amount to pay</p>
          <p className="text-2xl font-semibold text-ink mt-1">{formatXAF(pricing.total)}</p>
          <dl className="mt-3 space-y-1 border-t border-line/80 pt-3 text-xs text-ink-soft">
            <div className="flex justify-between">
              <dt>Subtotal ({pricing.totalQuantity} items)</dt>
              <dd>{formatXAF(pricing.subtotal)}</dd>
            </div>
            {pricing.appliedPromotions
              .filter((p) => p.discountAmount > 0)
              .map((promo) => (
                <div key={promo.couponId} className="flex justify-between text-emerald-800">
                  <dt>{promo.label}</dt>
                  <dd>− {formatXAF(promo.discountAmount)}</dd>
                </div>
              ))}
            <div className="flex justify-between">
              <dt>Delivery ({zone?.name ?? "In-store pickup"})</dt>
              <dd>
                {pricing.shippingDiscount > 0 ? (
                  <span className="text-emerald-800">
                    <span className="mr-1.5 line-through text-muted">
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
          </dl>
          <p className="text-xs text-muted mt-2">
            Reference: <span className="font-mono font-medium text-ink">{orderNumber}</span>
          </p>
        </div>

        <ol className="space-y-3">
          {info.instructions.map((step, i) => (
            <li key={i} className="flex items-start gap-3 text-sm">
              <span className="flex-shrink-0 w-6 h-6 rounded-full bg-ink text-paper text-xs flex items-center justify-center font-medium">
                {i + 1}
              </span>
              <span className="text-ink-soft pt-0.5">{step}</span>
            </li>
          ))}
        </ol>
      </div>

      <PaymentProofForm
        paymentMethod={method}
        total={pricing.total}
        customerName={pending.customerName}
        orderNumber={orderNumber}
        canSkip={method === "cash_on_delivery" || method === "cod"}
      />

      <p className="mt-6 text-center text-sm text-muted">
        <Link href="/checkout" className="text-accent link-underline">
          ← Back to checkout
        </Link>
      </p>
    </div>
  );
}
