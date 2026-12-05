"use client";

import Link from "next/link";
import NextImage from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  EFFECTS,
  DISPLAY_MS,
  TRANSITION_MS,
  prepareOffscreen,
  type Fragment,
  type EngineStage,
} from "./slideshow-engine";

/**
 * Cinematic slideshow engine.
 *
 * - One image visible at a time, fully contained in the black hero — no
 *   stretch, no cropping, side bars always black #000000.
 * - 7.0s display then 1.5s transition. Every transition chooses a different
 *   effect from the library (never the same one twice consecutively).
 * - Canvas rendering, per-frame rAF, no DOM rebuild per frame.
 * - Reduced motion: calm cross-fade, same 7s/1.5s rhythm, no particles.
 */
export type ParticleSlide = { src: string; alt: string };
export type ParticleHeroProps = {
  slides: ParticleSlide[];
  ctaLabel?: string;
  ctaHref?: string;
  bookLabel?: string;
  bookHref?: string;
};

function pickEffect(): number {
  return Math.floor(Math.random() * EFFECTS.length);
}

export function ParticleSlideshow({
  slides,
  ctaLabel,
  ctaHref = "/shop",
  bookLabel = "Book an appointment",
  bookHref = "/appointments",
}: ParticleHeroProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgFrontRef = useRef<HTMLImageElement>(null);
  const imgBackRef = useRef<HTMLImageElement>(null);

  const [active, setActive] = useState(0);
  const [transitioning, setTransitioning] = useState(false);
  const [reduced, setReduced] = useState(false);

  const activeRef = useRef(0);
  const phaseRef = useRef<"display" | "transition">("display");
  const startPhaseRef = useRef(0);
  const pausedRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const lastEffectRef = useRef<string | null>(null);
  const offscreenCacheRef = useRef<Map<number, { stage: EngineStage; frags: Fragment[]; effectId: string }>>(new Map());
  const currentEffectRef = useRef<string | null>(null);

  const slidesRef = useRef(slides);
  slidesRef.current = slides;

  /* ---------- preload ---------- */
  useEffect(() => {
    slidesRef.current.forEach((s) => {
      const img = new globalThis.Image();
      img.src = s.src;
      img.decoding = "async";
    });
  }, []);

  /* ---------- reduced motion ---------- */
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  /* ---------- visibility ---------- */
  useEffect(() => {
    const onVis = () => {
      pausedRef.current = document.hidden;
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  /* ---------- effect persistence: remember last two effects ---------- */
  const pickNextEffect = useCallback((): { id: string; index: number } => {
    const last = lastEffectRef.current;
    let idx = pickEffect();
    // Avoid consecutive repeats — retry up to a few times.
    let guard = 0;
    while (EFFECTS[idx].id === last && guard < 4) {
      idx = pickEffect();
      guard++;
    }
    if (EFFECTS[idx].id === last) {
      // Absolute fallback: pick a different one deterministically.
      idx = (Math.floor(Math.random() * EFFECTS.length) + 1) % EFFECTS.length;
      if (EFFECTS[idx].id === last) {
        idx = (idx + 1) % EFFECTS.length;
      }
    }
    currentEffectRef.current = EFFECTS[idx].id;
    lastEffectRef.current = EFFECTS[idx].id;
    return { id: EFFECTS[idx].id, index: idx };
  }, []);

  const buildCache = useCallback(
    (imageIndex: number) => {
      const stage = stageRef.current;
      if (!stage) return;
      const { width: stageW, height: stageH } = stage.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const canvasW = Math.floor(stageW * dpr);
      const canvasH = Math.floor(stageH * dpr);

      const img = new globalThis.Image();
      img.decoding = "async";
      img.src = slidesRef.current[imageIndex]?.src ?? "";

      const done = () => {
        const engineStage = prepareOffscreen(img, canvasW, canvasH);
        const { id } = pickNextEffect();
        const effect = EFFECTS.find((e) => e.id === id) ?? EFFECTS[0];
        const frags = effect.build(engineStage);
        offscreenCacheRef.current.set(imageIndex, { stage: engineStage, frags, effectId: id });
      };
      if (img.complete && img.naturalWidth > 0) done();
      else {
        img.onload = done;
        img.onerror = () => {
          offscreenCacheRef.current.delete(imageIndex);
        };
      }
    },
    [pickNextEffect],
  );

  /* ---------- main loop ---------- */
  const tick = useCallback(
    (now: number) => {
      if (pausedRef.current || !slidesRef.current.length) {
        rafRef.current = window.requestAnimationFrame(tick);
        return;
      }
      const elapsed = now - startPhaseRef.current;

      if (phaseRef.current === "display" && elapsed >= DISPLAY_MS) {
        // Phase 2 → 3: choose and build the effect for the OUTGOING image
        phaseRef.current = "transition";
        setTransitioning(true);
        const outgoing = activeRef.current;
        if (!reduced) buildCache(outgoing);
      }

      if (phaseRef.current === "transition") {
        if (reduced) {
          // No particle animation — the incoming image simply cross-fades
          // in via its own opacity transition.
          const next = (activeRef.current + 1) % slidesRef.current.length;
          activeRef.current = next;
          setActive(next);
          setTransitioning(false);
          phaseRef.current = "display";
          startPhaseRef.current = now;
          rafRef.current = window.requestAnimationFrame(tick);
          return;
        }

        const cache = offscreenCacheRef.current.get(activeRef.current);
        if (!cache) {
          // Wait for image load (decode) — don't count waiting time.
          startPhaseRef.current = now;
          rafRef.current = window.requestAnimationFrame(tick);
          return;
        }

        const t = Math.min(1, elapsed / TRANSITION_MS);
        const effect = EFFECTS.find((e) => e.id === cache.effectId) ?? EFFECTS[0];

        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (canvas && ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          effect.draw(ctx, cache.stage, cache.frags, t);
        }

        if (elapsed >= TRANSITION_MS) {
          // Phase 4: cleanup and advance
          const outgoing = activeRef.current;
          const next = (outgoing + 1) % slidesRef.current.length;
          activeRef.current = next;
          setActive(next);
          offscreenCacheRef.current.delete(outgoing);
          setTransitioning(false);
          phaseRef.current = "display";
          startPhaseRef.current = now;
          const canvas = canvasRef.current;
          if (canvas) {
            const ctx = canvas.getContext("2d");
            if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
          }
        }
      }

      rafRef.current = window.requestAnimationFrame(tick);
    },
    [buildCache, reduced],
  );

  useEffect(() => {
    if (!slidesRef.current.length) return;
    startPhaseRef.current = performance.now();
    phaseRef.current = "display";
    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [tick, slidesRef.current.length]);

  /* ---------- derived ---------- */
  const slidesList = slidesRef.current;

  if (!slidesList.length) {
    return (
      <div
        className="relative w-full overflow-hidden"
        style={{ backgroundColor: "#000000", minHeight: "min(80vh, 760px)" }}
      >
        <div className="flex h-full min-h-[min(80vh,760px)] flex-col items-center justify-center gap-4 px-6 text-center">
          <p className="text-sm uppercase tracking-[0.3em] text-white/50">OSSZ Collections</p>
          <p className="max-w-md text-sm leading-relaxed text-white/70">
            Hero slideshow placeholder — place the four supplied images in{" "}
            <code className="text-white">public/hero/</code> and redeploy.
          </p>
          {ctaLabel ? (
            <Link href={ctaHref} className="btn btn-primary mt-2">
              {ctaLabel}
            </Link>
          ) : null}
        </div>
      </div>
    );
  }

  const current = slidesList[active];
  const next = slidesList[(active + 1) % slidesList.length];

  return (
    <div
      ref={stageRef}
      className="relative w-full overflow-hidden"
      style={{ backgroundColor: "#000000", minHeight: "min(92vh, 880px)" }}
      aria-roledescription="carousel"
      aria-label="Featured looks"
      onMouseEnter={() => { pausedRef.current = true; }}
      onMouseLeave={() => { pausedRef.current = false; }}
      onFocus={() => { pausedRef.current = true; }}
      onBlur={() => { pausedRef.current = false; }}
    >
      {/* incoming image underneath (only shown during transition) */}
      {next ? (
        <div
          className="absolute inset-0 flex items-center justify-center"
          aria-hidden={!transitioning}
        >
          <NextImage
            src={next.src}
            alt=""
            fill
            sizes="100vw"
            className="object-contain"
            priority={false}
            style={{
              opacity: transitioning ? 1 : 0,
              transition: reduced ? "opacity 600ms ease-out" : "opacity 200ms linear",
              pointerEvents: "none",
            }}
          />
        </div>
      ) : null}

      {/* active image on top */}
      {current ? (
        <div className="absolute inset-0 flex items-center justify-center">
          <NextImage
            ref={imgFrontRef}
            src={current.src}
            alt={current.alt}
            fill
            sizes="100vw"
            className="object-contain"
            priority={active === 0}
            style={{
              opacity: transitioning ? 0 : 1,
              transition: "none",
              pointerEvents: "none",
            }}
          />
        </div>
      ) : null}

      {/* canvas on top of both */}
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 h-full w-full"
        aria-hidden
      />

      {/* dots */}
      <div className="pointer-events-none absolute top-6 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2">
        {slidesList.map((s, i) => (
          <button
            key={s.src}
            type="button"
            aria-label={`Slide ${i + 1}`}
            aria-current={i === active}
            className="pointer-events-auto h-1.5 w-10 rounded-full transition-all duration-500"
            style={{ background: i === active ? "#ffffff" : "rgba(255,255,255,0.28)" }}
            onClick={() => {
              phaseRef.current = "display";
              activeRef.current = i;
              setActive(i);
              startPhaseRef.current = performance.now();
              setTransitioning(false);
              offscreenCacheRef.current.clear();
              currentEffectRef.current = null;
              lastEffectRef.current = null;
              const canvas = canvasRef.current;
              const ctx = canvas?.getContext("2d");
              if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
            }}
          />
        ))}
      </div>

      {/* CTA block */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col items-center gap-4 px-6 pb-10">
        <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-3">
          {ctaLabel ? (
            <Link href={ctaHref} className="btn btn-primary">
              {ctaLabel}
            </Link>
          ) : null}
          {bookLabel ? (
            <Link
              href={bookHref}
              className="btn btn-ghost border border-white/25 text-white hover:bg-white hover:text-ink"
            >
              {bookLabel}
            </Link>
          ) : null}
        </div>
      </div>

      {/* hidden status for screen readers */}
      <p className="sr-only" aria-live="polite">
        Slide {active + 1} of {slidesList.length}
      </p>
    </div>
  );
}
