import Image from "next/image";
import Link from "next/link";
import { Sparkles, Tag } from "lucide-react";
import { listActivePromoBanners } from "@/lib/discounts";
import type { BannerPlacement } from "@/lib/discount-types";
import { formatDate } from "@/lib/utils";

/**
 * Renders active Backoffice-uploaded promotional media banners assigned to a
 * specific website placement (`homepage`, `offers_page`, `cart`, `checkout`).
 * Returns `null` when no active public coupon targets that location.
 */
export async function PromoMediaStrip({
  placement,
  compact = false,
  className = "",
}: {
  placement: BannerPlacement;
  compact?: boolean;
  className?: string;
}) {
  const banners = await listActivePromoBanners(placement);
  if (banners.length === 0) return null;

  return (
    <section
      aria-label="Active promotional banners"
      data-promo-placement={placement}
      className={className}
    >
      <div className={`grid gap-4 ${banners.length > 1 && !compact ? "md:grid-cols-2" : ""}`}>
        {banners.map((banner) => (
          <div
            key={banner.couponId}
            className={`group relative overflow-hidden border border-line bg-[#1b1917] text-white ${
              compact ? "flex flex-col sm:flex-row" : "grid sm:grid-cols-[1.1fr_1fr]"
            }`}
          >
            <div
              className={`relative shrink-0 overflow-hidden bg-black/40 ${
                compact ? "h-36 w-full sm:h-auto sm:w-48" : "aspect-[16/10] sm:aspect-auto sm:min-h-[220px]"
              }`}
            >
              <Image
                src={banner.bannerImageUrl}
                alt={banner.name}
                fill
                loading="lazy"
                sizes={compact ? "(min-width: 640px) 192px, 100vw" : "(min-width: 768px) 50vw, 100vw"}
                quality={75}
                className="object-cover object-center transition-transform duration-500 group-hover:scale-[1.03]"
              />
            </div>

            <div className={`flex flex-1 flex-col justify-center ${compact ? "p-4" : "p-6 sm:p-8"}`}>
              <p className="inline-flex items-center gap-1.5 text-[0.62rem] font-medium uppercase tracking-[0.2em] text-[#e3c3a3]">
                {banner.isAutomatic ? (
                  <Sparkles className="h-3 w-3" aria-hidden />
                ) : (
                  <Tag className="h-3 w-3" aria-hidden />
                )}
                <span>{banner.campaignName || (banner.isAutomatic ? "Automatic Offer" : "Limited Offer")}</span>
              </p>
              <h3 className={`display mt-1.5 text-white ${compact ? "text-xl" : "text-2xl sm:text-3xl"}`}>
                {banner.name} · {banner.headline}
              </h3>
              {banner.description ? (
                <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-white/80">
                  {banner.description}
                </p>
              ) : null}
              <div className="mt-3.5 flex flex-wrap items-center gap-3 text-xs">
                {!banner.isAutomatic ? (
                  <span className="border border-white/30 bg-white/10 px-2.5 py-1 font-mono text-[0.72rem] tracking-[0.12em] text-white select-all">
                    CODE: {banner.code}
                  </span>
                ) : (
                  <span className="border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-[0.66rem] uppercase tracking-[0.12em] text-emerald-100">
                    Applied automatically
                  </span>
                )}
                {banner.expiresAt ? (
                  <span className="text-[0.68rem] text-white/65">
                    Ends {formatDate(banner.expiresAt)}
                  </span>
                ) : null}
                <Link
                  href={banner.ctaHref}
                  className="ml-auto text-[0.68rem] font-medium uppercase tracking-[0.16em] text-white underline underline-offset-4 hover:text-[#e3c3a3]"
                >
                  Details →
                </Link>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
