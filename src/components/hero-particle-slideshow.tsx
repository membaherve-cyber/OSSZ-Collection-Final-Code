"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Locale } from "@/lib/i18n";
import {
  TransitionSelector,
  computeContainRect,
  createTransitionInstance,
  type ContainRect,
  type TransitionEffectId,
  type TransitionInstance,
} from "@/lib/hero-transitions";
import {
  DEFAULT_HERO_SLIDES,
  toCanvasSafeHeroUrl,
  type HeroPhoto,
} from "@/lib/hero-slides";

/**
 * Unhurried, slow-motion luxury slideshow phase durations:
 * - Phase 1 (Image Display): 8,000 ms
 * - Phase 3 (Slow Canvas Vanishing Effect): 4,200 ms
 * Total cycle per individual image = 12,200 ms.
 */
const DISPLAY_DURATION_MS = 8000;
const TRANSITION_DURATION_MS = 4200;
/** Pre-build the next vanishing effect ahead of transition start for zero-flicker handoff. */
const PRECOMPUTE_LEAD_MS = 1500;

type EnginePhase = "display" | "transitioning" | "reduced-crossfade";

export interface HeroParticleSlideshowProps {
  locale: Locale;
  photos?: HeroPhoto[];
  ctaLabel: string;
  ctaHref: string;
  bookLabel: string;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Shared overlap of two centered contain rects so CTAs never extend past either photo during transitions. */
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
 * Multi-effect cinematic hero slideshow with 10 distinct HTML5 Canvas vanishing
 * transitions selected randomly without consecutive repetition.
 * Preserves unmodified original photography, exact natural aspect ratios,
 * solid #000000 side backgrounds, and untouched hero UI/navigation.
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

  const [activeIndex, setActiveIndex] = useState(0);
  const [canvasVisible, setCanvasVisible] = useState(false);
  const [overlayReady, setOverlayReady] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const activeIndexRef = useRef(0);
  const canvasVisibleRef = useRef(false);
  const pendingHideSrcRef = useRef<string | null>(null);

  function syncOverlayToRect(rect: ContainRect) {
    const overlay = overlayRef.current;
    if (!overlay || rect.dw <= 0 || rect.dh <= 0) return;
    overlay.style.width = `${Math.floor(rect.dw)}px`;
    overlay.style.top = `${Math.ceil(rect.dy)}px`;
    overlay.style.height = `${Math.floor(rect.dh)}px`;
    setOverlayReady(true);
  }

