"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Cinematic particle-disintegration hero slideshow.
 *
 * Layout: a seamless #000000 canvas occupying the full hero area. A single
 * image is shown centered with object-fit contain — side bars remain solid
 * black, never white, never stretched.
 *
 * Timing (exact): 7.0s display per image, then a 1.5s disintegration transition
 * in which the outgoing image is sampled into particles that scatter, fade and
 * dissolve while the incoming image stays underneath. Loops forever.
 *
 * Performance: particle count scales with the hero's area / devicePixelRatio,
 * canvas uses requestAnimationFrame, and particles only render during the brief
 * 1.5s transition. reduced-motion gets a calm cross-fade instead of particles.
 */
export type ParticleSlide = {
  src: string;
  alt: string;
};

export type ParticleHeroProps = {
  slides: ParticleSlide[];
  ctaLabel?: string;
  ctaHref?: string;
  bookLabel?: string;
  bookHref?: string;
};

const DISPLAY_MS = 7000;
const TRANSITION_MS = 1500;

type Particle = {
  x: number; // canvas coords at t=0
  y: number;
  vx: number; // px/sec toward scatter
  vy: number;
  size: number; // px
  color: string;
  alpha: number;
  rotation: number;
  spin: number;
  drift: number;
};

const rand = (min: number, max: number) => min + Math.random() * (max - min);

