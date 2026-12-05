"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Locale } from "@/lib/i18n";

/**
 * Slow, unhurried 360-degree revolution: 27 seconds per full circle (~9s per
 * featured model) for a composed luxury menswear atelier cadence.
 */
const FULL_REVOLUTION_SECONDS = 27;
const TWO_PI = Math.PI * 2;
const STEP_RAD = TWO_PI / 3;

/**
 * Spacious, deep 3D circular formation in an aspect-locked 960x840 pure-white
 * (#FFFFFF) studio space — zero physical stage, zero platform, zero walls.
 *
 * Orbit coordinates (% of 960x840 stage box):
 *   - Active Foreground (0 deg):    x =  0.0%, feet = 92.2% from top, scale = 1.06 (zoomed in)
 *   - Rear Right       (+120 deg):  x = +35.5%, feet = 75.5% from top, scale = 0.59 (wide & deep)
 *   - Rear Left        (-120 deg):  x = -35.5%, feet = 75.5% from top, scale = 0.59 (wide & deep)
 *   - Far Back         (180 deg):   x =  0.0%, feet = 70.0% from top, scale = 0.50 (receded behind)
 *
 * All heads, shoulders, and shoes remain completely uncropped at every angle.
 */
const ORBIT_RX_PCT = 41.0;
const ORBIT_RY_PCT = 11.5;

type HeroModel = {
  id: string;
  src: string;
  alt: string;
  altFr: string;
  lookNumber: string;
  title: string;
  titleFr: string;
  caption: string;
  captionFr: string;
  href: string;
};

/**
 * Exact unaltered WebP model cutouts (sky-blue suit, slate double-breasted suit,
 * deep burgundy architectural tunic set) preserving exact facial likeness, hair,
 * beard, body proportions, and garment details.
 */
const HERO_MODELS: readonly HeroModel[] = [
  {
    id: "model-1",
    src: "/hero/model-1.webp",
    alt: "OSSZ Collections sky-blue single-breasted tailored suit",
    altFr: "Costume droit bleu ciel sur-mesure OSSZ Collections",
    lookNumber: "01",
    title: "Sky-Blue Tailored Suit",
    titleFr: "Costume Bleu Ciel Sur-Mesure",
    caption: "Single-breasted precision tailoring in breathable sky-blue wool.",
    captionFr: "Coupe droite de précision en laine légère bleu ciel.",
    href: "/shop",
  },
  {
    id: "model-2",
    src: "/hero/model-2.webp",
    alt: "OSSZ Collections slate-grey double-breasted suit with gold buttons",
    altFr: "Costume croisé gris ardoise à boutons dorés OSSZ Collections",
    lookNumber: "02",
    title: "Slate Double-Breasted Suit",
    titleFr: "Costume Croisé Ardoise",
    caption: "Peak-lapel bespoke tailoring accented with signature gold buttons.",
    captionFr: "Revers en pointe sur-mesure rehaussé de boutons dorés signature.",
    href: "/shop",
  },
  {
    id: "model-3",
    src: "/hero/model-3.webp",
    alt: "OSSZ Collections deep burgundy architectural tunic and trouser set",
    altFr: "Ensemble tunique architecturale bordeaux OSSZ Collections",
    lookNumber: "03",
    title: "Burgundy Atelier Tunic Set",
    titleFr: "Ensemble Tunique Bordeaux",
    caption: "Structured short-sleeve silhouette finished in deep wine crepe.",
    captionFr: "Silhouette structurée manches courtes en crêpe lie-de-vin.",
    href: "/shop",
  },
] as const;

export interface HeroSliderProps {
  locale: Locale;
  eyebrow?: string;
  heading: string;
  body?: string;
  ctaLabel: string;
  ctaHref: string;
  bookLabel: string;
  /** Hides eyebrow, heading, body copy and the synced per-look detail block. */
  hideCopy?: boolean;
}

type ProjectedPose = {
  xPct: number;
  yPct: number;
  scale: number;
  opacity: number;
  zIndex: number;
  frontness: number;
  spotlightFocus: number;
  brightness: number;
  contrast: number;
  saturate: number;
  blurPx: number;
  shadowScaleX: number;
  shadowScaleY: number;
  shadowOpacity: number;
  shadowBlurPx: number;
};