  /**
   * Reveals/hides the canvas synchronously in the same frame as the
   * Frame-0 render so the handoff is atomic (no React re-render delay
   * that could reveal the canvas mid-transition and cause a pop).
   * Show is instant (Frame 0 must cover the <img> immediately);
   * hide uses a short fade so the canvas→<img> handoff blends instead
   * of popping (masks 1px / sharpness differences between the two).
   */
  function setCanvasVisibleImmediate(visible: boolean) {
    canvasVisibleRef.current = visible;
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.style.transition = "none";
      canvas.style.opacity = visible ? "1" : "0";
      canvas.style.visibility = visible ? "visible" : "hidden";
    }
    setCanvasVisible(visible);
  }

  function fadeCanvasOut() {
    if (!canvasVisibleRef.current) return;
    canvasVisibleRef.current = false;
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.style.transition = "opacity 180ms ease";
      canvas.style.opacity = "0";
      window.setTimeout(() => {
        if (!canvasVisibleRef.current) {
          canvas.style.visibility = "hidden";
          canvas.style.transition = "none";
        }
      }, 200);
    }
    setCanvasVisible(false);
  }

  /** True only when the DOM <img> actually displays the expected slide src. */
  function isDomImgShowing(expectedSrc: string | null): boolean {
    const domImg = imgRef.current;
    if (!domImg || !expectedSrc) return false;
    if (!domImg.complete || domImg.naturalWidth <= 0) return false;
    // getAttribute returns the exact src React set (relative/proxied URL).
    return domImg.getAttribute("src") === expectedSrc;
  }

  function syncOverlayFromImgElement() {
    const container = containerRef.current;
    const img = imgRef.current;
    if (!container || !img || !img.complete || img.naturalWidth <= 0) return;
    const rect = computeContainRect(
      container.clientWidth,
      container.clientHeight,
      img.naturalWidth,
      img.naturalHeight,
    );
    syncOverlayToRect(rect);
  }

  /** <img> onLoad: sync overlay + fade canvas out once the new slide is decoded. */
  function handleImgLoad() {
    syncOverlayFromImgElement();
    const expected = pendingHideSrcRef.current;
    if (expected && isDomImgShowing(expected)) {
      pendingHideSrcRef.current = null;
      fadeCanvasOut();
    }
  }

  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  useEffect(() => {
    setActiveIndex(0);
    activeIndexRef.current = 0;
    pendingHideSrcRef.current = null;
  }, [slidesKey]);

  useEffect(() => {
    const slideSrcs = slidesKey.split("|").filter(Boolean);
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const applyBoundsForImg = (img: HTMLImageElement | null | undefined, other?: HTMLImageElement | null) => {
      if (!img || !img.complete || img.naturalWidth <= 0) return;
      const boxW = Math.max(1, container.clientWidth);
      const boxH = Math.max(1, container.clientHeight);
      const r1 = computeContainRect(boxW, boxH, img.naturalWidth, img.naturalHeight);
      if (other && other.complete && other.naturalWidth > 0) {
        const r2 = computeContainRect(boxW, boxH, other.naturalWidth, other.naturalHeight);
        syncOverlayToRect(intersectContainRects(r1, r2));
      } else {
        syncOverlayToRect(r1);
      }
    };

    // Single-slide mode: still keep CTA overlay tightly confined to the image on load & resize
    if (slideSrcs.length < 2) {
      applyBoundsForImg(imgRef.current);
      const singleRo = new ResizeObserver(() => applyBoundsForImg(imgRef.current));
      singleRo.observe(container);
      return () => singleRo.disconnect();
    }

    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    // Ensure a clean start when slides change (hide any stale canvas frame).
    setCanvasVisibleImmediate(false);

    const selector = new TransitionSelector();

    let cssW = container.clientWidth || 1200;
    let cssH = container.clientHeight || 700;
    let dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    let phase: EnginePhase = "display";
    let currentIdx = 0;
    let nextIdx = 1;
    let cycleCount = 0;
    let phaseStartTs = performance.now();
    let pausedAtElapsed: number | null = null;
    let pendingEffect: TransitionEffectId | null = null;
    let activeTransition: TransitionInstance | null = null;
    let precomputedTransition: TransitionInstance | null = null;
    let pendingHideForIndex: number | null = null;
    let pendingHideDeadline = 0;
    let rafId = 0;
    let destroyed = false;

    const loadedImgs: HTMLImageElement[] = slideSrcs.map((src, idx) => {
      const img = new window.Image();
      img.decoding = "async";
      img.onload = () => {
        if (!destroyed && idx === currentIdx && phase === "display") {
          applyBoundsForImg(img);
        }
      };
      img.src = toCanvasSafeHeroUrl(src);
      return img;
    });

    const motionMq = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reducedMotion = motionMq.matches;
    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
    };
    motionMq.addEventListener("change", onMotionChange);

    const resizeCanvas = () => {
      const nextW = Math.max(1, Math.round(container.clientWidth));
      const nextH = Math.max(1, Math.round(container.clientHeight));
      const sizeChanged = Math.abs(nextW - cssW) > 4 || Math.abs(nextH - cssH) > 4;
      cssW = nextW;
      cssH = nextH;
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);

      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      if (sizeChanged && precomputedTransition) {
        precomputedTransition.dispose();
        precomputedTransition = null;
      }
      applyBoundsForImg(loadedImgs[currentIdx] ?? imgRef.current);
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
      applyBoundsForImg(loadedImgs[currentIdx]);
      activeIndexRef.current = currentIdx;
      setActiveIndex(currentIdx);
      // Hold canvas until the DOM <img> actually displays the new slide src
      // (prevents flash of the old photo / black gap when decode is slow).
      pendingHideForIndex = currentIdx;
      pendingHideSrcRef.current = toCanvasSafeHeroUrl(slideSrcs[currentIdx]);
      pendingHideDeadline = now + 1200;
    };

    const startTransition = (now: number): boolean => {
      const fromImg = loadedImgs[currentIdx];
      const toIdx = (currentIdx + 1) % slideSrcs.length;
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
      pendingHideForIndex = null;
      pendingHideSrcRef.current = null;

      // Keep CTAs strictly within the shared confines of outgoing & incoming pictures
      applyBoundsForImg(fromImg, toImg);

      if (reducedMotion) {
        if (precomputedTransition) {
          precomputedTransition.dispose();
          precomputedTransition = null;
        }
        pendingEffect = null;
        phase = "reduced-crossfade";
        drawSolidBlack();
        drawContained(fromImg, 1);
        setCanvasVisibleImmediate(true);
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
        setCanvasVisibleImmediate(true);
        return true;
      }

      phase = "transitioning";
      // Render exact Frame 0 (outgoing intact over #000000) before revealing canvas
      activeTransition.render(ctx, toImg, 0);
      setCanvasVisibleImmediate(true);
      return true;
    };

    const ro = new ResizeObserver(() => {
      if (destroyed) return;
      const prevW = cssW;
      const prevH = cssH;
      resizeCanvas();
      if (
        phase === "transitioning" &&
        (Math.abs(cssW - prevW) > 4 || Math.abs(cssH - prevH) > 4)
      ) {
        // Recreate the in-flight effect at the new size, preserving progress,
        // instead of hard-cutting to the final frame (avoids resize jump).
        const now = performance.now();
        const progress = clamp01((now - phaseStartTs) / TRANSITION_DURATION_MS);
        const effect = activeTransition?.effect;
        const fromIdx = activeTransition?.fromIndex ?? currentIdx;
        if (activeTransition) {
          activeTransition.dispose();
          activeTransition = null;
        }
        let recreated: TransitionInstance | null = null;
        if (effect) {
          recreated = createTransitionInstance(
            effect,
            loadedImgs[fromIdx],
            fromIdx,
            cssW,
            cssH,
            dpr,
            cycleCount,
          );
        }
        if (recreated) {
          activeTransition = recreated;
          phaseStartTs = now - progress * TRANSITION_DURATION_MS;
          recreated.render(ctx, loadedImgs[nextIdx], progress);
        } else {
          completeTransition(now);
        }
      }
    });
    ro.observe(container);

    const tick = (now: number) => {
      if (destroyed) return;

      if (pendingHideForIndex !== null && phase === "display" && canvasVisibleRef.current) {
        // Only fade out once the DOM <img> truly shows the new slide.
        // (Checking activeIndexRef alone flashes the old photo because the
        // ref updates before React re-renders the <img> src.)
        const imgReady = isDomImgShowing(pendingHideSrcRef.current);
        if (imgReady || now >= pendingHideDeadline) {
          pendingHideForIndex = null;
          pendingHideSrcRef.current = null;
          fadeCanvasOut();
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

        // Trigger Phase 3 at exactly DISPLAY_DURATION_MS
        if (elapsed >= DISPLAY_DURATION_MS) {
          const started = startTransition(now);
          if (!started && elapsed >= DISPLAY_DURATION_MS + 2000) {
            // Images still not ready — force-advance so slideshow never freezes.
            nextIdx = (currentIdx + 1) % slideSrcs.length;
            completeTransition(now);
          }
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
  }, [slidesKey]);

  const fr = locale === "fr";
  const safeIndex = activeIndex < slideList.length ? activeIndex : 0;
  const current = slideList[safeIndex];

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
          ref={imgRef}
          src={toCanvasSafeHeroUrl(current.src)}
          alt={fr ? current.altFr : current.alt}
          fetchPriority="high"
          decoding="async"
          draggable={false}
          onLoad={handleImgLoad}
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
            visibility: canvasVisible ? "visible" : "hidden",
            willChange: "opacity",
          }}
        />
      </div>

      {/* Image-confined overlay: locks gradient, CTA buttons, and slide indicator strictly inside the displayed picture edges */}
      <div
        ref={overlayRef}
        className={`pointer-events-none absolute z-20 flex flex-col items-center justify-end overflow-hidden text-center text-white transition-opacity duration-300 ${overlayReady ? "opacity-100" : "opacity-0"}`}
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

          {slideList.length > 1 ? (
            <div
              className="mt-5 flex items-center gap-2"
              aria-label={
                fr
                  ? `Image ${safeIndex + 1} sur ${slideList.length}`
                  : `Slide ${safeIndex + 1} of ${slideList.length}`
              }
            >
              {slideList.map((photo, idx) => (
                <span
                  key={photo.id}
                  aria-current={idx === safeIndex ? "true" : undefined}
                  className={`block h-[2px] transition-all duration-300 ${
                    idx === safeIndex ? "w-7 bg-white" : "w-3 bg-white/30"
                  }`}
                />
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