export function ParticleSlideshow({ slides, ctaLabel, ctaHref = "/shop", bookLabel = "Book an appointment", bookHref = "/appointments" }: ParticleHeroProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgFrontRef = useRef<HTMLImageElement>(null);
  const imgBackRef = useRef<HTMLImageElement>(null);
  const offscreenImgRef = useRef<HTMLImageElement | null>(null);

  const [active, setActive] = useState(0);
  const activeRef = useRef(0);
  const [transitioning, setTransitioning] = useState(false);
  const [reduced, setReduced] = useState(false);
  const rafRef = useRef<number | null>(null);
  const particlesRef = useRef<Particle[]>([]);
  const startPhaseRef = useRef(0);
  const phaseRef = useRef<"display" | "transition">("display");
  const pausedRef = useRef(false);
  const [running, setRunning] = useState(false);

  const slidesRef = useRef(slides);
  slidesRef.current = slides;

  const pickNext = useCallback(
    (current: number) => (current + 1) % slidesRef.current.length,
    [],
  );

  /* ---------- preload every slide ---------- */
  useEffect(() => {
    slidesRef.current.forEach((s) => {
      const img = new Image();
      img.decoding = "async";
      img.src = s.src;
    });
    // keep the offscreen decode target alive
    const off = new Image();
    off.decoding = "async";
    off.src = slidesRef.current[0]?.src ?? "";
    offscreenImgRef.current = off;
  }, [slidesRef.current]);

  /* ---------- prefers-reduced-motion ---------- */
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  /* ---------- pause on visibility ---------- */
  useEffect(() => {
    const onVis = () => {
      pausedRef.current = document.hidden;
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  /* ---------- particle construction ---------- */
  const buildParticles = useCallback(
    (imageIndex: number) => {
      const stage = stageRef.current;
      const canvas = canvasRef.current;
      if (!stage || !canvas) return;
      const { width: stageW, height: stageH } = stage.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.floor(stageW * dpr);
      canvas.height = Math.floor(stageH * dpr);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const img = new Image();
      img.decoding = "async";
      img.src = slidesRef.current[imageIndex]?.src ?? "";

      const done = () => {
        const cw = canvas.width;
        const ch = canvas.height;
        const imgAspect = img.naturalWidth / img.naturalHeight;
        const stageAspect = cw / ch;
        let dispW: number, dispH: number;
        if (imgAspect > stageAspect) {
          dispW = cw;
          dispH = cw / imgAspect;
        } else {
          dispH = ch;
          dispW = ch * imgAspect;
        }
        const imgX = (cw - dispW) / 2;
        const imgY = (ch - dispH) / 2;

        // Sample the image at 1/6 resolution so particle counts stay sane.
        const offW = Math.max(24, Math.round(dispW / 7));
        const offH = Math.max(24, Math.round(dispH / 7));
        const off = document.createElement("canvas");
        off.width = offW;
        off.height = offH;
        const offCtx = off.getContext("2d", { willReadFrequently: true });
        if (!offCtx) return;
        offCtx.fillStyle = "#000";
        offCtx.fillRect(0, 0, offW, offH);
        offCtx.drawImage(img, 0, 0, offW, offH);
        const data = offCtx.getImageData(0, 0, offW, offH).data;

        // Scale density by stage area: bigger stages get more particles, capped
        // for performance.
        const area = cw * ch;
        const target =
          area > 1_100_000 ? 1400 : area > 700_000 ? 1100 : area > 400_000 ? 760 : 480;

        const step = Math.max(
          1,
          Math.ceil(Math.sqrt((offW * offH * 1.15) / target)),
        );

        const particles: Particle[] = [];
        const cx = imgX + dispW / 2;
        const cy = imgY + dispH / 2;

        for (let y = 0; y < offH; y += step) {
          for (let x = 0; x < offW; x += step) {
            const idx = (y * offW + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            // Near-background cells are black — skip to keep the effect focused.
            if (r + g + b < 30) continue;

            const px = imgX + (x / offW) * dispW;
            const py = imgY + (y / offH) * dispH;
            const cellSize = (dispW / offW) * step * 0.85;

            // Spread away from the image's vertical center-band and outward
            const dx = px - cx;
            const dy = py - cy;
            const d = Math.sqrt(dx * dx + dy * dy) || 1;

            const speed = rand(90, 220);
            const vx = (dx / d) * speed + rand(-40, 40);
            // outward biased: mostly away from center, downward gravity drift
            const vy = (dy / d) * speed * 0.55 + rand(40, 180);

            particles.push({
              x: px,
              y: py,
              vx,
              vy,
              size: Math.max(2.2, cellSize * rand(0.7, 1.15)),
              color: `rgb(${r | 0},${g | 0},${b | 0})`,
              alpha: 1,
              rotation: rand(0, Math.PI * 2),
              spin: rand(-2.6, 2.6),
              drift: rand(0.4, 1.2),
            });
          }
        }

        particlesRef.current = particles;
      };

      if (img.complete && img.naturalWidth > 0) done();
      else {
        img.onload = done;
        img.onerror = () => {
          particlesRef.current = [];
        };
      }
    },
    [],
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
        // Phase 2 → 3: build particles from the outgoing image, then start rendering
        phaseRef.current = "transition";
        startPhaseRef.current = now;
        const outgoing = activeRef.current;
        setTransitioning(true);
        if (!reduced) buildParticles(outgoing);
      }

      if (phaseRef.current === "transition") {
        if (reduced) {
          const next = pickNext(activeRef.current);
          activeRef.current = next;
          setActive(next);
          setTransitioning(false);
          phaseRef.current = "display";
          startPhaseRef.current = now;
          rafRef.current = window.requestAnimationFrame(tick);
          return;
        }
        // Ensure particles are built at the start of the transition — if the
        // image hasn't decoded yet, hold the transition until they are.
        const ready = particlesRef.current.length > 0;
        if (!ready) {
          // Wait for decode; don't count waiting time — restart the 1.5s timer
          // from the moment particles are actually ready.
          startPhaseRef.current = now;
          rafRef.current = window.requestAnimationFrame(tick);
          return;
        }

        const t = Math.min(1, elapsed / TRANSITION_MS);
        drawFrame(canvasRef.current, particlesRef.current, t, elapsed / TRANSITION_MS);

        if (elapsed >= TRANSITION_MS) {
          // Phase 4: cleanup and advance
          const next = pickNext(activeRef.current);
          activeRef.current = next;
          setActive(next);
          particlesRef.current = [];
          setTransitioning(false);
          phaseRef.current = "display";
          startPhaseRef.current = now;
          // Clear the canvas
          const ctx = canvasRef.current?.getContext("2d");
          ctx?.clearRect(0, 0, canvasRef.current?.width ?? 0, canvasRef.current?.height ?? 0);
        }
      }

      rafRef.current = window.requestAnimationFrame(tick);
    },
    [buildParticles, pickNext],
  );

  useEffect(() => {
    if (!slidesRef.current.length) return;
    startPhaseRef.current = performance.now();
    setRunning(true);
    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [tick, slidesRef.current.length]);

  /* ---------- canvas drawing ---------- */
  function drawFrame(
    canvas: HTMLCanvasElement | null,
    particles: Particle[],
    t: number,
    rawT: number,
  ) {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);

    for (const p of particles) {
      const progress = Math.min(1, rawT);
      const eased = 1 - Math.pow(1 - progress, 3); // easeOutCubic
      const px = p.x + p.vx * progress * (0.55 + p.drift);
      const py = p.y + p.vy * eased + (1 - eased) * 0; // gravity-like weighting
      const alpha = Math.max(0, 1 - progress * 1.08 - p.drift * 0.06);
      if (alpha <= 0) continue;

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(p.rotation + p.spin * progress);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      const s = p.size * (1 - progress * 0.35);
      ctx.fillRect(-s / 2, -s / 2, s, s);
      ctx.restore();
    }
  }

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
  const next = slidesList[pickNext(active)];

  return (
    <div
      ref={stageRef}
      className="relative w-full overflow-hidden"
      style={{
        backgroundColor: "#000000",
        minHeight: "min(92vh, 880px)",
        aspectRatio: "auto",
      }}
      aria-roledescription="carousel"
      aria-label="Featured looked"
      onMouseEnter={() => { pausedRef.current = true; }}
      onMouseLeave={() => { pausedRef.current = false; }}
      onFocus={() => { pausedRef.current = true; }}
      onBlur={() => { pausedRef.current = false; }}
    >
      {/* incoming image underneath */}
      {next ? (
        <div className="absolute inset-0 flex items-center justify-center" aria-hidden>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imgBackRef}
            src={next.src}
            alt=""
            loading="eager"
            className="max-h-full max-w-full object-contain"
            style={{
              transition: reduced ? "opacity 700ms ease-out" : "none",
              opacity: transitioning ? 1 : 0,
              pointerEvents: "none",
            }}
          />
        </div>
      ) : null}

      {/* active image on top */}
      {current ? (
        <div className="absolute inset-0 flex items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imgFrontRef}
            src={current.src}
            alt={current.alt}
            loading="eager"
            className="max-h-full max-w-full object-contain"
            style={{
              transition: reduced ? "opacity 600ms ease-out" : "none",
              opacity: transitioning ? 0 : 1,
              pointerEvents: "none",
            }}
          />
        </div>
      ) : null}

      {/* particle canvas on top of both */}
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
              // immediate jump (same rules as automatic transition)
              phaseRef.current = "display";
              activeRef.current = i;
              setActive(i);
              startPhaseRef.current = performance.now();
              particlesRef.current = [];
              setTransitioning(false);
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