/**
 * Projects each model around the deep circular 3D formation with dynamic zoom
 * and dramatic spotlight exposure contrast:
 * - Active foreground (0 deg): dynamically zooms in to 1.06x right beneath the
 *   single overhead spotlight lamp — crisp 0px focus, luminous exposure (1.04),
 *   and rich textile detail.
 * - Background flanks (±120 deg): spaced wide apart on the left and right in
 *   the distance (0.59x scale), dimmed into deep shadow with lower exposure
 *   (brightness ~0.36, muted saturation, soft 1.65px depth-of-field blur) while
 *   the surrounding #FFFFFF canvas remains completely pure white.
 */
function projectOrbit(angleRad: number): ProjectedPose {
  const sinA = Math.sin(angleRad);
  const cosA = Math.cos(angleRad);
  const frontness = (cosA + 1) * 0.5; // 0 = far back, 0.25 = ±120° flanks, 1 = front-center

  // Tight focused spotlight falloff exclusively illuminating the front-center model
  const spotlightFocus = Math.pow(frontness, 2.8);
  // Deep perspective zoom curve: glides forward and zooms prominently into camera focus
  const zoomCurve = Math.pow(frontness, 1.35);

  const scale = 0.5 + 0.56 * zoomCurve; // 0.50 far back -> 0.586 at ±120° -> 1.06 front-center
  const xPct = sinA * ORBIT_RX_PCT;
  const yPct = cosA * ORBIT_RY_PCT;

  // Dramatic spotlight exposure vs. deep shadow dimming for background models
  const brightness = 0.34 + 0.7 * spotlightFocus; // ~0.36 in background -> 1.04 under spotlight
  const contrast = 1.15 - 0.11 * spotlightFocus; // keeps recessed figures sculptural in shadow
  const saturate = 0.42 + 0.64 * spotlightFocus; // muted shadow palette -> vibrant fabric in spotlight
  const blurPx = 2.4 * Math.pow(1 - frontness, 1.3); // ~1.65px soft depth blur -> 0.00px razor sharp
  const opacity = 0.64 + 0.36 * Math.pow(frontness, 0.75); // ~0.77 visible in shadow -> 1.00 front
  const zIndex = Math.round(12 + frontness * 38);

  // Soft realistic shoe contact shadow grounded directly on the pure white floor
  const shadowScaleX = scale * (1.08 - 0.1 * spotlightFocus);
  const shadowScaleY = scale * (1.06 - 0.1 * spotlightFocus);
  const shadowOpacity = 0.28 + 0.48 * spotlightFocus;
  const shadowBlurPx = 7.0 - 4.0 * spotlightFocus; // crisp under spotlight, softer in distance

  return {
    xPct,
    yPct,
    scale,
    opacity,
    zIndex,
    frontness,
    spotlightFocus,
    brightness,
    contrast,
    saturate,
    blurPx,
    shadowScaleX,
    shadowScaleY,
    shadowOpacity,
    shadowBlurPx,
  };
}

/**
 * Smooth C-infinity monotonic spin curve: continuously turns 360 degrees with
 * zero stops or abrupt jumps while giving each model an unhurried hero poise
 * as he zooms forward under the single overhead spotlight.
 */
function smoothVisualPhase(rawPhase: number): number {
  return rawPhase - 0.14 * Math.sin(3 * rawPhase);
}

function normalizePhase(rad: number): number {
  return ((rad % TWO_PI) + TWO_PI) % TWO_PI;
}

/**
 * High-end luxury menswear hero section on a seamless pure white (#FFFFFF)
 * background with zero stage/platform, deep wide-spaced 3D circular formation,
 * a single overhead studio spotlight lamp illuminating exclusively the zoomed-in
 * foreground model, dimmed deep-shadow background models, and 60 FPS continuous
 * slow 360-degree rotation with dynamic zoom transitions.
 */
