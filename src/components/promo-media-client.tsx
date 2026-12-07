"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Check,
  Copy,
  Lock,
  Sparkles,
  Tag,
} from "lucide-react";
import { applyCoupon } from "@/lib/actions";
import { optimizeImageKitImageUrl } from "@/lib/imagekit-url";
import type { PublicPromoMediaItem } from "@/lib/promo-media-types";
import { formatDate } from "@/lib/utils";

const PLAY_EVENT = "ossz:promo-video-play";
let activeVideoInstanceId: string | null = null;

function PromoVideoPlayer({
  src,
  poster,
  title,
  mutedAutoplay,
  showControls,
  compact,
}: {
  src: string;
  poster: string;
  title: string;
  mutedAutoplay: boolean;
  showControls: boolean;
  compact: boolean;
}) {
  const instanceId = useId();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Coordinate playback so multiple promotional videos NEVER play simultaneously (§6)
  useEffect(() => {
    const onOtherPlay = (ev: Event) => {
      const detail = (ev as CustomEvent<{ id: string }>).detail;
      if (detail?.id && detail.id !== instanceId) {
        const el = videoRef.current;
        if (el && !el.paused) {
          el.pause();
        }
      }
    };
    window.addEventListener(PLAY_EVENT, onOtherPlay);
    return () => {
      window.removeEventListener(PLAY_EVENT, onOtherPlay);
      if (activeVideoInstanceId === instanceId) {
        activeVideoInstanceId = null;
      }
    };
  }, [instanceId]);

  // Respect mutedAutoplay only when scrolled into view and no other promo video is playing
  useEffect(() => {
    if (!mutedAutoplay) return;
    const el = videoRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.55) {
          if (!activeVideoInstanceId || activeVideoInstanceId === instanceId) {
            el.muted = true;
            const p = el.play();
            if (p && typeof p.catch === "function") p.catch(() => {});
          }
        } else if (!el.paused) {
          el.pause();
          if (activeVideoInstanceId === instanceId) {
            activeVideoInstanceId = null;
          }
        }
      },
      { threshold: [0.25, 0.55] },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [instanceId, mutedAutoplay]);

  return (
    <video
      ref={videoRef}
      src={src}
      poster={poster ? optimizeImageKitImageUrl(poster, { width: 1200 }) : undefined}
      title={title}
      aria-label={title}
      controls={showControls}
      muted={mutedAutoplay}
      loop={mutedAutoplay}
      playsInline
      preload="metadata"
      onPlay={() => {
        activeVideoInstanceId = instanceId;
        window.dispatchEvent(new CustomEvent(PLAY_EVENT, { detail: { id: instanceId } }));
      }}
      onPause={() => {
        if (activeVideoInstanceId === instanceId) {
          activeVideoInstanceId = null;
        }
      }}
      onEnded={() => {
        if (activeVideoInstanceId === instanceId) {
          activeVideoInstanceId = null;
        }
      }}
      className={`block w-full bg-black object-contain ${
        compact ? "max-h-[260px]" : "max-h-[540px]"
      }`}
    />
  );
}

function visibilityClass(showDesktop: boolean, showMobile: boolean): string {
  if (showDesktop && showMobile) return "block";
  if (showDesktop && !showMobile) return "hidden md:block";
  if (!showDesktop && showMobile) return "block md:hidden";
  return "hidden";
}

function isExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function PromoMediaCard({
  item,
  compact,
  eager,
  variant,
}: {
  item: PublicPromoMediaItem;
  compact: boolean;
  eager: boolean;
  variant: "hero" | "editorial" | "compact" | "footer";
}) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const vis = visibilityClass(item.showDesktop, item.showMobile);
  const isGif = /\.gif(\?|$)/i.test(item.mediaUrl);
  const displayImgSrc = isGif
    ? item.mediaUrl
    : optimizeImageKitImageUrl(item.mediaUrl, {
        width: variant === "hero" ? 1600 : compact ? 900 : 1280,
      });

  const hasTextPanel = Boolean(
    item.heading ||
      item.description ||
      item.ctaLabel ||
      item.campaignName ||
      item.discountHeadline,
  );
  const ctaText =
    item.ctaLabel ||
    (item.ctaAction === "apply_coupon" ? "Apply Coupon" : "Shop Now");

  async function handleCopyCode() {
    try {
      await navigator.clipboard?.writeText(item.code);
    } catch {
      // Fallback
      const ta = document.createElement("textarea");
      ta.value = item.code;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(true);
    setStatusMsg({ ok: true, text: `Code ${item.code} copied — paste in your cart at checkout.` });
    window.setTimeout(() => setCopied(false), 2400);
  }

  function handleApplyCoupon() {
    setStatusMsg(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("code", item.code);
      const res = await applyCoupon({ ok: false, message: "" }, fd);
      setStatusMsg({ ok: res.ok, text: res.message });
      if (res.ok) {
        router.refresh();
        if (item.destinationUrl && item.destinationUrl === "/checkout") {
          router.push("/checkout");
        }
      }
    });
  }

  const mediaVisual =
    item.mediaType === "video" ? (
      <PromoVideoPlayer
        src={item.mediaUrl}
        poster={item.posterUrl}
        title={item.heading || item.couponName}
        mutedAutoplay={item.mutedAutoplay}
        showControls={item.showControls}
        compact={compact || variant === "footer"}
      />
    ) : (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={displayImgSrc}
        alt={item.altText}
        width={item.width ?? undefined}
        height={item.height ?? undefined}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        className={`block h-auto w-full object-contain ${
          variant === "hero"
            ? "max-h-[560px]"
            : variant === "footer"
              ? "max-h-[220px]"
              : compact
                ? "max-h-[280px]"
                : "max-h-[520px]"
        }`}
      />
    );

  const wrappedVisual =
    item.mediaType === "image" && item.destinationUrl && item.ctaAction !== "apply_coupon" ? (
      isExternalUrl(item.destinationUrl) ? (
        <a
          href={item.destinationUrl}
          target="_blank"
          rel="noreferrer"
          className="block w-full overflow-hidden bg-[#11100f]"
        >
          {mediaVisual}
        </a>
      ) : (
        <Link
          href={item.destinationUrl}
          className="block w-full overflow-hidden bg-[#11100f]"
        >
          {mediaVisual}
        </Link>
      )
    ) : (
      <div className="w-full overflow-hidden bg-[#11100f]">{mediaVisual}</div>
    );

  const isHorizontal = compact || variant === "footer" || variant === "editorial";

  return (
    <article
      data-promo-media-id={item.id}
      data-promo-code={item.code}
      className={`${vis} overflow-hidden border border-line bg-[#181614] text-white shadow-[0_14px_38px_-28px_rgba(27,25,23,0.45)]`}
    >
      <div
        className={
          isHorizontal && hasTextPanel
            ? variant === "footer" || compact
              ? "grid items-center sm:grid-cols-[minmax(180px,38%)_1fr]"
              : "grid items-center lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.9fr)]"
            : "flex flex-col"
        }
      >
        {/* Preserves original infographic/video aspect ratio — zero text cropping */}
        <div className="flex w-full items-center justify-center bg-[#11100f]">
          {wrappedVisual}
        </div>

        {hasTextPanel ? (
          <div
            className={`flex min-w-0 flex-col justify-center ${
              variant === "footer"
                ? "p-4 sm:p-5"
                : compact
                  ? "p-4 sm:p-6"
                  : "p-6 sm:p-8 lg:p-10"
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[0.62rem] font-medium uppercase tracking-[0.22em] text-[#e3c3a3]">
                {item.isPersonalReward ? (
                  <Lock className="h-3 w-3" aria-hidden />
                ) : item.isAutomatic ? (
                  <Sparkles className="h-3 w-3" aria-hidden />
                ) : (
                  <Tag className="h-3 w-3" aria-hidden />
                )}
                <span>
                  {item.campaignName ||
                    (item.isPersonalReward
                      ? "Exclusive For You"
                      : item.isAutomatic
                        ? "Automatic Offer"
                        : "Promotional Offer")}
                </span>
              </span>
              <span className="border border-white/25 bg-white/10 px-2 py-0.5 text-[0.6rem] font-medium uppercase tracking-[0.14em] text-white">
                {item.discountHeadline}
              </span>
            </div>

            <h3
              className={`display mt-2.5 text-white ${
                variant === "footer" || compact
                  ? "text-xl sm:text-2xl"
                  : "text-2xl sm:text-3xl lg:text-4xl"
              }`}
            >
              {item.heading || item.couponName}
            </h3>

            {item.description ? (
              <p
                className={`mt-2.5 leading-relaxed text-white/80 ${
                  variant === "footer" || compact ? "text-xs sm:text-sm" : "text-sm"
                }`}
              >
                {item.description}
              </p>
            ) : null}

            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              {item.ctaAction === "apply_coupon" && !item.isAutomatic ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={handleApplyCoupon}
                  className="btn min-h-[42px] bg-white !px-5 !py-2.5 !text-[0.68rem] text-ink hover:bg-accent hover:text-white"
                >
                  <span>{pending ? "Applying…" : ctaText}</span>
                </button>
              ) : isExternalUrl(item.destinationUrl) ? (
                <a
                  href={item.destinationUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn min-h-[42px] bg-white !px-5 !py-2.5 !text-[0.68rem] text-ink hover:bg-accent hover:text-white"
                >
                  <span>{ctaText}</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </a>
              ) : (
                <Link
                  href={item.destinationUrl}
                  className="btn min-h-[42px] bg-white !px-5 !py-2.5 !text-[0.68rem] text-ink hover:bg-accent hover:text-white"
                >
                  <span>{ctaText}</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              )}

              {!item.isAutomatic ? (
                <button
                  type="button"
                  onClick={handleCopyCode}
                  aria-label={`Copy coupon code ${item.code}`}
                  className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 border border-white/30 bg-white/8 px-3.5 py-2 font-mono text-xs tracking-[0.12em] text-white transition-colors hover:border-white hover:bg-white/15"
                >
                  <span>{item.code}</span>
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-300" aria-hidden />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-white/75" aria-hidden />
                  )}
                </button>
              ) : (
                <span className="border border-emerald-300/35 bg-emerald-500/15 px-3 py-2 text-[0.65rem] font-medium uppercase tracking-[0.14em] text-emerald-100">
                  No code required
                </span>
              )}

              {item.expiresAt ? (
                <span className="text-[0.7rem] text-white/65">
                  Ends {formatDate(item.expiresAt)}
                </span>
              ) : null}
            </div>

            {statusMsg ? (
              <p
                role="status"
                className={`mt-3 text-xs leading-relaxed ${
                  statusMsg.ok ? "text-emerald-200" : "text-amber-200"
                }`}
              >
                {statusMsg.text}{" "}
                {!statusMsg.ok && item.destinationUrl ? (
                  <Link href={item.destinationUrl} className="underline underline-offset-4">
                    Browse eligible pieces →
                  </Link>
                ) : null}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

export function PromoMediaGalleryClient({
  items,
  placement,
  compact = false,
  variant = "editorial",
  eager = false,
  className = "",
}: {
  items: PublicPromoMediaItem[];
  placement: string;
  compact?: boolean;
  variant?: "hero" | "editorial" | "compact" | "footer";
  eager?: boolean;
  className?: string;
}) {
  if (items.length === 0) return null;

  return (
    <section
      aria-label="Promotional offers"
      data-promo-placement={placement}
      className={`overflow-x-clip ${className}`}
    >
      <div className="space-y-4">
        {items.map((item) => (
          <PromoMediaCard
            key={`${placement}-${item.id}`}
            item={item}
            compact={compact}
            eager={eager}
            variant={variant}
          />
        ))}
      </div>
    </section>
  );
}
