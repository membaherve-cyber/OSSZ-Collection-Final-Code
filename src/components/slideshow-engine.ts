/**
 * Cinematic slideshow transition engine.
 *
 * Ten effects, each with its own fragment generator and draw function:
 *   particleDisintegration, pixelDisintegration, shatterVanishing,
 *   directionalDissolution, smokeDissipation, horizontalFragmentation,
 *   verticalFragmentation, radialDisintegration, waveDissolution,
 *   mosaicDissolve
 *
 * Every effect receives the source image (unaltered) and the display rectangle
 * it was laid out to fill, and returns an array of fragments. The engine
 * applies a global progress t (0..1) over a 1.5-second window to all of them
 * with per-fragment easing, velocity, rotation and alpha. Nothing draws the
 * "display" phase — that is the DOM layer doing its normal render.
 */

export const DISPLAY_MS = 7000;
export const TRANSITION_MS = 1500;

export type ShapeKind = "rect" | "triangle" | "circle" | "stripH" | "stripV" | "waveCol" | "mosaicCell" | "pixel";

export type Fragment = {
  // source rect inside the offscreen image (in the offscreen's pixels)
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  // world placement — center (px in canvas size), size (px), velocity (px/s)
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  // visuals / lifecycle
  rotation: number;
  spin: number;
  delay: number; // 0..1 — when this fragment starts moving
  alpha: number;
  grow?: number; // smoke — size multiplier over time
  shape: ShapeKind;
  // optional wave-specific phase (for wave dissolution)
  wavePhase?: number;
};

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const hashSeed = () => Math.random();

/* ------------------------------------------------------------------ *
 * Render-utils
 * ------------------------------------------------------------------ */

export type EngineStage = {
  off: HTMLCanvasElement; // offscreen canvas with the image at display size
  dispW: number;
  dispH: number;
  imgX: number;
  imgY: number;
  cw: number;
  ch: number;
};

/** Draw the image into the offscreen canvas at final display size. */
export function prepareOffscreen(img: HTMLImageElement, stageW: number, stageH: number): EngineStage {
  const off = document.createElement("canvas");
  off.width = Math.max(1, Math.round(stageW));
  off.height = Math.max(1, Math.round(stageH));
  const offCtx = off.getContext("2d", { willReadFrequently: true });
  if (!offCtx) throw new Error("offscreen canvas unavailable");

  const imgAspect = img.naturalWidth / img.naturalHeight;
  const stageAspect = off.width / off.height;
  let dispW: number, dispH: number;
  if (imgAspect > stageAspect) {
    dispW = off.width;
    dispH = off.width / imgAspect;
  } else {
    dispH = off.height;
    dispW = off.height * imgAspect;
  }
  const imgX = (off.width - dispW) / 2;
  const imgY = (off.height - dispH) / 2;

  offCtx.clearRect(0, 0, off.width, off.height);
  offCtx.drawImage(img, imgX, imgY, dispW, dispH);

  return { off, dispW, dispH, imgX, imgY, cw: off.width, ch: off.height };
}

/* ------------------------------------------------------------------ *
 * Fragment drawing — generic. Each fragment is a drawImage of a source
 * rect, with transforms applied at per-fragment progress.
 * ------------------------------------------------------------------ */

function drawFragment(
  ctx: CanvasRenderingContext2D,
  off: HTMLCanvasElement,
  f: Fragment,
  alpha: number,
  x: number,
  y: number,
  rotation: number,
  scale: number,
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(rotation);
  if (scale !== 1) ctx.scale(scale, scale);

  switch (f.shape) {
    case "triangle":
      ctx.beginPath();
      ctx.moveTo(-f.w / 2, -f.h / 2);
      ctx.lineTo(f.w / 2, -f.h / 2);
      ctx.lineTo(0, f.h / 2);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(off, f.sx, f.sy, f.sw, f.sh, -f.w / 2, -f.h / 2, f.w, f.h);
      break;
    case "circle": {
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(f.w, f.h) / 2, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(off, f.sx, f.sy, f.sw, f.sh, -f.w / 2, -f.h / 2, f.w, f.h);
      break;
    }
    default:
      ctx.drawImage(off, f.sx, f.sy, f.sw, f.sh, -f.w / 2, -f.h / 2, f.w, f.h);
  }
  ctx.restore();
}

/* ------------------------------------------------------------------ *
 * Per-effect draw — runs inside the main rAF tick.
 * ------------------------------------------------------------------ */

