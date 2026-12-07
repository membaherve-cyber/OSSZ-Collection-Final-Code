"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowRight, Check, Copy, Lock, Tag } from "lucide-react";
import type { PublicCouponCard } from "@/lib/offers";
import type { Locale } from "@/lib/i18n";
import { formatDate, formatXAF } from "@/lib/utils";

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for restricted / non-secure contexts
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function CouponsGrid({
  coupons,
  locale,
}: {
  coupons: PublicCouponCard[];
  locale: Locale;
}) {
  const fr = locale === "fr";
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [liveMessage, setLiveMessage] = useState<string>("");
  const [filterType, setFilterType] = useState<"all" | "percentage" | "fixed" | "free_delivery" | "personal">("all");

  const hasPersonal = useMemo(() => coupons.some((c) => c.isPersonalReward), [coupons]);
  const showTypeFilters = coupons.length >= 3;

  const filtered = useMemo(() => {
    if (filterType === "all") return coupons;
    if (filterType === "personal") return coupons.filter((c) => c.isPersonalReward);
    return coupons.filter((c) => c.type === filterType);
  }, [coupons, filterType]);

  async function handleCopy(code: string) {
    const ok = await copyTextToClipboard(code);
    if (ok) {
      setCopiedCode(code);
      setLiveMessage(
        fr
          ? `Code ${code} copié — collez-le dans votre panier lors du paiement.`
          : `Code ${code} copied — paste it in your cart at checkout.`,
      );
      window.setTimeout(() => {
        setCopiedCode((prev) => (prev === code ? null : prev));
      }, 3000);
    } else {
      setLiveMessage(
        fr
          ? `Sélectionnez et copiez manuellement le code : ${code}`
          : `Please copy code manually: ${code}`,
      );
    }
  }

  if (coupons.length === 0) {
    return (
      <div className="mt-10 border border-line bg-paper px-6 py-14 text-center sm:px-12">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-line bg-canvas text-accent">
          <Tag className="h-5 w-5" />
        </div>
        <h3 className="display mt-5 text-2xl text-ink">
          {fr ? "Aucun code promo actif pour le moment" : "No public coupon codes are active right now"}
        </h3>
        <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-ink-soft">
          {fr
            ? "Abonnez-vous à notre lettre d'information ou créez votre compte client pour être informé de nos prochains privilèges."
            : "Create an account or subscribe to our newsletter below to receive seasonal codes and private member offers."}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/shop" className="btn btn-primary">
            {fr ? "Découvrir la boutique" : "Shop the collection"}
          </Link>
          <Link href="/register?next=/offers-rewards" className="btn btn-secondary">
            {fr ? "Créer un compte" : "Create an account"}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-10">
      {/* Screen-reader + visual copy confirmation bar */}
      <div aria-live="polite" className="min-h-[1px]">
        {liveMessage ? (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
            <span className="flex items-center gap-2 font-medium">
              <Check className="h-4 w-4 shrink-0" aria-hidden />
              {liveMessage}
            </span>
            <Link href="/cart" className="font-medium uppercase tracking-[0.14em] underline underline-offset-4">
              {fr ? "Aller au panier →" : "Go to cart →"}
            </Link>
          </div>
        ) : null}
      </div>

      {showTypeFilters ? (
        <div className="mb-8 flex flex-wrap gap-2" role="group" aria-label="Filter coupons by type">
          {(
            [
              ["all", fr ? "Tous" : "All codes"],
              ["percentage", fr ? "Pourcentage" : "Percentage"],
              ["fixed", fr ? "Montant fixe" : "Fixed amount"],
              ["free_delivery", fr ? "Livraison offerte" : "Free delivery"],
              ...(hasPersonal ? ([["personal", fr ? "Pour vous" : "Personal rewards"]] as const) : []),
            ] as const
          ).map(([key, label]) => {
            const count =
              key === "all"
                ? coupons.length
                : key === "personal"
                  ? coupons.filter((c) => c.isPersonalReward).length
                  : coupons.filter((c) => c.type === key).length;
            if (key !== "all" && count === 0) return null;
            const active = filterType === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setFilterType(key)}
                className={`min-h-[38px] cursor-pointer rounded-full border px-4 py-1.5 text-xs uppercase tracking-[0.1em] transition-colors ${
                  active
                    ? "border-ink bg-ink text-white"
                    : "border-line bg-paper text-ink-soft hover:border-ink"
                }`}
              >
                {label} ({count})
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {filtered.map((coupon) => {
          const isCopied = copiedCode === coupon.code;
          return (
            <article
              key={coupon.id}
              data-coupon-code={coupon.code}
              className={`relative flex flex-col border bg-paper transition-all duration-200 hover:shadow-[0_18px_40px_-28px_rgba(27,25,23,0.28)] ${
                coupon.isPersonalReward ? "border-accent/60" : "border-line hover:border-ink/40"
              }`}
            >
              {/* Top ticket section */}
              <div className="p-6 pb-5">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[0.64rem] font-medium uppercase tracking-[0.14em] ${
                      coupon.isPersonalReward
                        ? "border-accent/35 bg-[#fbf5ef] text-[#7c4920]"
                        : "border-line bg-canvas text-[#5c564f]"
                    }`}
                  >
                    {coupon.isPersonalReward ? <Lock className="h-3 w-3" aria-hidden /> : null}
                    {coupon.categoryLabel}
                  </span>
                  <span className="text-[0.66rem] uppercase tracking-[0.14em] text-[#5c564f]">
                    {coupon.expiresAt
                      ? `${fr ? "Exp." : "Ends"} ${formatDate(coupon.expiresAt)}`
                      : fr
                        ? "Actif"
                        : "Active"}
                  </span>
                </div>

                <p className="mt-5 text-[0.7rem] font-medium uppercase tracking-[0.22em] text-[#5c564f]">
                  {coupon.title}
                </p>
                <h3 className="display mt-1.5 text-3xl text-ink">{coupon.valueHeadline}</h3>
                <p className="mt-2.5 text-sm leading-relaxed text-ink-soft">{coupon.description}</p>
              </div>

              {/* Architectural ticket perforation divider */}
              <div className="relative flex items-center px-6" aria-hidden>
                <span className="absolute -left-[9px] h-4 w-4 rounded-full border-r border-line bg-canvas" />
                <div className="w-full border-t border-dashed border-line" />
                <span className="absolute -right-[9px] h-4 w-4 rounded-full border-l border-line bg-canvas" />
              </div>

              {/* Bottom ticket section */}
              <div className="flex flex-1 flex-col p-6 pt-5">
                {/* Code plate */}
                <div className="flex items-center justify-between gap-2 border border-line bg-canvas px-4 py-3">
                  <div>
                    <span className="block text-[0.6rem] uppercase tracking-[0.2em] text-[#5c564f]">
                      {fr ? "Utiliser le code" : "Use code"}
                    </span>
                    <span className="font-mono text-base font-semibold tracking-[0.12em] text-ink select-all">
                      {coupon.code}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(coupon.code)}
                    aria-label={fr ? `Copier le code ${coupon.code}` : `Copy code ${coupon.code}`}
                    className="inline-flex min-h-[36px] min-w-[36px] cursor-pointer items-center justify-center rounded-sm border border-line bg-paper px-2.5 text-ink transition-colors hover:border-ink"
                  >
                    {isCopied ? (
                      <Check className="h-4 w-4 text-emerald-700" aria-hidden />
                    ) : (
                      <Copy className="h-4 w-4" aria-hidden />
                    )}
                  </button>
                </div>

                {/* Usage conditions & metadata */}
                <ul className="mt-4 space-y-1.5 text-xs text-[#5c564f]">
                  {coupon.minSubtotal > 0 ? (
                    <li className="flex items-center justify-between gap-2">
                      <span>{fr ? "Achat minimum" : "Minimum purchase"}</span>
                      <span className="font-medium text-ink">{formatXAF(coupon.minSubtotal)}</span>
                    </li>
                  ) : null}
                  <li className="flex items-center justify-between gap-2">
                    <span>{fr ? "Catégories éligibles" : "Eligible categories"}</span>
                    <span className="font-medium text-ink">
                      {coupon.categoryName || (fr ? "Toutes les catégories" : "All categories")}
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2">
                    <span>{fr ? "Expiration" : "Expiry date"}</span>
                    <span className="font-medium text-ink">
                      {coupon.expiresAt ? formatDate(coupon.expiresAt) : fr ? "Sans limite" : "No expiry"}
                    </span>
                  </li>
                  {coupon.remainingUses !== null ? (
                    <li className="flex items-center justify-between gap-2">
                      <span>{fr ? "Utilisations restantes" : "Remaining uses"}</span>
                      <span className="font-medium text-ink">
                        {coupon.remainingUses} / {coupon.usageLimit}
                      </span>
                    </li>
                  ) : null}
                  {coupon.firstOrderOnly ? (
                    <li className="pt-0.5 text-[0.72rem] font-medium text-[#7c4920]">
                      • {fr ? "Valable uniquement sur votre première commande." : "First qualifying purchase only."}
                    </li>
                  ) : null}
                </ul>

                {/* Action buttons */}
                <div className="mt-auto grid grid-cols-2 gap-2.5 pt-5">
                  <button
                    type="button"
                    onClick={() => handleCopy(coupon.code)}
                    className={`btn min-h-[44px] !px-3 !py-2.5 !text-[0.68rem] transition-colors ${
                      isCopied
                        ? "border-emerald-700 bg-emerald-700 text-white"
                        : "btn-secondary"
                    }`}
                  >
                    {isCopied ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden />
                        <span>{fr ? "Copié" : "Copied"}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden />
                        <span>{fr ? "Copier le code" : "Copy Code"}</span>
                      </>
                    )}
                  </button>
                  <Link
                    href={coupon.shopHref}
                    className="btn btn-primary min-h-[44px] !px-3 !py-2.5 !text-[0.68rem]"
                  >
                    <span>{fr ? "Acheter" : "Shop Now"}</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
