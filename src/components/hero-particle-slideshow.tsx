"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Locale } from "@/lib/i18n";
import {
  TransitionSelector,
  computeContainRect,
  createTransitionInstance,
  type TransitionEffectId,
  type TransitionInstance,
} from "@/lib/hero-transitions";

/**
 * Unhurried, slow-motion luxury slideshow phase durations:
 * - Phase 1 (Image Display): 8,000 ms
 * - Phase 3 (Slow Canvas Vanishing Effect): 4,200 ms
 * Total cycle per individual image = 12,200 ms.
 */
const DISPLAY_DURATION_MS = 8000;
const TRANSITION_DURATION_MS = 4200;
/** Pre-build the next vanishing effect ahead of transition start for zero-flicker handoff. */
const PRECOMPUTE_LEAD_MS = 750;

/**
 * Exact, untouched original photographs supplied for the OSSZ hero slideshow.
 * Zero editing, cropping, recolouring, retouching, or re-compression.
 */
const DEFAULT_HERO_PHOTOS: readonly HeroPhoto[] = [
  {
    id: "hero-agbada",
    src: "/catalogue/ossz-indigo-agbada-1.jpg",
    alt: "OSSZ Collections indigo adire agbada ensemble with carved staff",
    altFr: "Ensemble agbada adire indigo OSSZ Collections avec bâton sculpté",
  },
  {
    id: "hero-sky-blue-suit",
    src: "/catalogue/ossz-sky-blue-suit-2.jpg",
    alt: "OSSZ Collections bespoke sky-blue tailored suit in atelier",
    altFr: "Costume sur-mesure bleu ciel OSSZ Collections dans l'atelier",
  },
  {
    id: "hero-slate-suit",
    src: "/catalogue/editorial-hero.jpg",
    alt: "OSSZ Collections slate-grey double-breasted suit with gold buttons",
    altFr: "Costume croisé gris ardoise à boutons dorés OSSZ Collections",
  },
  {
    id: "hero-ivory-vest",
    src: "/hero/slideshow-4.jpg",
    alt: "OSSZ Collections ivory sleeveless embroidered vest and tailored trouser set",
    altFr: "Ensemble gilet sans manches brodé ivoire et pantalon OSSZ Collections",
  },
] as const;

type EnginePhase = "display" | "transitioning" | "reduced-crossfade";

export interface HeroPhoto {
  id: string;
  src: string;
  alt: string;
  altFr: string;
}

export interface HeroParticleSlideshowProps {
  locale: Locale;
  ctaLabel: string;
  ctaHref: string;
  bookLabel: string;
  /** Photos to display in the slideshow. Defaults to the original supplied set. */
  photos?: ReadonlyArray<HeroPhoto>;
}

type HeroPhotos = ReadonlyArray<HeroPhoto>;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Multi-effect cinematic hero slideshow with 10 distinct HTML5 Canvas vanishing
 * transitions selected randomly without consecutive repetition.
 * Preserves unmodified original photography, exact natural aspect ratios,
 * solid #000000 side backgrounds, and untouched hero UI/navigation.
 */
