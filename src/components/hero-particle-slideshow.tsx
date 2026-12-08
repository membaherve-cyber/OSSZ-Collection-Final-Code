"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Locale } from "@/lib/i18n";
import { computeContainRect, type ContainRect } from "@/lib/hero-transitions";
import { DEFAULT_HERO_SLIDES, type HeroPhoto } from "@/lib/hero-slides";

/**
 * Unhurried, slow-motion luxury editorial slideshow cadence:
 * - Initial resting dwell before first transition: 5,000 ms
 * - Resting image display dwell per slide: 8,000 ms
 * - Slow GPU-composited transition (matches --hero-transition-ms in globals.css): 4,200 ms
 * Total cycle per slide after first = 12,200 ms.
 */
const INITIAL_DISPLAY_DURATION_MS = 5000;
const DISPLAY_DURATION_MS = 8000;
const TRANSITION_DURATION_MS = 4200;
const SLIDE_INTERVAL_MS = DISPLAY_DURATION_MS + TRANSITION_DURATION_MS;
const IMAGE_READY_RETRY_MS = 250;
const MAX_IMAGE_WAIT_MS = 4000;

export type HeroTransitionType =
  | "fade"
  | "zoom-in"
  | "zoom-out"
  | "slide-left"
  | "slide-right"
  | "slide-up"
  | "slide-down"
  | "drift-left"
  | "drift-right"
  | "rise-zoom";

const TRANSITION_TYPES: readonly HeroTransitionType[] = [
  "fade",
  "zoom-in",
  "zoom-out",
  "slide-left",
  "slide-right",
  "slide-up",
  "slide-down",
  "drift-left",
  "drift-right",
  "rise-zoom",
] as const;

export interface HeroParticleSlideshowProps {
  locale: Locale;
  photos?: HeroPhoto[];
  ctaLabel: string;
  ctaHref: string;
  bookLabel: string;
}

