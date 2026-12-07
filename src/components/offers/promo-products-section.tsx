"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Clock, SlidersHorizontal, Sparkles, Tag } from "lucide-react";
import type { PromotionalProductCard } from "@/lib/offers";
import type { Locale } from "@/lib/i18n";
import { formatDate, formatXAF } from "@/lib/utils";

type SortKey = "discount_desc" | "savings_desc" | "ending_soon" | "price_asc";

function formatCountdown(remainingMs: number, fr: boolean): string {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (days > 0) {
    return fr
      ? `${days}j ${pad(hours)}h ${pad(mins)}m`
      : `${days}d ${pad(hours)}h ${pad(mins)}m`;
  }
  return `${pad(hours)}h ${pad(mins)}m ${pad(secs)}s`;
}

function badgeTone(badge: string): string {
  switch (badge) {
    case "FLASH SALE":
      return "bg-[#9b5f2f] text-white border-[#9b5f2f]";
    case "HOT DEAL":
      return "bg-[#1b1917] text-white border-[#1b1917]";
    case "LIMITED OFFER":
      return "bg-white/95 text-[#1b1917] border-[#1b1917]/20";
    case "BEST PRICE":
      return "bg-[#2f3630] text-white border-[#2f3630]";
    case "NEW PROMOTION":
      return "bg-white/95 text-[#9b5f2f] border-[#9b5f2f]/35";
    default:
      return "bg-white/95 text-[#1b1917] border-line";
  }
}