export function HeroParticleSlideshow({
  locale,
  ctaLabel,
  ctaHref,
  bookLabel,
  photos,
}: HeroParticleSlideshowProps) {
  const heroPhotos: HeroPhotos = photos && photos.length > 0 ? photos : DEFAULT_HERO_PHOTOS;
  const [activeIndex, setActiveIndex] = useState(0);
  const [canvasVisible, setCanvasVisible] = useState(false);
  const [frameRect, setFrameRect] = useState<{ left: number; width: number; bottom: number } | null>(null);
  const imgFrontRef = useRef<HTMLImageElement | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const selector = new TransitionSelector();

    let cssW = container.clientWidth || 1200;
    let cssH = container.clientHeight || 700;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const loadedImgs: HTMLImageElement[] = heroPhotos.map((photo) => {
      const img = new window.Image();
      img.decoding = "async";
      img.src = photo.src;
      return img;
    });

    const motionMq = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reducedMotion = motionMq.matches;
    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
    };
    motionMq.addEventListener("change", onMotionChange);

    let phase: EnginePhase = "display";
    let currentIdx = 0;
    let nextIdx = 1;
    let cycleCount = 0;
    let phaseStartTs = performance.now();
    let pausedAtElapsed: number | null = null;
    let pendingEffect: TransitionEffectId | null = null;
    let activeTransition: TransitionInstance | null = null;
    let precomputedTransition: TransitionInstance | null = null;
    let pendingCanvasHideFrames = 0;
    let rafId = 0;
    let destroyed = false;

    const resizeCanvas = () => {
      cssW = Math.max(1, Math.round(container.clientWidth));
      cssH = Math.max(1, Math.round(container.clientHeight));
      dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      if (precomputedTransition) {
        precomputedTransition.dispose();
        precomputedTransition = null;
      }
    };

    resizeCanvas();

    const drawSolidBlack = () => {
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, cssW, cssH);
    };

    const drawContained = (img: HTMLImageElement, alpha = 1) => {
      if (!img.complete || img.naturalWidth <= 0 || alpha <= 0.001) return;
      const r = computeContainRect(cssW, cssH, img.naturalWidth, img.naturalHeight);
      ctx.save();
      ctx.globalAlpha = clamp01(alpha);
      ctx.drawImage(img, r.dx, r.dy, r.dw, r.dh);
      ctx.restore();
    };

    const completeTransition = (now: number) => {
      if (activeTransition) {
        activeTransition.dispose();
        activeTransition = null;
      }
      currentIdx = nextIdx;
      cycleCount += 1;
      phase = "display";
      phaseStartTs = now;

      // Paint crisp final incoming image over solid #000000 while React swaps underlying <img>
      drawSolidBlack();
      drawContained(loadedImgs[currentIdx], 1);
      setActiveIndex(currentIdx);
      pendingCanvasHideFrames = 3;
    };

    const startTransition = (now: number): boolean => {
      const fromImg = loadedImgs[currentIdx];
      const toIdx = (currentIdx + 1) % heroPhotos.length;
      const toImg = loadedImgs[toIdx];

      if (
        !fromImg.complete ||
        fromImg.naturalWidth <= 0 ||
        !toImg.complete ||
        toImg.naturalWidth <= 0
      ) {
        return false;
      }

      nextIdx = toIdx;
      phaseStartTs = now;
      pendingCanvasHideFrames = 0;

      if (reducedMotion) {
        if (precomputedTransition) {
          precomputedTransition.dispose();
          precomputedTransition = null;
        }
        pendingEffect = null;
        phase = "reduced-crossfade";
        drawSolidBlack();
        drawContained(fromImg, 1);
        setCanvasVisible(true);
        return true;
      }

      if (
        precomputedTransition &&
        precomputedTransition.fromIndex === currentIdx &&
        precomputedTransition.width === cssW &&
        precomputedTransition.height === cssH
      ) {
        activeTransition = precomputedTransition;
        precomputedTransition = null;
        pendingEffect = null;
      } else {
        if (precomputedTransition) {
          precomputedTransition.dispose();
          precomputedTransition = null;
        }
        const effect = pendingEffect ?? selector.next();
        pendingEffect = null;
        activeTransition = createTransitionInstance(
          effect,
          fromImg,
          currentIdx,
          cssW,
          cssH,
          dpr,
          cycleCount,
        );
      }

      if (!activeTransition) {
        phase = "reduced-crossfade";
        drawSolidBlack();
        drawContained(fromImg, 1);
        setCanvasVisible(true);
        return true;
      }

      phase = "transitioning";
      // Render exact Frame 0 (outgoing intact over #000000) before revealing canvas
      activeTransition.render(ctx, toImg, 0);
      setCanvasVisible(true);
      return true;
    };

    const ro = new ResizeObserver(() => {
      if (destroyed) return;
      const prevW = cssW;
      const prevH = cssH;
      resizeCanvas();
      if (
        phase === "transitioning" &&
        (Math.abs(cssW - prevW) > 8 || Math.abs(cssH - prevH) > 8)
      ) {
        completeTransition(performance.now());
      }
    });
    ro.observe(container);

    const tick = (now: number) => {
      if (destroyed) return;

      if (pendingCanvasHideFrames > 0) {
        pendingCanvasHideFrames -= 1;
        if (pendingCanvasHideFrames === 0 && phase === "display") {
          setCanvasVisible(false);
        }
      }

      const elapsed = now - phaseStartTs;

      if (phase === "display") {
        // Phase 2: Pre-sample / prepare the next distinct vanishing transition
        if (
          !reducedMotion &&
          !precomputedTransition &&
          elapsed >= DISPLAY_DURATION_MS - PRECOMPUTE_LEAD_MS
        ) {
          const fromImg = loadedImgs[currentIdx];
          if (fromImg.complete && fromImg.naturalWidth > 0) {
            if (!pendingEffect) {
              pendingEffect = selector.next();
            }
            precomputedTransition = createTransitionInstance(
              pendingEffect,
              fromImg,
              currentIdx,
              cssW,
              cssH,
              dpr,
              cycleCount,
            );
          }
        }

        // Trigger Phase 3 at exactly 7,000 ms
        if (elapsed >= DISPLAY_DURATION_MS) {
          startTransition(now);
        }
      } else if (phase === "transitioning") {
        const progress = clamp01(elapsed / TRANSITION_DURATION_MS);
        if (progress >= 1 || !activeTransition) {
          completeTransition(now);
        } else {
          activeTransition.render(ctx, loadedImgs[nextIdx], progress);
        }
      } else if (phase === "reduced-crossfade") {
        const progress = clamp01(elapsed / TRANSITION_DURATION_MS);
        if (progress >= 1) {
          completeTransition(now);
        } else {
          drawSolidBlack();
          const eased = smoothstep(0, 1, progress);
          drawContained(loadedImgs[currentIdx], 1 - eased);
          drawContained(loadedImgs[nextIdx], eased);
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibilityChange = () => {
      if (destroyed) return;
      if (document.hidden) {
        pausedAtElapsed = performance.now() - phaseStartTs;
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        if (pausedAtElapsed !== null) {
          if (phase !== "display") {
            completeTransition(performance.now());
          } else {
            phaseStartTs =
              performance.now() - Math.min(pausedAtElapsed, DISPLAY_DURATION_MS - 100);
          }
          pausedAtElapsed = null;
        }
        if (!rafId) {
          rafId = window.requestAnimationFrame(tick);
        }
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    rafId = window.requestAnimationFrame(tick);

    return () => {
      destroyed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      motionMq.removeEventListener("change", onMotionChange);
      ro.disconnect();
      if (activeTransition) {
        activeTransition.dispose();
        activeTransition = null;
      }
      if (precomputedTransition) {
        precomputedTransition.dispose();
        precomputedTransition = null;
      }
    };
  }, []);

  /* Measure the displayed image's contain-rect so the CTA block and bottom
     gradient live strictly inside the picture's edges (black side wings stay
     pristine). Recomputes on image switch, navigation and window resize. */
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const frameRect = () => {
      const containerEl = containerRef.current;
      const img = imgFrontRef.current;
      if (!containerEl || !img || img.naturalWidth <= 0) return;
      const cssW = containerEl.clientWidth;
      const cssH = containerEl.clientHeight;
      const r = computeContainRect(cssW, cssH, img.naturalWidth, img.naturalHeight);
      setFrameRect({
        left: r.dx,
        width: r.dw,
        bottom: cssH - (r.dy + r.dh),
      });
    };

    frameRect();
    const ro = new window.ResizeObserver(frameRect);
    ro.observe(container);
    const img = imgFrontRef.current;
    if (img) {
      if (img.complete && img.naturalWidth > 0) frameRect();
      img.addEventListener("load", frameRect);
    }
    return () => {
      ro.disconnect();
      if (img) img.removeEventListener("load", frameRect);
    };
  }, [activeIndex, heroPhotos.length]);

  const fr = locale === "fr";
  const current = heroPhotos[activeIndex] ?? heroPhotos[0];

  return (
    <section
      aria-label={fr ? "Diaporama phare OSSZ Collections" : "OSSZ Collections Hero Slideshow"}
      aria-roledescription="carousel"
      className="relative w-full overflow-hidden bg-[#000000]"
      style={{
        backgroundColor: "#000000",
        height: "90vh",
        minHeight: "600px",
      }}
    >
      <h1 className="sr-only">OSSZ Collections</h1>

      {/* Full-hero image & multi-effect vanishing canvas stage on solid #000000 */}
      <div
        ref={containerRef}
        className="absolute inset-0 h-full w-full bg-[#000000]"
        style={{ backgroundColor: "#000000" }}
      >
        {/* Phase 1 crisp untouched original photograph (exact aspect ratio, centered on #000000) */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          ref={imgFrontRef}
          src={current.src}
          alt={fr ? current.altFr : current.alt}
          fetchPriority="high"
          decoding="async"
          draggable={false}
          className="h-full w-full select-none object-contain object-center"
          style={{ backgroundColor: "#000000" }}
        />

        {/* Phase 3 GPU-composited HTML5 Canvas vanishing engine (strictly below hero UI) */}
        <canvas
          ref={canvasRef}
          aria-hidden
          className="pointer-events-none absolute inset-0 z-10 h-full w-full"
          style={{
            backgroundColor: "#000000",
            opacity: canvasVisible ? 1 : 0,
            willChange: "contents",
          }}
        />
      </div>

      {/* Subtle bottom gradient strictly for CTA contrast — confined to the photograph's edges */}
      <div
        aria-hidden
        className="pointer-events-none absolute z-[15] h-44 bg-gradient-to-t from-black/75 via-black/25 to-transparent"
        style={{
          left: frameRect ? frameRect.left : 0,
          width: frameRect ? frameRect.width : "100%",
          bottom: frameRect ? frameRect.bottom : 0,
          opacity: frameRect ? 1 : 0,
          transition: "left 280ms ease, width 280ms ease, bottom 280ms ease, opacity 280ms ease",
        }}
      />

      {/* Preserved Hero CTA buttons & passive slide indicator (unaffected by vanishing effects) */}
      <div
        className="pointer-events-none absolute z-20 flex flex-col items-center justify-end text-center text-white"
        style={{
          left: frameRect ? frameRect.left : 0,
          width: frameRect ? frameRect.width : "100%",
          bottom: frameRect ? frameRect.bottom : 0,
          height: frameRect ? "100%" : "100vh",
          paddingBottom: "clamp(2.5rem, 6vh, 3.75rem)",
          opacity: frameRect ? 1 : 0,
          transition: "left 280ms ease, width 280ms ease, bottom 280ms ease, opacity 280ms ease, padding-bottom 280ms ease",
          top: 0,
          maxWidth: "100%",
        }}
      >
        <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-3">
          <Link
            href={ctaHref}
            className="btn btn-primary bg-white text-ink hover:bg-accent hover:text-white"
          >
            {ctaLabel}
          </Link>
          <Link
            href="/appointments"
            className="btn border border-white/25 bg-ink/80 text-white backdrop-blur-xs hover:border-accent hover:bg-accent hover:text-white"
          >
            {bookLabel}
          </Link>
        </div>

        <div
          className="mt-6 flex items-center gap-2"
          aria-label={
            fr
              ? `Image ${activeIndex + 1} sur ${heroPhotos.length}`
              : `Slide ${activeIndex + 1} of ${heroPhotos.length}`
          }
        >
          {heroPhotos.map((photo, idx) => (
            <span
              key={photo.id}
              aria-current={idx === activeIndex ? "true" : undefined}
              className={`block h-[2px] transition-all duration-300 ${
                idx === activeIndex ? "w-7 bg-white" : "w-3 bg-white/30"
              }`}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