function randomIndex(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

function createShuffledBag(): HeroTransitionType[] {
  const bag = [...TRANSITION_TYPES];
  for (let i = bag.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    const tmp = bag[i];
    bag[i] = bag[j];
    bag[j] = tmp;
  }
  return bag;
}

/**
 * Draws the next random transition from a Fisher-Yates shuffled bag so every
 * transition appears evenly in unpredictable order while excluding:
 *   1. `lastGlobal` — prevents consecutive duplicate transitions.
 *   2. `lastForIncoming` — guarantees the incoming slide always receives a fresh
 *      CSS animation-name so @keyframes reliably restart even on a 2-slide deck
 *      without ever resetting a slide's class while active or previous.
 */
function drawRandomTransition(
  bag: HeroTransitionType[],
  lastGlobal: HeroTransitionType | null,
  lastForIncoming?: HeroTransitionType,
): HeroTransitionType {
  if (bag.length === 0) {
    bag.push(...createShuffledBag());
  }

  let pickIdx = bag.findIndex(
    (type) => type !== lastGlobal && type !== lastForIncoming,
  );

  if (pickIdx === -1) {
    // Only excluded entry/entries left in current bag — replenish with a fresh shuffle.
    bag.push(...createShuffledBag());
    pickIdx = bag.findIndex(
      (type) => type !== lastGlobal && type !== lastForIncoming,
    );
  }

  if (pickIdx === -1) {
    pickIdx = 0;
  }

  const [chosen] = bag.splice(pickIdx, 1);
  return chosen;
}

/** Shared overlap of two centered contain rects so CTAs stay inside both photo bounds. */
function intersectContainRects(a: ContainRect, b: ContainRect): ContainRect {
  const left = Math.max(a.dx, b.dx);
  const top = Math.max(a.dy, b.dy);
  const right = Math.min(a.dx + a.dw, b.dx + b.dw);
  const bottom = Math.min(a.dy + a.dh, b.dy + b.dh);
  if (right - left >= 160 && bottom - top >= 120) {
    return { dx: left, dy: top, dw: right - left, dh: bottom - top };
  }
  return b;
}

/**
 * Flicker-free stacked hero slideshow with slow, random luxury transitions.
 *
 * All slide images stay permanently mounted inside the stage (`position: absolute;
 * inset: 0; loading="eager"`), promoted to GPU layers (`will-change: transform, opacity;
 * transform: translateZ(0); backface-visibility: hidden;`).
 *
 * Layer stacking invariant:
 *   - `previousIndex` stays underneath at `z-index: 1`, `opacity: 1`, with its
 *     finished transition class and final transform completely frozen.
 *   - `currentIndex` animates slowly (`4,200 ms`) on top at `z-index: 2` from its
 *     random starting state (`fade`, `zoom-in`, `zoom-out`, `slide-left`, `slide-right`,
 *     `slide-up`, `slide-down`, `drift-left`, `drift-right`, or `rise-zoom`) to
 *     `opacity: 1, transform: scale(1) translate(0, 0) translateZ(0)` with `fill-mode: both`.
 *   - Nothing resets when a transition finishes — a slide's class/transform is only
 *     cleared once it is no longer the active (`currentIndex`) or `previousIndex` slide,
 *     while fully occluded behind `previousIndex` at `z-index: 0, opacity: 0`.
 */
export function HeroParticleSlideshow({
  locale,
  photos,
  ctaLabel,
  ctaHref,
  bookLabel,
}: HeroParticleSlideshowProps) {
  const slideList: readonly HeroPhoto[] =
    photos && photos.length > 0 ? photos : DEFAULT_HERO_SLIDES;
  const slidesKey = slideList.map((p) => p.src).join("|");

  return (
    <HeroSlideshowStage
      key={slidesKey}
      locale={locale}
      slideList={slideList}
      ctaLabel={ctaLabel}
      ctaHref={ctaHref}
      bookLabel={bookLabel}
    />
  );
}

interface HeroSlideshowStageProps {
  locale: Locale;
  slideList: readonly HeroPhoto[];
  ctaLabel: string;
  ctaHref: string;
  bookLabel: string;
}

function HeroSlideshowStage({
  locale,
  slideList,
  ctaLabel,
  ctaHref,
  bookLabel,
}: HeroSlideshowStageProps) {
  const slideCount = slideList.length;

  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [previousIndex, setPreviousIndex] = useState<number | null>(null);
  const [transitionType, setTransitionType] = useState<HeroTransitionType>("fade");
  // Maps only active (`currentIndex`) and frozen (`previousIndex`) slide indices
  // to their assigned transition class so a slide's class/transform is never
  // stripped until it drops out of both roles.
  const [slideTransitions, setSlideTransitions] = useState<
    Partial<Record<number, HeroTransitionType>>
  >({});
  const [overlayReady, setOverlayReady] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const imgRefs = useRef<Array<HTMLImageElement | null>>([]);
  const failedIndicesRef = useRef<Set<number>>(new Set());

  const currentIndexRef = useRef<number>(0);
  const previousIndexRef = useRef<number | null>(null);
  const transitionBagRef = useRef<HeroTransitionType[]>([]);
  const lastTransitionRef = useRef<HeroTransitionType | null>(null);
  const slideTransitionsRef = useRef<Partial<Record<number, HeroTransitionType>>>({});
  const transitionLockUntilRef = useRef<number>(0);
  const pendingManualIndexRef = useRef<number | null>(null);

  const timerRef = useRef<number | null>(null);
  const manualFlushTimerRef = useRef<number | null>(null);
  const nextTickDueRef = useRef<number>(0);
  const remainingMsRef = useRef<number | null>(null);
  const waitStartedAtRef = useRef<number | null>(null);
  const overlayReadyRef = useRef<boolean>(false);

  const syncOverlayBounds = useCallback(
    (activeIdx: number, prevIdx: number | null) => {
      const container = containerRef.current;
      const overlay = overlayRef.current;
      if (!container || !overlay) return;

      const boxW = Math.max(1, container.clientWidth);
      const boxH = Math.max(1, container.clientHeight);
      const activeImg = imgRefs.current[activeIdx];
      if (!activeImg || !activeImg.complete || activeImg.naturalWidth <= 0) return;

      const activeRect = computeContainRect(
        boxW,
        boxH,
        activeImg.naturalWidth,
        activeImg.naturalHeight,
      );

      let targetRect = activeRect;
      if (prevIdx !== null && prevIdx !== activeIdx) {
        const prevImg = imgRefs.current[prevIdx];
        if (prevImg && prevImg.complete && prevImg.naturalWidth > 0) {
          const prevRect = computeContainRect(
            boxW,
            boxH,
            prevImg.naturalWidth,
            prevImg.naturalHeight,
          );
          targetRect = intersectContainRects(prevRect, activeRect);
        }
      }

      if (targetRect.dw <= 0 || targetRect.dh <= 0) return;
      overlay.style.width = `${Math.floor(targetRect.dw)}px`;
      overlay.style.top = `${Math.ceil(targetRect.dy)}px`;
      overlay.style.height = `${Math.floor(targetRect.dh)}px`;

      if (!overlayReadyRef.current) {
        overlayReadyRef.current = true;
        setOverlayReady(true);
      }
    },
    [],
  );

  const clearScheduledTimers = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (manualFlushTimerRef.current !== null) {
      window.clearTimeout(manualFlushTimerRef.current);
      manualFlushTimerRef.current = null;
    }
  }, []);

  const commitTransition = useCallback(
    (targetIdx: number) => {
      const fromIdx = currentIndexRef.current;
      if (slideCount < 2 || targetIdx === fromIdx) return;

      const nextType = drawRandomTransition(
        transitionBagRef.current,
        lastTransitionRef.current,
        slideTransitionsRef.current[targetIdx],
      );

      // Retain previousIndex's finished transition class verbatim so its
      // completed transform stays frozen without restarting or popping.
      // Any other index (now neither current nor previous) drops its class here
      // while completely occluded at z-index: 0, opacity: 0.
      const nextMap: Partial<Record<number, HeroTransitionType>> = {};
      const prevClass = slideTransitionsRef.current[fromIdx];
      if (prevClass) {
        nextMap[fromIdx] = prevClass;
      }
      nextMap[targetIdx] = nextType;

      previousIndexRef.current = fromIdx;
      currentIndexRef.current = targetIdx;
      lastTransitionRef.current = nextType;
      slideTransitionsRef.current = nextMap;
      transitionLockUntilRef.current = performance.now() + TRANSITION_DURATION_MS;
      waitStartedAtRef.current = null;

      syncOverlayBounds(targetIdx, fromIdx);

      // Batched into a single React commit so z-index & animation classes apply atomically.
      setPreviousIndex(fromIdx);
      setCurrentIndex(targetIdx);
      setTransitionType(nextType);
      setSlideTransitions(nextMap);
    },
    [slideCount, syncOverlayBounds],
  );

  const scheduleNextAdvance = useCallback(
    (initialDelayMs: number) => {
      const arm = (delayMs: number) => {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (slideCount < 2 || typeof document === "undefined" || document.hidden) {
          return;
        }

        const clampedDelay = Math.max(50, delayMs);
        nextTickDueRef.current = performance.now() + clampedDelay;

        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          if (document.hidden) return;

          const now = performance.now();
          const targetIdx = (currentIndexRef.current + 1) % slideCount;
          const targetImg = imgRefs.current[targetIdx];
          const isReady =
            Boolean(targetImg && targetImg.complete && targetImg.naturalWidth > 0) ||
            failedIndicesRef.current.has(targetIdx);

          if (!isReady) {
            if (waitStartedAtRef.current === null) {
              waitStartedAtRef.current = now;
            }
            if (now - waitStartedAtRef.current < MAX_IMAGE_WAIT_MS) {
              arm(IMAGE_READY_RETRY_MS);
              return;
            }
          }

          commitTransition(targetIdx);
          arm(SLIDE_INTERVAL_MS);
        }, clampedDelay);
      };

      arm(initialDelayMs);
    },
    [commitTransition, slideCount],
  );

  const handleManualSelect = useCallback(
    (targetIdx: number) => {
      if (slideCount < 2) return;
      if (targetIdx === currentIndexRef.current) {
        pendingManualIndexRef.current = null;
        return;
      }

      const targetImg = imgRefs.current[targetIdx];
      if (
        targetImg &&
        (!targetImg.complete || targetImg.naturalWidth <= 0) &&
        !failedIndicesRef.current.has(targetIdx)
      ) {
        return;
      }

      const remainingLock = transitionLockUntilRef.current - performance.now();
      if (remainingLock > 30) {
        // Queue the user's choice until the current slow 4.2s fade finishes at
        // opacity: 1 so we never demote a half-transparent layer underneath.
        pendingManualIndexRef.current = targetIdx;
        if (manualFlushTimerRef.current !== null) {
          window.clearTimeout(manualFlushTimerRef.current);
        }
        manualFlushTimerRef.current = window.setTimeout(() => {
          manualFlushTimerRef.current = null;
          const queued = pendingManualIndexRef.current;
          pendingManualIndexRef.current = null;
          if (queued === null || queued === currentIndexRef.current) return;
          commitTransition(queued);
          scheduleNextAdvance(SLIDE_INTERVAL_MS);
        }, Math.ceil(remainingLock) + 20);
        return;
      }

      pendingManualIndexRef.current = null;
      if (manualFlushTimerRef.current !== null) {
        window.clearTimeout(manualFlushTimerRef.current);
        manualFlushTimerRef.current = null;
      }
      commitTransition(targetIdx);
      scheduleNextAdvance(SLIDE_INTERVAL_MS);
    },
    [commitTransition, scheduleNextAdvance, slideCount],
  );

  const handleImageLoad = useCallback(
    (idx: number, img: HTMLImageElement) => {
      failedIndicesRef.current.delete(idx);
      if (typeof img.decode === "function") {
        img.decode().catch(() => {});
      }
      if (idx === currentIndexRef.current || idx === previousIndexRef.current) {
        syncOverlayBounds(currentIndexRef.current, previousIndexRef.current);
      }
    },
    [syncOverlayBounds],
  );

  const handleImageError = useCallback((idx: number) => {
    failedIndicesRef.current.add(idx);
  }, []);

  // Pre-decode cached images on mount and keep CTA overlay locked to image bounds on resize.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    for (let i = 0; i < slideCount; i += 1) {
      const img = imgRefs.current[i];
      if (img && img.complete && img.naturalWidth > 0 && typeof img.decode === "function") {
        img.decode().catch(() => {});
      }
    }

    syncOverlayBounds(currentIndexRef.current, previousIndexRef.current);

    const ro = new ResizeObserver(() => {
      syncOverlayBounds(currentIndexRef.current, previousIndexRef.current);
    });
    ro.observe(container);

    // Fallback reveal so CTAs never stay hidden if the initial image fails to load.
    const revealTimer = window.setTimeout(() => {
      if (!overlayReadyRef.current) {
        overlayReadyRef.current = true;
        setOverlayReady(true);
      }
    }, 1500);

    return () => {
      ro.disconnect();
      window.clearTimeout(revealTimer);
    };
  }, [slideCount, syncOverlayBounds]);

  // Automatic cycling with clean pause/resume on tab visibility changes.
  useEffect(() => {
    if (slideCount < 2) return;

    scheduleNextAdvance(INITIAL_DISPLAY_DURATION_MS);

    const onVisibilityChange = () => {
      if (document.hidden) {
        remainingMsRef.current = Math.max(
          500,
          nextTickDueRef.current - performance.now(),
        );
        pendingManualIndexRef.current = null;
        clearScheduledTimers();
      } else {
        const resumeDelay = remainingMsRef.current ?? DISPLAY_DURATION_MS;
        remainingMsRef.current = null;
        scheduleNextAdvance(resumeDelay);
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      pendingManualIndexRef.current = null;
      clearScheduledTimers();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [clearScheduledTimers, scheduleNextAdvance, slideCount]);

  const fr = locale === "fr";
  const safeCurrentIndex = currentIndex < slideCount ? currentIndex : 0;

  return (
    <section
      aria-label={
        fr ? "Diaporama phare OSSZ Collections" : "OSSZ Collections Hero Slideshow"
      }
      aria-roledescription="carousel"
      data-current-index={safeCurrentIndex}
      data-previous-index={previousIndex === null ? "" : previousIndex}
      data-transition-type={transitionType}
      data-transition-ms={TRANSITION_DURATION_MS}
      className="relative w-full overflow-hidden bg-[#000000]"
      style={{
        backgroundColor: "#000000",
        height: "90vh",
        minHeight: "600px",
      }}
    >
      <h1 className="sr-only">OSSZ Collections</h1>

      {/* Permanently mounted stacked image layers over solid #000000 */}
      <div
        ref={containerRef}
        className="absolute inset-0 h-full w-full overflow-hidden bg-[#000000]"
        style={{ backgroundColor: "#000000" }}
      >
        {slideList.map((photo, idx) => {
          const isCurrent = idx === safeCurrentIndex;
          const isPrevious = previousIndex !== null && idx === previousIndex && !isCurrent;
          const slideState = isCurrent ? "current" : isPrevious ? "previous" : "idle";

          // Preserve a slide's transition class while it is current OR previous;
          // remove it only once the slide becomes idle behind both visible layers.
          const appliedTransition =
            isCurrent || isPrevious ? slideTransitions[idx] : undefined;

          const layerClasses = [
            "hero-slide-layer",
            isCurrent
              ? "hero-slide-layer--current"
              : isPrevious
                ? "hero-slide-layer--previous"
                : "hero-slide-layer--idle",
            appliedTransition ? `hero-slide-layer--enter-${appliedTransition}` : "",
          ]
            .filter(Boolean)
            .join(" ");

          const imgClasses = [
            "hero-slide-img",
            appliedTransition ? `hero-slide-img--enter-${appliedTransition}` : "",
          ]
            .filter(Boolean)
            .join(" ");

          return (
            <div
              key={photo.id}
              aria-hidden={!isCurrent}
              data-slide-index={idx}
              data-slide-state={slideState}
              data-slide-transition={appliedTransition ?? "initial"}
              className={layerClasses}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <picture className="contents">
                {photo.src.startsWith("/hero/optimized/") && photo.src.endsWith(".webp") ? (
                  <source srcSet={photo.src.replace(/\.webp$/, ".avif")} type="image/avif" />
                ) : null}
                <img
                  ref={(node) => {
                    imgRefs.current[idx] = node;
                  }}
                  src={photo.src}
                  alt={fr ? photo.altFr : photo.alt}
                  loading="eager"
                  decoding="async"
                  fetchPriority={idx === 0 ? "high" : "auto"}
                  draggable={false}
                  onLoad={(event) => handleImageLoad(idx, event.currentTarget)}
                  onError={() => handleImageError(idx)}
                  className={imgClasses}
                />
              </picture>
            </div>
          );
        })}
      </div>

      {/* Image-confined overlay: locks gradient, CTA buttons, and slide indicators strictly inside the photo edges */}
      <div
        ref={overlayRef}
        className={`pointer-events-none absolute z-20 flex flex-col items-center justify-end overflow-hidden text-center text-white transition-[opacity,width] duration-700 ${
          overlayReady ? "opacity-100" : "opacity-0"
        }`}
        style={{
          left: "50%",
          top: 0,
          width: "min(100%, calc(max(90vh, 600px) * 0.6667))",
          height: "100%",
          transform: "translateX(-50%)",
        }}
      >
        {/* Subtle bottom contrast gradient strictly inside the photograph bounds */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-black/75 via-black/25 to-transparent"
        />

        <div className="relative z-10 flex w-full flex-col items-center px-4 pb-7 sm:px-5 md:pb-10">
          <div className="pointer-events-auto flex w-full flex-wrap items-center justify-center gap-2 sm:gap-2.5">
            <Link
              href={ctaHref}
              className="btn btn-primary max-w-full bg-white text-ink hover:bg-accent hover:text-white !px-3.5 !py-2.5 !text-[0.65rem] !tracking-[0.1em] sm:!px-4 sm:!text-[0.68rem]"
            >
              {ctaLabel}
            </Link>
            <Link
              href="/appointments"
              className="btn max-w-full border border-white/25 bg-ink/80 text-white backdrop-blur-xs hover:border-accent hover:bg-accent hover:text-white !px-3.5 !py-2.5 !text-[0.65rem] !tracking-[0.1em] sm:!px-4 sm:!text-[0.68rem]"
            >
              {bookLabel}
            </Link>
          </div>

          {slideCount > 1 ? (
            <div
              className="pointer-events-auto mt-5 flex items-center gap-1"
              role="group"
              aria-label={
                fr
                  ? `Image ${safeCurrentIndex + 1} sur ${slideCount}`
                  : `Slide ${safeCurrentIndex + 1} of ${slideCount}`
              }
            >
              {slideList.map((photo, idx) => {
                const isActive = idx === safeCurrentIndex;
                return (
                  <button
                    key={photo.id}
                    type="button"
                    onClick={() => handleManualSelect(idx)}
                    aria-current={isActive ? "true" : undefined}
                    aria-label={
                      fr
                        ? `Afficher l'image ${idx + 1} sur ${slideCount}`
                        : `Show slide ${idx + 1} of ${slideCount}`
                    }
                    className="group flex cursor-pointer items-center px-1 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                  >
                    <span
                      className={`block h-[2px] transition-all duration-700 ${
                        isActive
                          ? "w-7 bg-white"
                          : "w-3 bg-white/30 group-hover:bg-white/60"
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