export function PromoProductsSection({
  initialProducts,
  serverNowMs,
  locale,
  hasActiveCoupons,
  isBackOffice,
}: {
  initialProducts: PromotionalProductCard[];
  serverNowMs: number;
  locale: Locale;
  hasActiveCoupons: boolean;
  isBackOffice: boolean;
}) {
  const fr = locale === "fr";
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [sortBy, setSortBy] = useState<SortKey>("discount_desc");
  const [showAll, setShowAll] = useState(false);
  const [nowMs, setNowMs] = useState<number>(serverNowMs);

  const hasTimedPromos = useMemo(
    () => initialProducts.some((p) => Boolean(p.promoEndsAt)),
    [initialProducts],
  );

  // Tick every second only when at least one active product has an expiry countdown.
  // Automatically hides any promotion the moment its end timestamp passes.
  useEffect(() => {
    if (!hasTimedPromos) return;
    const syncOffset = Date.now() - serverNowMs;
    const timer = window.setInterval(() => {
      setNowMs(Date.now() - syncOffset);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasTimedPromos, serverNowMs]);

  const liveProducts = useMemo(() => {
    return initialProducts.filter((p) => {
      if (!p.promoEndsAt) return true;
      const endTs = Date.parse(p.promoEndsAt);
      return Number.isNaN(endTs) || endTs > nowMs;
    });
  }, [initialProducts, nowMs]);

  const categories = useMemo(() => {
    const map = new Map<string, { slug: string; name: string; count: number }>();
    for (const p of liveProducts) {
      if (!p.categorySlug || !p.categoryName) continue;
      const existing = map.get(p.categorySlug);
      if (existing) existing.count += 1;
      else map.set(p.categorySlug, { slug: p.categorySlug, name: p.categoryName, count: 1 });
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [liveProducts]);

  const filteredAndSorted = useMemo(() => {
    const base =
      selectedCategory === "all"
        ? liveProducts
        : liveProducts.filter((p) => p.categorySlug === selectedCategory);

    const copy = [...base];
    if (sortBy === "discount_desc") {
      copy.sort((a, b) => b.discountPercent - a.discountPercent || b.savings - a.savings);
    } else if (sortBy === "savings_desc") {
      copy.sort((a, b) => b.savings - a.savings || b.discountPercent - a.discountPercent);
    } else if (sortBy === "ending_soon") {
      copy.sort((a, b) => {
        const ae = a.promoEndsAt ? Date.parse(a.promoEndsAt) : Number.MAX_SAFE_INTEGER;
        const be = b.promoEndsAt ? Date.parse(b.promoEndsAt) : Number.MAX_SAFE_INTEGER;
        return ae - be || b.discountPercent - a.discountPercent;
      });
    } else if (sortBy === "price_asc") {
      copy.sort((a, b) => a.promoPrice - b.promoPrice);
    }
    return copy;
  }, [liveProducts, selectedCategory, sortBy]);

  const visibleProducts = showAll ? filteredAndSorted : filteredAndSorted.slice(0, 8);
  const canExpand = filteredAndSorted.length > 8;

  if (liveProducts.length === 0) {
    return (
      <div className="mt-10 border border-line bg-canvas/70 px-6 py-14 text-center sm:px-12">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-line bg-paper text-accent">
          <Sparkles className="h-5 w-5" />
        </div>
        <h3 className="display mt-5 text-2xl text-ink">
          {fr
            ? "Aucune promotion individuelle en cours"
            : "No piece-level markdowns are active right now"}
        </h3>
        <p className="mx-auto mt-3 max-w-lg text-sm leading-relaxed text-ink-soft">
          {fr
            ? "Dès qu'une pièce bénéficie d'un prix promotionnel dans notre back-office, elle apparaît automatiquement ici avec son pourcentage de réduction exact et sa date de fin."
            : "Every promotional offer on this page reflects live OSSZ Collection Backoffice pricing — never fabricated markdowns. Check our active coupon codes below or explore the full boutique."}
        </p>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          {hasActiveCoupons ? (
            <a href="#coupons" className="btn btn-primary">
              <Tag className="h-3.5 w-3.5" />
              {fr ? "Voir les codes promo actifs" : "Explore active coupons"}
            </a>
          ) : null}
          <Link href="/shop" className="btn btn-secondary">
            {fr ? "Parcourir la boutique" : "Browse full catalogue"}
          </Link>
          {isBackOffice ? (
            <Link href="/admin/products" className="btn btn-ghost text-accent">
              {fr ? "Gérer dans le back-office →" : "Set promo prices in Backoffice →"}
            </Link>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-10">
      {/* Filter & Sort Controls */}
      <div className="flex flex-col gap-4 border-y border-line py-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter promotions by category">
          <button
            type="button"
            onClick={() => {
              setSelectedCategory("all");
              setShowAll(true);
            }}
            className={`min-h-[38px] cursor-pointer rounded-full border px-4 py-1.5 text-xs tracking-[0.1em] uppercase transition-colors ${
              selectedCategory === "all"
                ? "border-ink bg-ink text-white"
                : "border-line bg-paper text-ink-soft hover:border-ink"
            }`}
          >
            {fr ? `Toutes les promotions (${liveProducts.length})` : `View All Promotions (${liveProducts.length})`}
          </button>
          {categories.map((cat) => {
            const active = selectedCategory === cat.slug;
            return (
              <button
                key={cat.slug}
                type="button"
                onClick={() => setSelectedCategory(cat.slug)}
                className={`min-h-[38px] cursor-pointer rounded-full border px-4 py-1.5 text-xs tracking-[0.08em] uppercase transition-colors ${
                  active
                    ? "border-ink bg-ink text-white"
                    : "border-line bg-paper text-ink-soft hover:border-ink"
                }`}
              >
                {cat.name} ({cat.count})
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2.5 self-start lg:self-auto">
          <SlidersHorizontal className="h-3.5 w-3.5 text-[#5c564f]" aria-hidden />
          <label htmlFor="promo-sort" className="text-[0.72rem] uppercase tracking-[0.14em] text-[#5c564f]">
            {fr ? "Trier" : "Sort"}
          </label>
          <select
            id="promo-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="field !w-auto min-h-[38px] !py-1.5 !pr-8 !text-xs"
          >
            <option value="discount_desc">
              {fr ? "Plus forte réduction (%)" : "Highest discount (%)"}
            </option>
            <option value="savings_desc">
              {fr ? "Plus grande économie (FCFA)" : "Biggest savings (FCFA)"}
            </option>
            <option value="ending_soon">
              {fr ? "Se termine bientôt" : "Ending soon"}
            </option>
            <option value="price_asc">
              {fr ? "Prix croissant" : "Price: low to high"}
            </option>
          </select>
        </div>
      </div>

      {/* Product Grid */}
      <div className="mt-8 grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {visibleProducts.map((product) => {
          const endTs = product.promoEndsAt ? Date.parse(product.promoEndsAt) : null;
          const remainingMs =
            endTs !== null && !Number.isNaN(endTs) ? Math.max(0, endTs - nowMs) : null;

          return (
            <article
              key={product.id}
              className="group flex flex-col border border-line bg-paper transition-colors duration-200 hover:border-ink/40"
            >
              {/* Image frame */}
              <Link
                href={`/product/${product.slug}`}
                className="relative block aspect-[3/4] overflow-hidden bg-accent-soft"
              >
                {product.image ? (
                  <Image
                    src={product.image}
                    alt={product.imageAlt || product.name}
                    fill
                    loading="lazy"
                    sizes="(min-width: 1280px) 25vw, (min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                    quality={65}
                    className="object-cover object-top transition-transform duration-700 ease-out group-hover:scale-[1.04]"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-xs uppercase tracking-[0.18em] text-[#5c564f]">
                    OSSZ
                  </div>
                )}

                {/* Top badges (only displayed when supported by actual data) */}
                <div className="absolute left-3 top-3 flex flex-wrap gap-1.5 pr-3">
                  <span className="border border-ink bg-ink px-2.5 py-1 text-[0.62rem] font-medium uppercase tracking-[0.16em] text-white">
                    {product.discountPercent}% OFF
                  </span>
                  {product.badge ? (
                    <span
                      className={`border px-2.5 py-1 text-[0.62rem] font-medium uppercase tracking-[0.16em] backdrop-blur-xs ${badgeTone(
                        product.badge,
                      )}`}
                    >
                      {product.badge}
                    </span>
                  ) : null}
                </div>

                {/* Live countdown timer for eligible time-limited promotions */}
                {remainingMs !== null && remainingMs > 0 ? (
                  <div
                    className="absolute inset-x-3 bottom-3 flex items-center justify-center gap-1.5 bg-ink/88 px-3 py-1.5 text-[0.66rem] font-medium tracking-[0.12em] text-white backdrop-blur-xs"
                    aria-label={
                      fr
                        ? `Temps restant : ${formatCountdown(remainingMs, fr)}`
                        : `Offer ends in ${formatCountdown(remainingMs, fr)}`
                    }
                  >
                    <Clock className="h-3 w-3 shrink-0 text-white/80" aria-hidden />
                    <span className="font-mono tabular-nums">
                      {fr ? "Fin dans " : "Ends in "}
                      {formatCountdown(remainingMs, fr)}
                    </span>
                  </div>
                ) : null}
              </Link>

              {/* Card Details */}
              <div className="flex flex-1 flex-col p-5">
                <p className="text-[0.66rem] font-medium uppercase tracking-[0.18em] text-[#5c564f]">
                  {[product.categoryName, product.collectionName].filter(Boolean).join(" · ") ||
                    "OSSZ Collection"}
                </p>
                <h3 className="mt-1.5 text-base font-medium leading-snug text-ink">
                  <Link href={`/product/${product.slug}`} className="link-underline">
                    {product.name}
                  </Link>
                </h3>

                {/* Exact pricing breakdown */}
                <div className="mt-3 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-2.5">
                    <span className="text-lg font-medium text-ink">
                      {formatXAF(product.promoPrice)}
                    </span>
                    <span className="text-xs text-[#6b655e] line-through">
                      {formatXAF(product.originalPrice)}
                    </span>
                  </div>
                  <p className="text-xs font-medium text-[#7c4920]">
                    {fr
                      ? `Économisez ${formatXAF(product.savings)} (${product.discountPercent}% de remise)`
                      : `You save ${formatXAF(product.savings)} · ${product.discountPercent}% OFF`}
                  </p>
                </div>

                {/* Expiry date & variant metadata */}
                <dl className="mt-4 space-y-1.5 border-t border-line pt-3.5 text-xs text-ink-soft">
                  {product.promoEndsAt ? (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#5c564f]">{fr ? "Valable jusqu'au" : "Valid until"}</dt>
                      <dd className="font-medium text-ink">{formatDate(product.promoEndsAt)}</dd>
                    </div>
                  ) : null}
                  {product.sizes.length > 0 ? (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#5c564f]">{fr ? "Tailles" : "Sizes"}</dt>
                      <dd className="text-right">{product.sizes.join(", ")}</dd>
                    </div>
                  ) : null}
                  {product.colours.length > 0 ? (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#5c564f]">{fr ? "Couleurs" : "Colours"}</dt>
                      <dd className="text-right">{product.colours.join(", ")}</dd>
                    </div>
                  ) : null}
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#5c564f]">{fr ? "Disponibilité" : "Availability"}</dt>
                    <dd
                      className={
                        !product.inStock
                          ? "font-medium text-red-700"
                          : product.lowStock
                            ? "font-medium text-[#7c4920]"
                            : "font-medium text-emerald-800"
                      }
                    >
                      {!product.inStock
                        ? fr
                          ? "Épuisé"
                          : "Sold out"
                        : product.lowStock
                          ? fr
                            ? `Stock limité (${product.totalStock})`
                            : `Only ${product.totalStock} left`
                          : fr
                            ? "En stock"
                            : "In stock"}
                    </dd>
                  </div>
                </dl>

                {/* Primary CTA -> exact PDP */}
                <div className="mt-auto pt-5">
                  <Link
                    href={`/product/${product.slug}`}
                    className="btn btn-primary w-full min-h-[44px] !py-3 !text-[0.7rem]"
                  >
                    <span>{fr ? "Acheter maintenant" : "Shop Now"}</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {canExpand ? (
        <div className="mt-10 text-center">
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="btn btn-secondary min-h-[44px]"
          >
            {showAll
              ? fr
                ? "Réduire l'affichage"
                : "Show fewer offers"
              : fr
                ? `Voir toutes les promotions (${filteredAndSorted.length})`
                : `View All Promotions (${filteredAndSorted.length})`}
          </button>
        </div>
      ) : null}
    </div>
  );
}