type EffectDef = {
  id: string;
  label: string;
  build: (stage: EngineStage, imgDataRgba?: { data: Uint8ClampedArray; offW: number; offH: number }) => Fragment[];
  draw: (ctx: CanvasRenderingContext2D, stage: EngineStage, frags: Fragment[], t: number) => void;
};

export const EFFECTS: EffectDef[] = [
  /* ------------------------------------------------------------ NEXT ------- */
  {
    id: "particleDisintegration",
    label: "Particle Disintegration",
    build: (stage, data) => {
      const { off, dispW, dispH, imgX, imgY } = stage;
      const frags: Fragment[] = [];
      const maxCells = 1300;
      const cellW = Math.max(6, Math.round(dispW / 46));
      const cellH = Math.max(6, Math.round(dispH / 60));
      const cx = imgX + dispW / 2;
      const cy = imgY + dispH / 2;

      for (let y = 0; y < dispH; y += cellH) {
        for (let x = 0; x < dispW; x += cellW) {
          const px = imgX + x + cellW / 2;
          const py = imgY + y + cellH / 2;
          const dx = px - cx;
          const dy = py - cy;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const speed = rand(120, 260);
          frags.push({
            sx: imgX + x,
            sy: imgY + y,
            sw: cellW,
            sh: cellH,
            x: px,
            y: py,
            w: (cellW / dispW) * dispW * 0.92,
            h: (cellH / dispH) * dispH * 0.92,
            vx: (dx / d) * speed + rand(-60, 60),
            vy: (dy / d) * speed * 0.6 + rand(40, 160),
            rotation: rand(0, Math.PI * 2),
            spin: rand(-3, 3),
            delay: rand(0, 0.25),
            alpha: 1,
            shape: "rect",
            grow: 0,
          });
          if (frags.length > maxCells) return frags;
        }
      }
      // Normalize fragment size by intended scaling (keep cell size proportional)
      return frags.slice(0, 1500);
    },
    draw: (ctx, stage, frags, t) => {
      const off = stage.off;
      for (const f of frags) {
        const local = Math.min(1, Math.max(0, (t - f.delay) / Math.max(0.0001, 1 - f.delay)));
        const eased = 1 - Math.pow(1 - local, 2.4);
        const x = f.x + f.vx * eased * 0.85;
        const y = f.y + f.vy * eased + 40 * local * local;
        const alpha = Math.max(0, 1 - local * 1.12);
        drawFragment(ctx, off, f, alpha, x, y, f.rotation + f.spin * local, 1);
      }
    },
  },

  /* ---------------------------------------------------- PIXEL ------------ */
  {
    id: "pixelDisintegration",
    label: "Pixel Disintegration",
    build: (stage) => {
      const { off, dispW, dispH, imgX, imgY } = stage;
      const frags: Fragment[] = [];
      const cell = Math.max(5, Math.round(Math.min(dispW, dispH) / 110));
      const cx = imgX + dispW / 2;
      const cy = imgY + dispH / 2;
      for (let y = 0; y < dispH; y += cell) {
        for (let x = 0; x < dispW; x += cell) {
          const px = imgX + x + cell / 2;
          const py = imgY + y + cell / 2;
          const dx = px - cx;
          const dy = py - cy;
          frags.push({
            sx: imgX + x,
            sy: imgY + y,
            sw: cell,
            sh: cell,
            x: px,
            y: py,
            w: cell,
            h: cell,
            vx: (dx / (Math.abs(dx) + 1)) * rand(20, 90) + rand(-14, 14),
            vy: (dy / (Math.abs(dy) + 1)) * rand(20, 90) + rand(-14, 14),
            rotation: 0,
            spin: 0,
            delay: rand(0, 0.3),
            alpha: 1,
            shape: "pixel",
            grow: 0,
          });
        }
      }
      return frags.slice(0, 2200);
    },
    draw: (ctx, stage, frags, t) => {
      const off = stage.off;
      for (const f of frags) {
        const local = Math.min(1, Math.max(0, (t - f.delay) / Math.max(0.0001, 1 - f.delay)));
        const eased = 1 - Math.pow(1 - local, 2.0);
        const alpha = Math.max(0, 1 - local * 1.1);
        // Pixels lose their resolution mid-dissolve — scale down instead of moving
        const scale = 1 - local * 0.55;
        drawFragment(ctx, off, f, alpha, f.x + f.vx * eased * 0.45, f.y + f.vy * eased * 0.45, 0, scale);
      }
    },
  },

  /* -------------------------------------------------- SHATTER ------------ */
  {
    id: "shatterVanishing",
    label: "Shatter Vanishing",
    build: (stage) => {
      const { off, dispW, dispH, imgX, imgY } = stage;
      const frags: Fragment[] = [];
      const cx = imgX + dispW / 2;
      const cy = imgY + dispH / 2;
      const cells = 8;
      const cellW = dispW / cells;
      const cellH = dispH / cells;
      for (let j = 0; j < cells; j++) {
        for (let i = 0; i < cells; i++) {
          const x = imgX + i * cellW;
          const y = imgY + j * cellH;
          const px = x + cellW / 2;
          const py = y + cellH / 2;
          const dx = px - cx;
          const dy = py - cy;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const speed = rand(180, 380);
          frags.push({
            sx: x,
            sy: y,
            sw: cellW,
            sh: cellH,
            x: px,
            y: py,
            w: cellW * 0.96,
            h: cellH * 0.96,
            vx: (dx / d) * speed + rand(-60, 60),
            vy: (dy / d) * speed * 0.62 + rand(0, 80),
            rotation: rand(0, Math.PI * 2),
            spin: rand(-7, 7),
            delay: rand(0, 0.18),
            alpha: 1,
            shape: "triangle",
            grow: 0,
          });
        }
      }
      return frags.slice(0, 90);
    },
    draw: (ctx, stage, frags, t) => {
      const off = stage.off;
      for (const f of frags) {
        const local = Math.min(1, Math.max(0, (t - f.delay) / Math.max(0.0001, 1 - f.delay)));
        const eased = 1 - Math.pow(1 - local, 2.2);
        const alpha = Math.max(0, 1 - local * 1.22);
        drawFragment(ctx, off, f, alpha, f.x + f.vx * eased, f.y + f.vy * eased + 70 * local * local, f.rotation + f.spin * local, 1);
      }
    },
  },

  /* --------------------------------------------- DIRECTIONAL ------------ */
  {
    id: "directionalDissolution",
    label: "Directional Dissolution",
    build: (stage) => {
      const { off, dispW, dispH, imgX, imgY } = stage;
      const frags: Fragment[] = [];
      const cx = imgX + dispW / 2;
      const cy = imgY + dispH / 2;
      const cols = 16;
      const fracW = dispW / cols;
      // direction: diagonal downward (bottom-right) — deterministic but
      // non-boring
      const dirX = 0.7;
      const dirY = 0.7;
      for (let i = 0; i < cols; i++) {
        const x = imgX + i * fracW;
        for (let j = 0; j < 14; j++) {
          const y = imgY + (dispH / 14) * j;
          const yFrac = j / 13;
          // delay follows the projection onto the diagonal direction
          const delay = Math.min(0.55, (Math.abs(i - cols / 2) + Math.abs(j - 7)) * 0.05);
          frags.push({
            sx: x,
            sy: y,
            sw: fracW,
            sh: dispH / 14,
            x: x + fracW / 2,
            y: y + dispH / 28,
            w: fracW * 0.98,
            h: (dispH / 14) * 0.98,
            vx: dirX * rand(60, 110),
            vy: dirY * rand(70, 130),
            rotation: 0,
            spin: 0,
            delay,
            alpha: 1,
            shape: "rect",
            grow: 0,
          });
        }
      }
      return frags.slice(0, 320);
    },
    draw: (ctx, stage, frags, t) => {
      const off = stage.off;
      for (const f of frags) {
        const local = Math.min(1, Math.max(0, (t - f.delay) / Math.max(0.0001, 1 - f.delay)));
        const alpha = Math.max(0, 1 - local * 1.35);
        drawFragment(ctx, off, f, alpha, f.x + f.vx * local, f.y + f.vy * local, 0, 1);
      }
    },
  },

  /* ------------------------------------------------ SMOKE ------------ */
  {
    id: "smokeDissipation",
    label: "Smoke Dissipation",
    build: (stage) => {
      const { off, dispW, dispH, imgX, imgY } = stage;
      const frags: Fragment[] = [];
      const cells = 220;
      for (let i = 0; i < cells; i++) {
        const x = imgX + Math.random() * dispW;
        const y = imgY + Math.random() * dispH;
        const s = rand(38, 90);
        frags.push({
          sx: x,
          sy: y,
          sw: s,
          sh: s,
          x,
          y,
          w: s * 1.2,
          h: s * 1.2,
          vx: rand(-30, 30),
          vy: rand(-120, -50),
          rotation: rand(0, Math.PI * 2),
          spin: rand(-0.7, 0.7),
          delay: rand(0, 0.28),
          alpha: 1,
          shape: "circle",
          grow: 1.4,
        });
      }
      return frags;
    },
    draw: (ctx, stage, frags, t) => {
      const off = stage.off;
      for (const f of frags) {
        const local = Math.min(1, Math.max(0, (t - f.delay) / Math.max(0.0001, 1 - f.delay)));
        const eased = 1 - Math.pow(1 - local, 2.0);
        const alpha = Math.max(0, 0.55 * (1 - local) + 0.45 * (1 - local * 1.5));
        const grow = 1 + eased * (f.grow ?? 1.2);
        drawFragment(ctx, off, f, alpha, f.x + f.vx * eased, f.y + f.vy * eased, f.rotation + f.spin * eased, grow);
      }
    },
  },

  /* --------------------------------------- HORIZONTAL STRIPS ------------ */
  {
    id: "horizontalFragmentation",
    label: "Horizontal Fragmentation",
    build: (stage) => {
      const { dispW, dispH, imgX, imgY } = stage;
      const frags: Fragment[] = [];
      const rows = 42;
      const stripH = dispH / rows;
      for (let i = 0; i < rows; i++) {
        const y = imgY + i * stripH;
        const dir = Math.random() < 0.5 ? -1 : 1;
        frags.push({
          sx: imgX,
          sy: y,
          sw: dispW,
          sh: stripH,
          x: imgX + dispW / 2,
          y: y + stripH / 2,
          w: dispW * 0.98,
          h: stripH * 0.95,
          vx: dir * rand(120, 240),
          vy: rand(30, 90),
          rotation: rand(-0.28, 0.28),
          spin: rand(-1.8, 1.8),
          delay: (i / rows) * 0.22,
          alpha: 1,
          shape: "stripH",
          grow: 0,
        });
      }
      return frags;
    },
    draw: (ctx, stage, frags, t) => {
      const off = stage.off;
      for (const f of frags) {
        const local = Math.min(1, Math.max(0, (t - f.delay) / Math.max(0.0001, 1 - f.delay)));
        const alpha = Math.max(0, 1 - local * 1.22);
        drawFragment(ctx, off, f, alpha, f.x + f.vx * local, f.y + f.vy * local + 36 * local * local, f.rotation + f.spin * local, 1);
      }
    },
  },

  /* ---------------------------------------- VERTICAL STRIPS ------------ */
  {
    id: "verticalFragmentation",
    label: "Vertical Fragmentation",
    build: (stage) => {
      const { dispW, dispH, imgX, imgY } = stage;
      const frags: Fragment[] = [];
      const cols = 46;
      const stripW = dispW / cols;
      for (let i = 0; i < cols; i++) {
        const x = imgX + i * stripW;
        const dir = Math.random() < 0.5 ? -1 : 1;
        frags.push({
          sx: x,
          sy: imgY,
          sw: stripW,
          sh: dispH,
          x: x + stripW / 2,
          y: imgY + dispH / 2,
          w: stripW * 0.92,
          h: dispH * 0.98,
          vx: dir * rand(28, 90),
          vy: rand(90, 170),
          rotation: 0,
          spin: rand(-1.4, 1.4),
          delay: (i / cols) * 0.22,
          alpha: 1,
          shape: "stripV",
          grow: 0,
        });
      }
      return frags;
    },
    draw: (ctx, stage, frags, t) => {
      const off = stage.off;
      for (const f of frags) {
        const local = Math.min(1, Math.max(0, (t - f.delay) / Math.max(0.0001, 1 - f.delay)));
        const alpha = Math.max(0, 1 - local * 1.22);
        drawFragment(ctx, off, f, alpha, f.x + f.vx * local, f.y + f.vy * local + 36 * local * local, f.rotation + f.spin * local, 1);
      }
    },
  },

  /* ---------------------------------------- RADIAL DISINTEGRATION ------------ */
  {
    id: "radialDisintegration",
    label: "Radial Disintegration",
    build: (stage) => {
      const { dispW, dispH, imgX, imgY } = stage;
      const frags: Fragment[] = [];
      const cx = imgX + dispW / 2;
      const cy = imgY + dispH / 2;
      const radius = Math.min(dispW, dispH) * 0.5;
      const cells = 260;
      for (let i = 0; i < cells; i++) {
        // radial spawn toward edge, sampled near center
        const breakdown = Math.random();
        const r = breakdown * radius;
        const theta = rand(0, Math.PI * 2);
        const x = cx + Math.cos(theta) * r;
        const y = cy + Math.sin(theta) * r;
        const dirX = Math.cos(theta);
        const dirY = Math.sin(theta);
        const s = rand(16, 42);
        frags.push({
          sx: x,
          sy: y,
          sw: s,
          sh: s,
          x,
          y,
          w: s,
          h: s,
          vx: dirX * rand(180, 340),
          vy: dirY * rand(160, 300),
          rotation: rand(0, Math.PI * 2),
          spin: rand(-5, 5),
          delay: rand(0, 0.12),
          alpha: 1,
          shape: "rect",
          grow: 0,
        });
      }
      return frags;
    },
    draw: (ctx, stage, frags, t) => {
      const off = stage.off;
      for (const f of frags) {
        const local = Math.min(1, Math.max(0, (t - f.delay) / Math.max(0.0001, 1 - f.delay)));
        const eased = local * local;
        const alpha = Math.max(0, 1 - local * 1.35);
        drawFragment(ctx, off, f, alpha, f.x + f.vx * eased, f.y + f.vy * eased, f.rotation + f.spin * local, 1);
      }
    },
  },

  /* ----------------------------------------- WAVE DISSOLUTION ------------ */
  {
    id: "waveDissolution",
    label: "Wave Dissolution",
    build: (stage) => {
      const { dispW, dispH, imgX, imgY } = stage;
      const frags: Fragment[] = [];
      const cols = 120;
      const colW = dispW / cols;
      for (let i = 0; i < cols; i++) {
        const x = imgX + i * colW;
        frags.push({
          sx: x,
          sy: imgY,
          sw: colW,
          sh: dispH,
          x: x + colW / 2,
          y: imgY + dispH / 2,
          w: colW,
          h: dispH,
          vx: 0,
          vy: 0,
          rotation: 0,
          spin: 0,
          delay: 0,
          alpha: 1,
          shape: "waveCol",
          grow: 0,
          wavePhase: (i / cols) * Math.PI * 6,
        });
      }
      return frags;
    },
    draw: (ctx, stage, frags, t) => {
      const off = stage.off;
      for (let i = 0; i < frags.length; i++) {
        const f = frags[i];
        // traveling wave as a function of x — the image disintegrates from one side
        const localAlpha = Math.max(0, 1 - t * 1.6 + Math.sin(f.wavePhase! + t * 8) * 0.25);
        const offset = Math.sin((i / frags.length) * Math.PI * 2 + t * Math.PI * 2.2) * (18 * Math.sin(t * Math.PI));
        const alpha = Math.max(0, Math.min(1, localAlpha));
        // subtle wave distortion — translate each column vertically
        drawFragment(ctx, off, f, alpha, f.x, f.y + offset, 0, 1);
      }
    },
  },

  /* ----------------------------------------- MOSAIC DISSOLVE ------------ */
  {
    id: "mosaicDissolve",
    label: "Mosaic Dissolve",
    build: (stage) => {
      const { dispW, dispH, imgX, imgY } = stage;
      const frags: Fragment[] = [];
      const cells = 44;
      const cellW = dispW / cells;
      const cellH = dispH / cells;
      for (let j = 0; j < cells; j++) {
        for (let i = 0; i < cells; i++) {
          const x = imgX + i * cellW;
          const y = imgY + j * cellH;
          frags.push({
            sx: x,
            sy: y,
            sw: cellW,
            sh: cellH,
            x: x + cellW / 2,
            y: y + cellH / 2,
            w: cellW * 0.98,
            h: cellH * 0.98,
            vx: 0,
            vy: 0,
            rotation: 0,
            spin: 0,
            delay: Math.random() * 0.5,
            alpha: 1,
            shape: "mosaicCell",
            grow: 0,
          });
        }
      }
      return frags;
    },
    draw: (ctx, stage, frags, t) => {
      const off = stage.off;
      for (const f of frags) {
        // each mosaic tile independently fades and shrinks over the transition
        const local = Math.min(1, Math.max(0, (t - f.delay) / Math.max(0.0001, 1 - f.delay)));
        const scale = 1 - local * 0.85;
        const alpha = Math.max(0, 1 - local * 1.15);
        drawFragment(ctx, off, f, alpha, f.x, f.y, 0, Math.max(0.05, scale));
      }
    },
  },
];

export function getEffectById(id: string): EffectDef | undefined {
  return EFFECTS.find((e) => e.id === id);
}