export function HeroSlider({
  locale,
  eyebrow,
  heading,
  body,
  ctaLabel,
  ctaHref,
  bookLabel,
  hideCopy = false,
}: HeroSliderProps) {
  const [active, setActive] = useState(0);
  const [isPaused, setIsPaused] = useState(false);

  const modelTrackRefs = useRef<Array<HTMLDivElement | null>>([null, null, null]);
  const modelButtonRefs = useRef<Array<HTMLButtonElement | null>>([null, null, null]);
  const shadowTrackRefs = useRef<Array<HTMLDivElement | null>>([null, null, null]);
  const shadowDiscRefs = useRef<Array<HTMLDivElement | null>>([null, null, null]);
  const spotlightBeamRef = useRef<SVGGElement | null>(null);
  const spotlightLensRef = useRef<SVGEllipseElement | null>(null);
  const foregroundCastShadowRef = useRef<HTMLDivElement | null>(null);

  const rawPhaseRef = useRef(0);
  const pausedRef = useRef(false);
  const activeRef = useRef(0);
  const transitionRef = useRef<{
    startTime: number;
    durationMs: number;
    fromPhase: number;
    toPhase: number;
  } | null>(null);

  const applyFrame = useCallback((visualPhase: number) => {
    let bestIndex = 0;
    let bestFrontness = -1;

    for (let i = 0; i < HERO_MODELS.length; i++) {
      const modelAngle = i * STEP_RAD - visualPhase;
      const pose = projectOrbit(modelAngle);

      if (pose.frontness > bestFrontness) {
        bestFrontness = pose.frontness;
        bestIndex = i;
      }

      const trackEl = modelTrackRefs.current[i];
      if (trackEl) {
        trackEl.style.transform = `translate3d(${pose.xPct.toFixed(3)}%, ${pose.yPct.toFixed(3)}%, 0)`;
        trackEl.style.zIndex = String(pose.zIndex);
      }

      const btnEl = modelButtonRefs.current[i];
      if (btnEl) {
        btnEl.style.transform = `translate3d(-50%, 0, 0) scale(${pose.scale.toFixed(4)})`;
        btnEl.style.opacity = pose.opacity.toFixed(3);
        const blurPart = pose.blurPx > 0.05 ? ` blur(${pose.blurPx.toFixed(2)}px)` : "";
        btnEl.style.filter = `brightness(${pose.brightness.toFixed(3)}) contrast(${pose.contrast.toFixed(3)}) saturate(${pose.saturate.toFixed(3)})${blurPart}`;
      }

      const shTrack = shadowTrackRefs.current[i];
      if (shTrack) {
        shTrack.style.transform = `translate3d(${pose.xPct.toFixed(3)}%, ${pose.yPct.toFixed(3)}%, 0)`;
      }

      const shDisc = shadowDiscRefs.current[i];
      if (shDisc) {
        shDisc.style.transform = `translate3d(-50%, -50%, 0) scale(${pose.shadowScaleX.toFixed(4)}, ${pose.shadowScaleY.toFixed(4)})`;
        shDisc.style.opacity = pose.shadowOpacity.toFixed(3);
        shDisc.style.filter = `blur(${pose.shadowBlurPx.toFixed(2)}px)`;
      }
    }

    // Single overhead spotlight intensifies smoothly as the incoming model zooms into 0 deg
    const focusLock = Math.pow(Math.max(0, bestFrontness), 4);
    if (spotlightBeamRef.current) {
      spotlightBeamRef.current.style.opacity = (0.64 + 0.36 * focusLock).toFixed(3);
    }
    if (spotlightLensRef.current) {
      spotlightLensRef.current.style.opacity = (0.82 + 0.18 * focusLock).toFixed(3);
    }
    if (foregroundCastShadowRef.current) {
      foregroundCastShadowRef.current.style.opacity = (0.28 + 0.54 * focusLock).toFixed(3);
    }

    if (bestIndex !== activeRef.current) {
      activeRef.current = bestIndex;
      setActive(bestIndex);
    }
  }, []);

  const glideToIndex = useCallback((targetIndex: number) => {
    const normalizedIdx =
      ((targetIndex % HERO_MODELS.length) + HERO_MODELS.length) % HERO_MODELS.length;
    const current = rawPhaseRef.current;
    const currentMod = normalizePhase(current);
    const desiredMod = normalizedIdx * STEP_RAD;

    let delta = desiredMod - currentMod;
    if (delta > Math.PI) delta -= TWO_PI;
    if (delta < -Math.PI) delta += TWO_PI;

    transitionRef.current = {
      startTime: performance.now(),
      durationMs: 1150,
      fromPhase: current,
      toPhase: current + delta,
    };
  }, []);

  const nextLook = useCallback(() => {
    glideToIndex(activeRef.current + 1);
  }, [glideToIndex]);

  const prevLook = useCallback(() => {
    glideToIndex(activeRef.current - 1);
  }, [glideToIndex]);

  const togglePause = useCallback(() => {
    setIsPaused((prev) => {
      const next = !prev;
      pausedRef.current = next;
      return next;
    });
  }, []);

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let rafId = 0;
    let lastTs = performance.now();
    const angularSpeed = TWO_PI / FULL_REVOLUTION_SECONDS;

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      const tr = transitionRef.current;
      if (tr) {
        const progress = Math.min(1, (now - tr.startTime) / tr.durationMs);
        const eased =
          progress < 0.5
            ? 4 * progress * progress * progress
            : 1 - Math.pow(-2 * progress + 2, 3) / 2;
        rawPhaseRef.current = tr.fromPhase + (tr.toPhase - tr.fromPhase) * eased;
        if (progress >= 1) {
          rawPhaseRef.current = normalizePhase(tr.toPhase);
          transitionRef.current = null;
        }
        applyFrame(smoothVisualPhase(rawPhaseRef.current));
      } else if (!pausedRef.current && !prefersReduced) {
        rawPhaseRef.current = normalizePhase(rawPhaseRef.current + angularSpeed * dt);
        applyFrame(smoothVisualPhase(rawPhaseRef.current));
      }

      rafId = window.requestAnimationFrame(tick);
    };

    applyFrame(smoothVisualPhase(rawPhaseRef.current));
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [applyFrame]);

  const fr = locale === "fr";
  const current = HERO_MODELS[active];
  const resolvedEyebrow =
    eyebrow?.trim() ||
    (fr ? "Atelier de Douala · Collection Signature" : "Douala Atelier · Signature Edit");

  return (
    <section
      aria-label={fr ? "Collection phare OSSZ" : "OSSZ Signature Menswear Showcase"}
      aria-roledescription="carousel"
      className="relative w-full overflow-hidden border-b border-line bg-[#FFFFFF] text-ink"
      style={{ backgroundColor: "#FFFFFF" }}
    >
      <div className="mx-auto grid min-h-[calc(100svh-112px)] w-full max-w-[1360px] items-center gap-6 px-5 py-6 sm:py-8 md:px-10 lg:min-h-[680px] lg:max-h-[860px] lg:grid-cols-12 lg:gap-6 lg:py-0">
        {/* Left minimal luxury editorial typography & primary CTA */}
        <div className="order-2 flex flex-col items-center text-center lg:order-1 lg:col-span-5 lg:items-start lg:py-14 lg:text-left">
          {hideCopy ? null : (
            <>
              <div className="rise flex items-center gap-3">
                <span className="hidden h-px w-8 bg-accent/70 lg:inline-block" aria-hidden />
                <p className="eyebrow text-accent">{resolvedEyebrow}</p>
              </div>

              <h1 className="display rise delay-1 mt-4 max-w-xl text-3xl leading-[1.08] tracking-[-0.025em] text-ink sm:text-4xl lg:text-[3.35rem]">
                {heading}
              </h1>

              {body ? (
                <p className="rise delay-2 mt-5 max-w-md text-sm leading-relaxed text-ink-soft sm:text-[0.95rem]">
                  {body}
                </p>
              ) : null}

              {/* Synchronized active foreground model details */}
              <div
                className="rise delay-2 mt-7 w-full max-w-md border-t border-line/80 pt-5"
                aria-live="polite"
              >
                <div className="relative min-h-[3.5rem]">
                  {HERO_MODELS.map((model, index) => {
                    const isCurrent = index === active;
                    return (
                      <div
                        key={model.id}
                        aria-hidden={!isCurrent}
                        className={`transition-opacity duration-500 ease-out ${
                          isCurrent
                            ? "relative opacity-100"
                            : "pointer-events-none absolute inset-0 opacity-0"
                        }`}
                      >
                        <p className="text-[0.68rem] font-medium tracking-[0.22em] uppercase text-muted">
                          {fr ? `Silhouette ${model.lookNumber}` : `Look ${model.lookNumber}`}
                          <span className="mx-2 text-line">·</span>
                          <span className="text-ink">{fr ? model.titleFr : model.title}</span>
                        </p>
                        <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                          {fr ? model.captionFr : model.caption}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* Primary & secondary CTAs */}
          <div className="rise delay-3 mt-7 flex flex-wrap items-center justify-center gap-3 lg:justify-start">
            <Link href={ctaHref} className="btn btn-primary">
              {ctaLabel}
            </Link>
            <Link href="/appointments" className="btn btn-secondary">
              {bookLabel}
            </Link>
          </div>

          {/* Minimal unhurried rotation controls */}
          <div className="rise delay-4 mt-9 flex w-full max-w-md items-center gap-3">
            <span className="shrink-0 font-mono text-[0.7rem] tracking-[0.18em] text-ink-soft">
              {current.lookNumber}
              <span className="mx-1 text-muted/60">/</span>
              0{HERO_MODELS.length}
            </span>

            <div
              className="flex flex-1 items-center gap-2"
              role="tablist"
              aria-label={fr ? "Choisir une silhouette" : "Select look"}
            >
              {HERO_MODELS.map((model, index) => {
                const isCurrent = index === active;
                return (
                  <button
                    key={model.id}
                    type="button"
                    role="tab"
                    aria-selected={isCurrent}
                    aria-label={`${fr ? "Mettre en avant" : "Spotlight"} ${fr ? model.titleFr : model.title}`}
                    onClick={() => glideToIndex(index)}
                    className="group relative flex-1 py-3 cursor-pointer"
                  >
                    <span
                      className={`block h-[2px] w-full transition-colors duration-300 ${
                        isCurrent ? "bg-ink" : "bg-line group-hover:bg-muted/60"
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={prevLook}
                aria-label={fr ? "Silhouette précédente" : "Previous look"}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-line text-ink-soft transition-colors hover:border-ink hover:text-ink cursor-pointer"
              >
                <span aria-hidden className="text-xs leading-none">←</span>
              </button>
              <button
                type="button"
                onClick={togglePause}
                aria-label={
                  isPaused
                    ? fr
                      ? "Reprendre la rotation"
                      : "Resume rotation"
                    : fr
                      ? "Mettre en pause la rotation"
                      : "Pause rotation"
                }
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-line text-ink-soft transition-colors hover:border-ink hover:text-ink cursor-pointer"
              >
                {isPaused ? (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden>
                    <path d="M2 1.2L8.8 5 2 8.8V1.2z" />
                  </svg>
                ) : (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden>
                    <rect x="1.8" y="1.4" width="2.2" height="7.2" rx="0.4" />
                    <rect x="6" y="1.4" width="2.2" height="7.2" rx="0.4" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                onClick={nextLook}
                aria-label={fr ? "Silhouette suivante" : "Next look"}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-line text-ink-soft transition-colors hover:border-ink hover:text-ink cursor-pointer"
              >
                <span aria-hidden className="text-xs leading-none">→</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right Spacious Deep-Space 3D Formation on Pure Seamless #FFFFFF — Zero Stage, Zero Walls */}
        <div
          className="order-1 flex w-full items-center justify-center lg:order-2 lg:col-span-7 bg-[#FFFFFF] mix-blend-multiply border-0 shadow-none"
          style={{
            backgroundColor: "#FFFFFF",
            mixBlendMode: "multiply",
            isolation: "isolate",
          }}
        >
          {/* Wide aspect-locked 960x840 frame gives expansive left/right separation and steady eye-level camera framing with zero head or shoe cropping */}
          <div
            className="relative mx-auto w-full aspect-[960/840] max-w-[520px] sm:max-w-[640px] lg:max-w-[min(100%,780px,calc((100svh-112px)*960/840))] select-none bg-[#FFFFFF]"
            style={{ backgroundColor: "#FFFFFF" }}
          >
            {/* 1. Single Overhead Studio Spotlight Lamp & Narrow Focused Beam Exclusively on the Front-Center Model */}
            <svg
              aria-hidden
              viewBox="0 0 960 840"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              <defs>
                {/* Narrow focused spotlight cone directed exclusively at the front-center foreground model */}
                <linearGradient id="solo-spot-outer" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#d2c0a8" stopOpacity="0.32" />
                  <stop offset="22%" stopColor="#e3d7c6" stopOpacity="0.16" />
                  <stop offset="62%" stopColor="#f1ece3" stopOpacity="0.05" />
                  <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="solo-spot-core" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#c7b092" stopOpacity="0.28" />
                  <stop offset="28%" stopColor="#e5dacb" stopOpacity="0.11" />
                  <stop offset="72%" stopColor="#ffffff" stopOpacity="0" />
                </linearGradient>

                {/* Single overhead spotlight lamp housing gradients */}
                <linearGradient id="solo-lamp-body" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#161514" />
                  <stop offset="38%" stopColor="#3c3935" />
                  <stop offset="68%" stopColor="#232120" />
                  <stop offset="100%" stopColor="#121110" />
                </linearGradient>
                <linearGradient id="solo-brass-collar" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#8b663d" />
                  <stop offset="46%" stopColor="#e8d3ad" />
                  <stop offset="100%" stopColor="#77542f" />
                </linearGradient>
                <radialGradient id="solo-lens-glow" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
                  <stop offset="65%" stopColor="#fff7e6" stopOpacity="0.95" />
                  <stop offset="100%" stopColor="#d7c29e" stopOpacity="0.72" />
                </radialGradient>

                <filter id="solo-beam-blur" x="-30%" y="-10%" width="160%" height="130%">
                  <feGaussianBlur stdDeviation="14" />
                </filter>
              </defs>

              {/* Focused downward light cone — strictly centered on x=480, clear of the wide-spaced rear models */}
              <g ref={spotlightBeamRef} filter="url(#solo-beam-blur)" style={{ opacity: 1 }}>
                <polygon points="463,46 497,46 648,792 312,792" fill="url(#solo-spot-outer)" />
                <polygon points="471,46 489,46 576,784 384,784" fill="url(#solo-spot-core)" />
              </g>

              {/* Single sleek overhead studio spotlight lamp centered above the active foreground model */}
              <g transform="translate(480, 0)">
                <rect x="-2.5" y="0" width="5" height="18" fill="#4f4b46" />
                <rect x="-17" y="16" width="34" height="25" rx="4.5" fill="url(#solo-lamp-body)" />
                <rect x="-17.5" y="36" width="35" height="3.6" rx="1.2" fill="url(#solo-brass-collar)" />
                <ellipse cx="0" cy="41.5" rx="15" ry="4.5" fill="#181716" />
                <ellipse
                  ref={spotlightLensRef}
                  cx="0"
                  cy="42"
                  rx="11.5"
                  ry="3.1"
                  fill="url(#solo-lens-glow)"
                  style={{ opacity: 1 }}
                />
              </g>
            </svg>

            {/* 2. Subtle Directional Floor Cast Shadow Directly Beneath the Active Spotlighted Foreground Model */}
            <div
              ref={foregroundCastShadowRef}
              aria-hidden
              className="pointer-events-none absolute left-1/2 top-[93.4%] z-[9] h-[5.2%] w-[28%]"
              style={{
                transform: "translate3d(-50%, -50%, 0)",
                opacity: 0.82,
                willChange: "opacity",
                background:
                  "radial-gradient(ellipse at 50% 58%, rgba(20, 18, 16, 0.24) 0%, rgba(20, 18, 16, 0.09) 46%, rgba(20, 18, 16, 0) 100%)",
                filter: "blur(9px)",
              }}
            />

            {/* 3. Grounded Per-Model Shoe Contact Shadows Directly on the Seamless #FFFFFF Floor */}
            <div aria-hidden className="pointer-events-none absolute inset-0 z-[10]">
              {HERO_MODELS.map((model, index) => {
                const initPose = projectOrbit(index * STEP_RAD);
                return (
                  <div
                    key={`shadow-${model.id}`}
                    ref={(el) => {
                      shadowTrackRefs.current[index] = el;
                    }}
                    className="pointer-events-none absolute inset-0"
                    style={{
                      transform: `translate3d(${initPose.xPct.toFixed(3)}%, ${initPose.yPct.toFixed(3)}%, 0)`,
                      willChange: "transform",
                    }}
                  >
                    <div
                      ref={(el) => {
                        shadowDiscRefs.current[index] = el;
                      }}
                      className="absolute left-1/2 top-[81.5%] h-[2.8%] w-[20%]"
                      style={{
                        transform: `translate3d(-50%, -50%, 0) scale(${initPose.shadowScaleX.toFixed(4)}, ${initPose.shadowScaleY.toFixed(4)})`,
                        opacity: initPose.shadowOpacity,
                        filter: `blur(${initPose.shadowBlurPx.toFixed(2)}px)`,
                        willChange: "transform, opacity, filter",
                        background:
                          "radial-gradient(ellipse at center, rgba(16, 14, 12, 0.54) 0%, rgba(16, 14, 12, 0.24) 38%, rgba(16, 14, 12, 0.06) 68%, rgba(16, 14, 12, 0) 100%)",
                      }}
                    />
                  </div>
                );
              })}
            </div>

            {/* 4. Deep Wide-Spaced 3D Circular Formation with Dynamic Zoom & Spotlight Focus (60 FPS) */}
            <div className="pointer-events-none absolute inset-0">
              {HERO_MODELS.map((model, index) => {
                const initPose = projectOrbit(index * STEP_RAD);
                const isCurrent = index === active;
                const initBlur = initPose.blurPx > 0.05 ? ` blur(${initPose.blurPx.toFixed(2)}px)` : "";
                return (
                  <div
                    key={model.id}
                    ref={(el) => {
                      modelTrackRefs.current[index] = el;
                    }}
                    className="pointer-events-none absolute inset-0"
                    style={{
                      transform: `translate3d(${initPose.xPct.toFixed(3)}%, ${initPose.yPct.toFixed(3)}%, 0)`,
                      zIndex: initPose.zIndex,
                      willChange: "transform",
                    }}
                  >
                    <button
                      ref={(el) => {
                        modelButtonRefs.current[index] = el;
                      }}
                      type="button"
                      onClick={() => glideToIndex(index)}
                      aria-label={`${fr ? "Mettre en avant" : "Spotlight"} ${fr ? model.titleFr : model.title}`}
                      aria-pressed={isCurrent}
                      className="pointer-events-auto absolute bottom-[18.0%] left-1/2 aspect-[3/5] h-[76%] cursor-pointer border-0 bg-transparent p-0 outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      style={{
                        transformOrigin: "center bottom",
                        transform: `translate3d(-50%, 0, 0) scale(${initPose.scale.toFixed(4)})`,
                        opacity: initPose.opacity,
                        filter: `brightness(${initPose.brightness.toFixed(3)}) contrast(${initPose.contrast.toFixed(3)}) saturate(${initPose.saturate.toFixed(3)})${initBlur}`,
                        willChange: "transform, opacity, filter",
                      }}
                    >
                      <Image
                        src={model.src}
                        alt={fr ? model.altFr : model.alt}
                        fill
                        unoptimized
                        priority
                        loading="eager"
                        sizes="(max-width: 640px) 58vw, (max-width: 1024px) 44vw, 34vw"
                        className="pointer-events-none select-none object-contain object-bottom"
                        draggable={false}
                      />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
