"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Tag, X } from "lucide-react";
import { applyCoupon, removeCouponCode, type ActionState } from "@/lib/actions";
import type { AppliedPromotionSnapshot, RejectedCouponInfo } from "@/lib/discount-types";
import { formatXAF } from "@/lib/utils";

export function CouponForm({
  current,
  appliedCodes = [],
  appliedPromotions = [],
  rejectedCodes = [],
  context,
  onUpdated,
  inlineMode = false,
  label = "Promotional code",
  placeholder = "WELCOME10",
}: {
  current?: string | null;
  appliedCodes?: string[];
  appliedPromotions?: AppliedPromotionSnapshot[];
  rejectedCodes?: RejectedCouponInfo[];
  context?: {
    email?: string;
    phone?: string;
    zoneId?: number;
    deliveryMethod?: string;
  };
  onUpdated?: () => void | Promise<void>;
  /** Set true inside another <form> (like CheckoutForm) so no nested <form> is rendered. */
  inlineMode?: boolean;
  label?: string;
  placeholder?: string;
}) {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [feedback, setFeedback] = useState<ActionState | null>(null);
  const [pending, startTransition] = useTransition();

  const allCodes = Array.from(
    new Set(
      [
        ...appliedCodes,
        ...(current ? [current] : []),
        ...rejectedCodes.map((r) => r.code),
      ].filter(Boolean),
    ),
  );
  const rejectedMap = new Map(rejectedCodes.map((r) => [r.code, r.reason]));

  function submitCode() {
    const trimmed = input.trim();
    if (!trimmed) {
      setFeedback({ ok: false, message: "Enter a coupon code to apply." });
      return;
    }
    startTransition(async () => {
      const fd = new FormData();
      fd.set("code", trimmed);
      if (context?.email) fd.set("email", context.email);
      if (context?.phone) fd.set("phone", context.phone);
      if (context?.zoneId) fd.set("zoneId", String(context.zoneId));
      if (context?.deliveryMethod) fd.set("deliveryMethod", context.deliveryMethod);

      const res = await applyCoupon({ ok: false, message: "" }, fd);
      setFeedback(res);
      if (res.ok) {
        setInput("");
        router.refresh();
        if (onUpdated) await onUpdated();
      }
    });
  }

  function handleRemove(code: string) {
    startTransition(async () => {
      const res = await removeCouponCode(code);
      setFeedback(res);
      router.refresh();
      if (onUpdated) await onUpdated();
    });
  }

  const content = (
    <>
      <label className="label" htmlFor={inlineMode ? "checkout-coupon" : "coupon"}>
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={inlineMode ? "checkout-coupon" : "coupon"}
          name={inlineMode ? undefined : "code"}
          value={input}
          onChange={(e) => setInput(e.target.value.toUpperCase())}
          onKeyDown={(e) => {
            if (inlineMode && e.key === "Enter") {
              e.preventDefault();
              submitCode();
            }
          }}
          placeholder={placeholder}
          autoComplete="off"
          className="field font-mono text-xs uppercase tracking-wider"
        />
        <button
          type={inlineMode ? "button" : "submit"}
          onClick={inlineMode ? submitCode : undefined}
          className="btn btn-secondary btn-sm shrink-0"
          disabled={pending}
        >
          {pending ? "…" : "Apply"}
        </button>
      </div>

      {allCodes.length > 0 ? (
        <div className="mt-3 space-y-2">
          {allCodes.map((code) => {
            const rejectedReason = rejectedMap.get(code);
            const matched = appliedPromotions.find(
              (p) => !p.isAutomatic && p.code.toUpperCase() === code.toUpperCase(),
            );
            const savedAmount = matched
              ? matched.discountAmount + matched.shippingDiscount
              : 0;
            return (
              <div
                key={code}
                className={`flex items-center justify-between gap-2 rounded-sm border px-3 py-2 text-xs ${
                  rejectedReason
                    ? "border-red-200 bg-red-50 text-red-800"
                    : "border-emerald-200 bg-emerald-50 text-emerald-900"
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tag className="h-3 w-3 shrink-0" aria-hidden />
                    <span className="font-mono font-semibold">{code}</span>
                    {matched && matched.name && matched.name !== matched.code ? (
                      <span className="truncate text-[0.7rem] text-emerald-800/80">
                        · {matched.name}
                      </span>
                    ) : null}
                  </div>
                  {matched ? (
                    <p className="mt-0.5 text-[0.68rem] text-emerald-800">
                      {matched.shippingDiscount > 0
                        ? `Free shipping (−${formatXAF(matched.shippingDiscount)})`
                        : savedAmount > 0
                          ? `${matched.label} · −${formatXAF(savedAmount)}`
                          : matched.label}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => handleRemove(code)}
                  disabled={pending}
                  aria-label={`Remove coupon ${code}`}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm px-2 py-1 text-[0.66rem] font-medium uppercase tracking-wider hover:bg-black/10"
                >
                  <X className="h-3 w-3" aria-hidden />
                  <span>Remove</span>
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      {rejectedCodes.length > 0 ? (
        <div className="mt-2 space-y-1">
          {rejectedCodes.map((r) => (
            <p key={r.code} className="text-xs leading-relaxed text-red-600">
              <strong className="font-mono">{r.code}:</strong> {r.reason}
            </p>
          ))}
        </div>
      ) : null}

      {feedback?.message ? (
        <p className={`mt-2 text-xs leading-relaxed ${feedback.ok ? "text-accent" : "text-red-600"}`}>
          {feedback.message}
        </p>
      ) : null}
    </>
  );

  if (inlineMode) {
    return <div className="mt-5 border-t border-line pt-4">{content}</div>;
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submitCode();
      }}
      className="mt-5"
    >
      {content}
    </form>
  );
}
