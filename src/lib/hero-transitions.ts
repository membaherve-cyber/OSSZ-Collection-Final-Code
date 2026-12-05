/**
 * OSSZ Collections — Cinematic Multi-Effect Hero Slideshow Vanishing Engine.
 *
 * Implements 10 distinct HTML5 Canvas vanishing transitions plus a non-repeating
 * randomized bag selector that guarantees:
 *   1. No transition ever repeats consecutively.
 *   2. Every transition in the 10-effect library is evenly distributed with
 *      unpredictable order across cycles.
 *   3. Every effect completes cleanly within the exact 1,500 ms transition
 *      window while preserving solid #000000 side backgrounds and unmodified
 *      original image aspect ratios.
 */

export const ALL_TRANSITION_EFFECTS = [
  "particle-disintegration",
  "pixel-disintegration",
  "shatter-vanishing",
  "directional-dissolution",
  "smoke-dissipation",
  "horizontal-fragmentation",
  "vertical-fragmentation",
  "radial-disintegration",
  "wave-dissolution",
  "mosaic-dissolve",
] as const;

export type TransitionEffectId = (typeof ALL_TRANSITION_EFFECTS)[number];

export interface ContainRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export interface TransitionInstance {
  readonly effect: TransitionEffectId;
  readonly fromIndex: number;
  readonly width: number;
  readonly height: number;
  render(
    ctx: CanvasRenderingContext2D,
    incomingImg: HTMLImageElement,
    progress: number,
  ): void;
  dispose(): void;
}

/** Exact object-fit: contain geometry centered horizontally and vertically. */
export function computeContainRect(
  boxW: number,
  boxH: number,
  naturalW: number,
  naturalH: number,
): ContainRect {
  if (boxW <= 0 || boxH <= 0 || naturalW <= 0 || naturalH <= 0) {
    return { dx: 0, dy: 0, dw: 0, dh: 0 };
  }
  const scale = Math.min(boxW / naturalW, boxH / naturalH);
  const dw = naturalW * scale;
  const dh = naturalH * scale;
  const dx = (boxW - dw) * 0.5;
  const dy = (boxH - dh) * 0.5;
  return { dx, dy, dw, dh };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function easeOutCubic(t: number): number {
  const inv = 1 - clamp01(t);
  return 1 - inv * inv * inv;
}

function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function easeOutQuart(t: number): number {
  const inv = 1 - clamp01(t);
  return 1 - inv * inv * inv * inv;
}

function createRng(seed: number): () => number {
  let s = seed | 0 || 1337;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Shuffled-bag transition selector with strict non-consecutive repeat guard.
 * Every 10 transitions exercises the entire library in fresh randomized order
 * and never selects the same effect twice in a row (including across bag refills).
 */
export class TransitionSelector {
  private bag: TransitionEffectId[] = [];
  private lastEffect: TransitionEffectId | null = null;
  private readonly randomFn: () => number;

  constructor(randomFn: () => number = Math.random) {
    this.randomFn = randomFn;
  }

  private refillBag() {
    const items: TransitionEffectId[] = [...ALL_TRANSITION_EFFECTS];
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(this.randomFn() * (i + 1));
      const tmp = items[i];
      items[i] = items[j];
      items[j] = tmp;
    }
    // Guarantee the first item drawn from the new bag never equals lastEffect
    if (this.lastEffect && items[0] === this.lastEffect && items.length > 1) {
      const swapIdx = 1 + Math.floor(this.randomFn() * (items.length - 1));
      const tmp = items[0];
      items[0] = items[swapIdx];
      items[swapIdx] = tmp;
    }
    this.bag = items;
  }

  next(): TransitionEffectId {
    if (this.bag.length === 0) {
      this.refillBag();
    }
    let chosen = this.bag.shift()!;
    if (chosen === this.lastEffect && this.bag.length > 0) {
      this.bag.push(chosen);
      chosen = this.bag.shift()!;
    }
    this.lastEffect = chosen;
    return chosen;
  }

  getLastEffect(): TransitionEffectId | null {
    return this.lastEffect;
  }
}

/* -------------------------------------------------------------------------- */
/* Shared Canvas Helpers                                                       */
/* -------------------------------------------------------------------------- */

function drawSolidBlack(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);
}

function drawIncomingUnderlay(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  w: number,
  h: number,
  alpha: number,
) {
  if (!img.complete || img.naturalWidth <= 0 || alpha <= 0.001) return;
  const r = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  ctx.save();
  ctx.globalAlpha = clamp01(alpha);
  ctx.drawImage(img, r.dx, r.dy, r.dw, r.dh);
  ctx.restore();
}

/**
 * Renders the exact untouched outgoing image into an offscreen high-DPR canvas
 * matching its exact `object-contain` dimensions (zero cropping or distortion).
 */
function createOutgoingSourceCanvas(
  img: HTMLImageElement,
  rect: ContainRect,
  dpr: number,
): { canvas: HTMLCanvasElement; pw: number; ph: number } | null {
  const pw = Math.max(1, Math.round(rect.dw * dpr));
  const ph = Math.max(1, Math.round(rect.dh * dpr));
  const canvas = document.createElement("canvas");
  canvas.width = pw;
  canvas.height = ph;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, pw, ph);
  return { canvas, pw, ph };
}

function sampleImagePixels(
  img: HTMLImageElement,
  rw: number,
  rh: number,
): Uint8ClampedArray | null {
  const sc = document.createElement("canvas");
  sc.width = rw;
  sc.height = rh;
  const sctx = sc.getContext("2d", { willReadFrequently: true });
  if (!sctx) return null;
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(img, 0, 0, rw, rh);
  let data: Uint8ClampedArray;
  try {
    data = sctx.getImageData(0, 0, rw, rh).data;
  } catch {
    sc.width = 0;
    sc.height = 0;
    return null;
  }
  sc.width = 0;
  sc.height = 0;
  return data;
}

function getDeviceTier(): "mobile" | "mid" | "high" {
  const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4;
  const narrow = typeof window !== "undefined" && window.innerWidth < 768;
  if (narrow || cores <= 2) return "mobile";
  if (cores >= 8) return "high";
  return "mid";
}

function stampSoftGrain(
  buf: Uint8ClampedArray,
  bufW: number,
  bufH: number,
  cx: number,
  cy: number,
  r: number,
  g: number,
  b: number,
  alphaByte: number,
  grainSize: number,
) {
  if (alphaByte <= 2) return;
  if (grainSize <= 1) {
    if (cx < 0 || cx >= bufW || cy < 0 || cy >= bufH) return;
    const o = (cy * bufW + cx) * 4;
    if (alphaByte > buf[o + 3]) {
      buf[o] = r;
      buf[o + 1] = g;
      buf[o + 2] = b;
      buf[o + 3] = alphaByte;
    }
    return;
  }

  const radius = grainSize <= 3 ? 1 : 2;
  const x0 = Math.max(0, cx - radius);
  const x1 = Math.min(bufW - 1, cx + (grainSize === 2 ? 0 : radius));
  const y0 = Math.max(0, cy - radius);
  const y1 = Math.min(bufH - 1, cy + (grainSize === 2 ? 0 : radius));
  const maxR2 = grainSize === 2 ? 2 : grainSize === 3 ? 2.1 : grainSize === 4 ? 4.2 : 6.0;

  for (let py = y0; py <= y1; py++) {
    const dy = py - cy;
    const rowOff = py * bufW;
    for (let px = x0; px <= x1; px++) {
      const dx = px - cx;
      const d2 = dx * dx + dy * dy;
      if (d2 > maxR2) continue;
      let a = alphaByte;
      if (grainSize >= 3 && d2 > 0) {
        a = (alphaByte * (1 - d2 / (maxR2 + 0.6))) | 0;
        if (a <= 2) continue;
      }
      const o = (rowOff + px) * 4;
      const dstA = buf[o + 3];
      if (dstA === 0) {
        buf[o] = r;
        buf[o + 1] = g;
        buf[o + 2] = b;
        buf[o + 3] = a;
      } else if (a > dstA) {
        const inv = 255 - a;
        buf[o] = ((r * a + buf[o] * inv) / 255) | 0;
        buf[o + 1] = ((g * a + buf[o + 1] * inv) / 255) | 0;
        buf[o + 2] = ((b * a + buf[o + 2] * inv) / 255) | 0;
        buf[o + 3] = Math.min(255, a + ((dstA * inv) / 255) | 0);
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 1. PARTICLE DISINTEGRATION                                                  */
/* -------------------------------------------------------------------------- */

function createParticleDisintegration(
  img: HTMLImageElement,
  fromIndex: number,
  w: number,
  h: number,
  dpr: number,
  seed: number,
): TransitionInstance | null {
  const rect = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  const rx0 = Math.max(0, Math.floor(rect.dx));
  const ry0 = Math.max(0, Math.floor(rect.dy));
  const rw = Math.min(w - rx0, Math.ceil(rect.dw));
  const rh = Math.min(h - ry0, Math.ceil(rect.dh));
  if (rw < 8 || rh < 8) return null;

  const pixels = sampleImagePixels(img, rw, rh);
  if (!pixels) return null;

  const intactCanvas = document.createElement("canvas");
  intactCanvas.width = Math.max(1, Math.round(w * dpr));
  intactCanvas.height = Math.max(1, Math.round(h * dpr));
  const intactCtx = intactCanvas.getContext("2d");
  if (!intactCtx) return null;
  intactCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  intactCtx.imageSmoothingEnabled = true;
  intactCtx.imageSmoothingQuality = "high";
  intactCtx.drawImage(img, rect.dx, rect.dy, rect.dw, rect.dh);

  const pCanvas = document.createElement("canvas");
  pCanvas.width = w;
  pCanvas.height = h;
  const pCtx = pCanvas.getContext("2d");
  if (!pCtx) {
    intactCanvas.width = 0;
    return null;
  }
  const pImgData = pCtx.createImageData(w, h);
  const pU32 = new Uint32Array(pImgData.data.buffer);

  const tier = getDeviceTier();
  const targetCount = tier === "high" ? 10500 : tier === "mid" ? 7800 : 3800;
  const step = Math.max(
    tier === "mobile" ? 4 : 3,
    Math.min(tier === "mobile" ? 8 : 6, Math.round(Math.sqrt((rw * rh) / targetCount))),
  );
  const maxN = Math.ceil(rw / step) * Math.ceil(rh / step);

  const ox = new Float32Array(maxN);
  const oy = new Float32Array(maxN);
  const vx = new Float32Array(maxN);
  const vy = new Float32Array(maxN);
  const size = new Uint8Array(maxN);
  const trigger = new Float32Array(maxN);
  const life = new Float32Array(maxN);
  const tFreq = new Float32Array(maxN);
  const tAmp = new Float32Array(maxN);
  const tPhase = new Float32Array(maxN);
  const cr = new Uint8Array(maxN);
  const cg = new Uint8Array(maxN);
  const cb = new Uint8Array(maxN);
  const detached = new Uint8Array(maxN);

  const rand = createRng(seed);
  const windDir = rand() > 0.5 ? 1 : -1;
  const cx = rect.dx + rect.dw * 0.5;
  const cy = rect.dy + rect.dh * 0.48;
  const spread = Math.max(0.75, Math.min(1.5, w / 920));

  let n = 0;
  for (let gy = 0; gy < rh; gy += step) {
    const sy = Math.min(rh - 1, gy + (step >> 1));
    const ny = gy / Math.max(1, rh);
    for (let gx = 0; gx < rw; gx += step) {
      const sx = Math.min(rw - 1, gx + (step >> 1));
      const idx = (sy * rw + sx) * 4;
      if (pixels[idx + 3] < 16) continue;

      const wx = rx0 + gx + step * 0.5;
      const wy = ry0 + gy + step * 0.5;
      const nx = gx / Math.max(1, rw);
      const directional = windDir > 0 ? 1 - nx : nx;
      const wave = 0.14 * Math.sin(nx * 9 + ny * 5) + 0.09 * Math.cos(nx * 16 - ny * 11);
      const trig = 0.01 + clamp01((directional * 0.52 + ny * 0.12 + wave + rand() * 0.18) * 0.62) * 0.49;

      const dxN = (wx - cx) / Math.max(1, rect.dw * 0.5);
      const dyN = (wy - cy) / Math.max(1, rect.dh * 0.5);
      const spd = (0.65 + rand() * 0.95) * spread;

      ox[n] = wx;
      oy[n] = wy;
      vx[n] = (windDir * (125 + rand() * 175) + dxN * (60 + Math.hypot(dxN, dyN) * 110)) * spd;
      vy[n] = (-(30 + rand() * 90) + dyN * (45 + rand() * 55)) * spd;

      const roll = rand();
      size[n] = roll < 0.28 ? 1 : roll < 0.68 ? 2 : roll < 0.91 ? 3 : roll < 0.98 ? 4 : 5;
      trigger[n] = trig;
      life[n] = Math.min(0.99 - trig, 0.48 + rand() * 0.46);
      tFreq[n] = 1.6 + rand() * 2.4;
      tAmp[n] = (10 + rand() * 24) * spread;
      tPhase[n] = rand() * Math.PI * 2;
      cr[n] = pixels[idx];
      cg[n] = pixels[idx + 1];
      cb[n] = pixels[idx + 2];
      n++;
    }
  }

  let allDetached = false;
  const eraseSz = step + 1;
  const halfErase = eraseSz * 0.5;

  return {
    effect: "particle-disintegration",
    fromIndex,
    width: w,
    height: h,
    render(ctx, incomingImg, progress) {
      drawSolidBlack(ctx, w, h);
      drawIncomingUnderlay(ctx, incomingImg, w, h, smoothstep(0.06, 0.62, progress));

      pU32.fill(0);
      const buf = pImgData.data;
      let remaining = 0;

      for (let i = 0; i < n; i++) {
        const tr = trigger[i];
        if (progress < tr) {
          remaining = 1;
          continue;
        }
        if (detached[i] === 0) {
          detached[i] = 1;
          intactCtx.clearRect(ox[i] - halfErase, oy[i] - halfErase, eraseSz, eraseSz);
        }
        const lt = (progress - tr) / life[i];
        if (lt >= 1) continue;

        const inv = 1 - lt;
        const ease = 1 - inv * inv * inv;
        const tSec = lt * 2.2;
        const amp = tAmp[i] * ease;
        const x = ox[i] + vx[i] * ease + Math.sin(tSec * tFreq[i] + tPhase[i]) * amp;
        const y = oy[i] + vy[i] * ease - 18 * lt * lt + Math.cos(tSec * tFreq[i] * 0.8 + tPhase[i]) * amp * 0.6;
        const alpha = lt < 0.14 ? 1 : inv / 0.86;
        const aByte = (alpha * alpha * 255) | 0;
        if (aByte <= 2) continue;

        let gs = size[i];
        if (lt > 0.68 && gs > 1) gs -= 1;
        stampSoftGrain(buf, w, h, x | 0, y | 0, cr[i], cg[i], cb[i], aByte, gs);
      }

      if (remaining === 0) allDetached = true;
      if (!allDetached) {
        ctx.globalAlpha = 1;
        ctx.drawImage(intactCanvas, 0, 0, w, h);
      }
      pCtx.putImageData(pImgData, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(pCanvas, 0, 0, w, h);
    },
    dispose() {
      intactCanvas.width = 0;
      intactCanvas.height = 0;
      pCanvas.width = 0;
      pCanvas.height = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 2. PIXEL DISINTEGRATION (Crisp Digital Squares Dissolving & Dispersing)     */
/* -------------------------------------------------------------------------- */

function createPixelDisintegration(
  img: HTMLImageElement,
  fromIndex: number,
  w: number,
  h: number,
  dpr: number,
  seed: number,
): TransitionInstance | null {
  const rect = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  const rx0 = Math.max(0, Math.floor(rect.dx));
  const ry0 = Math.max(0, Math.floor(rect.dy));
  const rw = Math.min(w - rx0, Math.ceil(rect.dw));
  const rh = Math.min(h - ry0, Math.ceil(rect.dh));
  if (rw < 12 || rh < 12) return null;

  const pixels = sampleImagePixels(img, rw, rh);
  if (!pixels) return null;

  const intactCanvas = document.createElement("canvas");
  intactCanvas.width = Math.max(1, Math.round(w * dpr));
  intactCanvas.height = Math.max(1, Math.round(h * dpr));
  const intactCtx = intactCanvas.getContext("2d");
  if (!intactCtx) return null;
  intactCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  intactCtx.imageSmoothingEnabled = true;
  intactCtx.imageSmoothingQuality = "high";
  intactCtx.drawImage(img, rect.dx, rect.dy, rect.dw, rect.dh);

  const tier = getDeviceTier();
  const blockSize = tier === "mobile" ? 13 : tier === "mid" ? 12 : 10;
  const cols = Math.ceil(rw / blockSize);
  const rows = Math.ceil(rh / blockSize);
  const maxN = cols * rows;

  const ox = new Float32Array(maxN);
  const oy = new Float32Array(maxN);
  const vx = new Float32Array(maxN);
  const vy = new Float32Array(maxN);
  const trig = new Float32Array(maxN);
  const life = new Float32Array(maxN);
  const colStr: string[] = new Array(maxN);
  const detached = new Uint8Array(maxN);

  const rand = createRng(seed);
  const cx = rect.dx + rect.dw * 0.5;
  const cy = rect.dy + rect.dh * 0.5;
  const clusterCols = Math.max(1, Math.ceil(cols / 3));
  const clusterRows = Math.max(1, Math.ceil(rows / 3));
  const clusterDelay = new Float32Array(clusterCols * clusterRows);
  for (let i = 0; i < clusterDelay.length; i++) {
    clusterDelay[i] = rand() * 0.36;
  }

  let n = 0;
  for (let r = 0; r < rows; r++) {
    const gy = r * blockSize;
    const sy = Math.min(rh - 1, gy + (blockSize >> 1));
    for (let c = 0; c < cols; c++) {
      const gx = c * blockSize;
      const sx = Math.min(rw - 1, gx + (blockSize >> 1));
      const pIdx = (sy * rw + sx) * 4;
      if (pixels[pIdx + 3] < 16) continue;

      const wx = rx0 + gx;
      const wy = ry0 + gy;
      const dx = wx + blockSize * 0.5 - cx;
      const dy = wy + blockSize * 0.5 - cy;
      const dist = Math.hypot(dx, dy) || 1;

      // Digital pixelated cluster timing + crisp diagonal/cardinal scatter
      const cIdx = Math.floor(r / 3) * clusterCols + Math.floor(c / 3);
      const t = 0.01 + clamp01(clusterDelay[cIdx] + rand() * 0.19) * 0.54;
      const dirSnap = Math.round((Math.atan2(dy, dx) / (Math.PI / 4))) * (Math.PI / 4);
      const speed = 65 + rand() * 145 + (dist / Math.max(rw, rh)) * 90;

      ox[n] = wx;
      oy[n] = wy;
      vx[n] = Math.cos(dirSnap) * speed + (rand() - 0.5) * 40;
      vy[n] = Math.sin(dirSnap) * speed - 22;
      trig[n] = t;
      life[n] = Math.min(0.99 - t, 0.44 + rand() * 0.32);
      colStr[n] = `rgb(${pixels[pIdx]},${pixels[pIdx + 1]},${pixels[pIdx + 2]})`;
      n++;
    }
  }

  let allDetached = false;

  return {
    effect: "pixel-disintegration",
    fromIndex,
    width: w,
    height: h,
    render(ctx, incomingImg, progress) {
      drawSolidBlack(ctx, w, h);
      drawIncomingUnderlay(ctx, incomingImg, w, h, smoothstep(0.06, 0.58, progress));

      let remaining = 0;
      for (let i = 0; i < n; i++) {
        if (progress < trig[i]) {
          remaining = 1;
        } else if (detached[i] === 0) {
          detached[i] = 1;
          intactCtx.clearRect(ox[i] - 0.5, oy[i] - 0.5, blockSize + 1, blockSize + 1);
        }
      }
      if (remaining === 0) allDetached = true;

      if (!allDetached) {
        ctx.globalAlpha = 1;
        ctx.drawImage(intactCanvas, 0, 0, w, h);
      }

      for (let i = 0; i < n; i++) {
        const t = trig[i];
        if (progress < t) continue;
        const lt = (progress - t) / life[i];
        if (lt >= 1) continue;

        const ease = easeOutCubic(lt);
        const scale = 1 - 0.72 * ease;
        const sz = Math.max(1.5, blockSize * scale);
        const px = ox[i] + vx[i] * ease + (blockSize - sz) * 0.5;
        const py = oy[i] + vy[i] * ease + (blockSize - sz) * 0.5;

        ctx.globalAlpha = (1 - lt) * (1 - lt);
        ctx.fillStyle = colStr[i];
        ctx.fillRect(px, py, sz, sz);
      }
      ctx.globalAlpha = 1;
    },
    dispose() {
      intactCanvas.width = 0;
      intactCanvas.height = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 3. SHATTER VANISHING (Photographic Polygonal Shards Flying Outward)         */
/* -------------------------------------------------------------------------- */

interface ShatterShard {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
  vx: number;
  vy: number;
  rotSpeed: number;
  trigger: number;
  life: number;
  glint: number;
}

function createShatterVanishing(
  img: HTMLImageElement,
  fromIndex: number,
  w: number,
  h: number,
  dpr: number,
  seed: number,
): TransitionInstance | null {
  const rect = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  if (rect.dw < 16 || rect.dh < 16) return null;

  const src = createOutgoingSourceCanvas(img, rect, dpr);
  if (!src) return null;

  const rand = createRng(seed);
  const tier = getDeviceTier();
  const cols = tier === "mobile" ? 6 : 8;
  const rows = tier === "mobile" ? 9 : 11;

  // Build jittered vertex grid (boundary vertices stay pinned to exact image edges)
  const vxGrid: number[][] = [];
  const vyGrid: number[][] = [];
  const cellW = rect.dw / cols;
  const cellH = rect.dh / rows;

  for (let r = 0; r <= rows; r++) {
    vxGrid[r] = [];
    vyGrid[r] = [];
    for (let c = 0; c <= cols; c++) {
      const jitterX = c === 0 || c === cols ? 0 : (rand() - 0.5) * cellW * 0.68;
      const jitterY = r === 0 || r === rows ? 0 : (rand() - 0.5) * cellH * 0.68;
      vxGrid[r][c] = c * cellW + jitterX;
      vyGrid[r][c] = r * cellH + jitterY;
    }
  }

  // Impact point near upper-center of portrait
  const impactX = rect.dw * (0.42 + rand() * 0.16);
  const impactY = rect.dh * (0.35 + rand() * 0.25);
  const maxDist = Math.hypot(rect.dw, rect.dh);

  const shards: ShatterShard[] = [];
  const addTri = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number) => {
    const cx = (x0 + x1 + x2) / 3;
    const cy = (y0 + y1 + y2) / 3;
    const dx = cx - impactX;
    const dy = cy - impactY;
    const dist = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx) + (rand() - 0.5) * 0.35;
    const force = 120 + (1 - dist / maxDist) * 190 + rand() * 140;
    const trig = 0.015 + clamp01((dist / maxDist) * 0.34 + rand() * 0.12) * 0.96;
    shards.push({
      x0,
      y0,
      x1,
      y1,
      x2,
      y2,
      cx,
      cy,
      vx: Math.cos(angle) * force,
      vy: Math.sin(angle) * force - 35,
      rotSpeed: (rand() > 0.5 ? 1 : -1) * (0.55 + rand() * 1.45),
      trigger: trig,
      life: Math.min(0.99 - trig, 0.62 + rand() * 0.32),
      glint: 0.18 + rand() * 0.25,
    });
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const ax = vxGrid[r][c], ay = vyGrid[r][c];
      const bx = vxGrid[r][c + 1], by = vyGrid[r][c + 1];
      const cxp = vxGrid[r + 1][c + 1], cyp = vyGrid[r + 1][c + 1];
      const dxp = vxGrid[r + 1][c], dyp = vyGrid[r + 1][c];
      if (rand() > 0.5) {
        addTri(ax, ay, bx, by, cxp, cyp);
        addTri(ax, ay, cxp, cyp, dxp, dyp);
      } else {
        addTri(ax, ay, bx, by, dxp, dyp);
        addTri(bx, by, cxp, cyp, dxp, dyp);
      }
    }
  }

  return {
    effect: "shatter-vanishing",
    fromIndex,
    width: w,
    height: h,
    render(ctx, incomingImg, progress) {
      drawSolidBlack(ctx, w, h);
      drawIncomingUnderlay(ctx, incomingImg, w, h, smoothstep(0.05, 0.56, progress));

      if (progress < 0.015) {
        ctx.globalAlpha = 1;
        ctx.drawImage(src.canvas, rect.dx, rect.dy, rect.dw, rect.dh);
        return;
      }

      for (let i = 0; i < shards.length; i++) {
        const s = shards[i];
        const lt = progress <= s.trigger ? 0 : (progress - s.trigger) / s.life;
        if (lt >= 1) continue;

        const ease = easeOutCubic(lt);
        const tx = rect.dx + s.cx + s.vx * ease;
        const ty = rect.dy + s.cy + s.vy * ease + 115 * lt * lt;
        const rot = s.rotSpeed * ease;
        const sc = 1 - 0.42 * ease;
        const alpha = lt < 0.2 ? 1 : Math.pow(1 - (lt - 0.2) / 0.8, 1.7);
        const expand = lt === 0 ? 1.018 : 1;

        ctx.save();
        ctx.globalAlpha = clamp01(alpha);
        ctx.translate(tx, ty);
        ctx.rotate(rot);
        ctx.scale(sc, sc);

        ctx.beginPath();
        ctx.moveTo((s.x0 - s.cx) * expand, (s.y0 - s.cy) * expand);
        ctx.lineTo((s.x1 - s.cx) * expand, (s.y1 - s.cy) * expand);
        ctx.lineTo((s.x2 - s.cx) * expand, (s.y2 - s.cy) * expand);
        ctx.closePath();
        ctx.clip();

        ctx.drawImage(src.canvas, -s.cx, -s.cy, rect.dw, rect.dh);

        // Subtle crisp crystalline fracture edge highlight during separation
        if (lt > 0.01 && lt < 0.72) {
          ctx.strokeStyle = `rgba(255,255,255,${((1 - lt) * s.glint).toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        ctx.restore();
      }
    },
    dispose() {
      src.canvas.width = 0;
      src.canvas.height = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 4. DIRECTIONAL DISSOLUTION (Controlled Sweep + Trailing Erosion Dust)       */
/* -------------------------------------------------------------------------- */

function createDirectionalDissolution(
  img: HTMLImageElement,
  fromIndex: number,
  w: number,
  h: number,
  dpr: number,
  seed: number,
): TransitionInstance | null {
  const rect = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  const rx0 = Math.max(0, Math.floor(rect.dx));
  const ry0 = Math.max(0, Math.floor(rect.dy));
  const rw = Math.min(w - rx0, Math.ceil(rect.dw));
  const rh = Math.min(h - ry0, Math.ceil(rect.dh));
  if (rw < 12 || rh < 12) return null;

  const pixels = sampleImagePixels(img, rw, rh);
  if (!pixels) return null;

  const intactCanvas = document.createElement("canvas");
  intactCanvas.width = Math.max(1, Math.round(w * dpr));
  intactCanvas.height = Math.max(1, Math.round(h * dpr));
  const intactCtx = intactCanvas.getContext("2d");
  if (!intactCtx) return null;
  intactCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  intactCtx.imageSmoothingEnabled = true;
  intactCtx.imageSmoothingQuality = "high";
  intactCtx.drawImage(img, rect.dx, rect.dy, rect.dw, rect.dh);

  const pCanvas = document.createElement("canvas");
  pCanvas.width = w;
  pCanvas.height = h;
  const pCtx = pCanvas.getContext("2d");
  if (!pCtx) {
    intactCanvas.width = 0;
    return null;
  }
  const pImgData = pCtx.createImageData(w, h);
  const pU32 = new Uint32Array(pImgData.data.buffer);

  const rand = createRng(seed);
  // Choose a crisp directional sweep vector: L->R, R->L, or Diagonal
  const mode = Math.floor(rand() * 3);
  const dirX = mode === 0 ? 1 : mode === 1 ? -1 : rand() > 0.5 ? 0.85 : -0.85;
  const dirY = mode === 2 ? 0.52 : 0;

  const tier = getDeviceTier();
  const step = tier === "mobile" ? 6 : 4;
  const maxN = Math.ceil(rw / step) * Math.ceil(rh / step);

  const ox = new Float32Array(maxN);
  const oy = new Float32Array(maxN);
  const vx = new Float32Array(maxN);
  const vy = new Float32Array(maxN);
  const trig = new Float32Array(maxN);
  const life = new Float32Array(maxN);
  const sz = new Uint8Array(maxN);
  const cr = new Uint8Array(maxN);
  const cg = new Uint8Array(maxN);
  const cb = new Uint8Array(maxN);
  const detached = new Uint8Array(maxN);

  let n = 0;
  for (let gy = 0; gy < rh; gy += step) {
    const sy = Math.min(rh - 1, gy + (step >> 1));
    const ny = gy / Math.max(1, rh);
    for (let gx = 0; gx < rw; gx += step) {
      const sx = Math.min(rw - 1, gx + (step >> 1));
      const idx = (sy * rw + sx) * 4;
      if (pixels[idx + 3] < 16) continue;

      const nx = gx / Math.max(1, rw);
      // Controlled clean sweep coordinate in [0, 1]
      let sweep =
        mode === 0
          ? nx
          : mode === 1
            ? 1 - nx
            : (dirX > 0 ? nx : 1 - nx) * 0.68 + ny * 0.32;
      sweep += (Math.sin(ny * 10 + nx * 5) * 0.045) + (rand() - 0.5) * 0.09;
      const t = 0.01 + clamp01(sweep) * 0.62;

      ox[n] = rx0 + gx + step * 0.5;
      oy[n] = ry0 + gy + step * 0.5;
      vx[n] = -dirX * (85 + rand() * 145);
      vy[n] = -dirY * (60 + rand() * 90) + (rand() - 0.5) * 44;
      trig[n] = t;
      life[n] = Math.min(0.99 - t, 0.34 + rand() * 0.26);
      sz[n] = rand() < 0.5 ? 2 : 3;
      cr[n] = pixels[idx];
      cg[n] = pixels[idx + 1];
      cb[n] = pixels[idx + 2];
      n++;
    }
  }

  let allDetached = false;
  const eraseSz = step + 1;
  const halfE = eraseSz * 0.5;

  return {
    effect: "directional-dissolution",
    fromIndex,
    width: w,
    height: h,
    render(ctx, incomingImg, progress) {
      drawSolidBlack(ctx, w, h);
      drawIncomingUnderlay(ctx, incomingImg, w, h, smoothstep(0.06, 0.58, progress));

      pU32.fill(0);
      const buf = pImgData.data;
      let remaining = 0;

      for (let i = 0; i < n; i++) {
        const t = trig[i];
        if (progress < t) {
          remaining = 1;
          continue;
        }
        if (detached[i] === 0) {
          detached[i] = 1;
          intactCtx.clearRect(ox[i] - halfE, oy[i] - halfE, eraseSz, eraseSz);
        }
        const lt = (progress - t) / life[i];
        if (lt >= 1) continue;

        const ease = easeOutCubic(lt);
        const x = ox[i] + vx[i] * ease;
        const y = oy[i] + vy[i] * ease;
        const alpha = (1 - lt) * (1 - lt);
        const aByte = (alpha * 255) | 0;
        if (aByte <= 2) continue;

        stampSoftGrain(buf, w, h, x | 0, y | 0, cr[i], cg[i], cb[i], aByte, sz[i]);
      }

      if (remaining === 0) allDetached = true;
      if (!allDetached) {
        ctx.globalAlpha = 1;
        ctx.drawImage(intactCanvas, 0, 0, w, h);
      }
      pCtx.putImageData(pImgData, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(pCanvas, 0, 0, w, h);
    },
    dispose() {
      intactCanvas.width = 0;
      intactCanvas.height = 0;
      pCanvas.width = 0;
      pCanvas.height = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 5. SMOKE DISSIPATION (Soft Billowing Colour-Sampled Wisps & Soft Erosion)   */
/* -------------------------------------------------------------------------- */

interface SmokePuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseR: number;
  maxScale: number;
  trigger: number;
  life: number;
  swirlFreq: number;
  swirlAmp: number;
  swirlPhase: number;
  r: number;
  g: number;
  b: number;
  erased: boolean;
}

function createSmokeDissipation(
  img: HTMLImageElement,
  fromIndex: number,
  w: number,
  h: number,
  dpr: number,
  seed: number,
): TransitionInstance | null {
  const rect = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  const rx0 = Math.max(0, Math.floor(rect.dx));
  const ry0 = Math.max(0, Math.floor(rect.dy));
  const rw = Math.min(w - rx0, Math.ceil(rect.dw));
  const rh = Math.min(h - ry0, Math.ceil(rect.dh));
  if (rw < 16 || rh < 16) return null;

  const pixels = sampleImagePixels(img, rw, rh);
  if (!pixels) return null;

  const intactCanvas = document.createElement("canvas");
  intactCanvas.width = Math.max(1, Math.round(w * dpr));
  intactCanvas.height = Math.max(1, Math.round(h * dpr));
  const intactCtx = intactCanvas.getContext("2d");
  if (!intactCtx) return null;
  intactCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  intactCtx.imageSmoothingEnabled = true;
  intactCtx.imageSmoothingQuality = "high";
  intactCtx.drawImage(img, rect.dx, rect.dy, rect.dw, rect.dh);

  const rand = createRng(seed);
  const tier = getDeviceTier();
  const cols = tier === "mobile" ? 11 : 15;
  const rows = tier === "mobile" ? 16 : 21;
  const cellW = rw / cols;
  const cellH = rh / rows;
  const wind = rand() > 0.5 ? 1 : -1;

  const puffs: SmokePuff[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const gx = Math.min(rw - 1, Math.round((c + 0.5) * cellW));
      const gy = Math.min(rh - 1, Math.round((r + 0.5) * cellH));
      const idx = (gy * rw + gx) * 4;
      if (pixels[idx + 3] < 16) continue;

      const nx = c / Math.max(1, cols - 1);
      const ny = r / Math.max(1, rows - 1);
      // Dissolves gracefully rising from top/windward side
      const trig = 0.01 + clamp01(ny * 0.26 + (wind > 0 ? 1 - nx : nx) * 0.16 + rand() * 0.18) * 0.68;
      const baseR = Math.max(cellW, cellH) * (0.72 + rand() * 0.36);

      puffs.push({
        x: rx0 + gx + (rand() - 0.5) * cellW * 0.35,
        y: ry0 + gy + (rand() - 0.5) * cellH * 0.35,
        vx: wind * (55 + rand() * 115) + (rand() - 0.5) * 45,
        vy: -(85 + rand() * 150),
        baseR,
        maxScale: 1.9 + rand() * 1.4,
        trigger: trig,
        life: Math.min(0.99 - trig, 0.54 + rand() * 0.36),
        swirlFreq: 1.2 + rand() * 1.6,
        swirlAmp: 16 + rand() * 28,
        swirlPhase: rand() * Math.PI * 2,
        r: pixels[idx],
        g: pixels[idx + 1],
        b: pixels[idx + 2],
        erased: false,
      });
    }
  }

  return {
    effect: "smoke-dissipation",
    fromIndex,
    width: w,
    height: h,
    render(ctx, incomingImg, progress) {
      drawSolidBlack(ctx, w, h);
      drawIncomingUnderlay(ctx, incomingImg, w, h, smoothstep(0.08, 0.64, progress));

      // Progressively erode intact outgoing photo with soft radial destination-out brushes
      intactCtx.save();
      intactCtx.globalCompositeOperation = "destination-out";
      for (let i = 0; i < puffs.length; i++) {
        const pf = puffs[i];
        if (!pf.erased && progress >= pf.trigger) {
          pf.erased = true;
          const er = pf.baseR * 1.55;
          const grad = intactCtx.createRadialGradient(pf.x, pf.y, 0, pf.x, pf.y, er);
          grad.addColorStop(0, "rgba(0,0,0,1)");
          grad.addColorStop(0.55, "rgba(0,0,0,0.85)");
          grad.addColorStop(1, "rgba(0,0,0,0)");
          intactCtx.fillStyle = grad;
          intactCtx.beginPath();
          intactCtx.arc(pf.x, pf.y, er, 0, Math.PI * 2);
          intactCtx.fill();
        }
      }
      intactCtx.restore();

      const intactAlpha = 1 - smoothstep(0.52, 0.82, progress);
      if (intactAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = intactAlpha;
        ctx.drawImage(intactCanvas, 0, 0, w, h);
        ctx.restore();
      }

      // Render billowing soft smoke wisps rising and dissipating
      for (let i = 0; i < puffs.length; i++) {
        const pf = puffs[i];
        if (progress < pf.trigger) continue;
        const lt = (progress - pf.trigger) / pf.life;
        if (lt >= 1) continue;

        const ease = easeOutCubic(lt);
        const tSec = lt * 1.5;
        const px = pf.x + pf.vx * ease + Math.sin(tSec * pf.swirlFreq + pf.swirlPhase) * pf.swirlAmp * ease;
        const py = pf.y + pf.vy * ease;
        const radius = pf.baseR * (0.95 + (pf.maxScale - 0.95) * ease);

        // Smooth bell-curve smoke opacity: materializes gently then dissipates into nothing
        const fadeIn = smoothstep(0, 0.16, lt);
        const fadeOut = Math.pow(1 - lt, 1.65);
        const alpha = 0.56 * fadeIn * fadeOut;
        if (alpha <= 0.008) continue;

        const grad = ctx.createRadialGradient(px, py, 0, px, py, radius);
        grad.addColorStop(0, `rgba(${pf.r},${pf.g},${pf.b},${alpha.toFixed(3)})`);
        grad.addColorStop(0.48, `rgba(${pf.r},${pf.g},${pf.b},${(alpha * 0.52).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${pf.r},${pf.g},${pf.b},0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    dispose() {
      intactCanvas.width = 0;
      intactCanvas.height = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 6. HORIZONTAL FRAGMENTATION (Horizontal Strips Scatter & Disappear)         */
/* -------------------------------------------------------------------------- */

interface StripPiece {
  srcOffset: number;
  srcSize: number;
  dstOffset: number;
  dstSize: number;
  dir: number;
  travel: number;
  drift: number;
  trigger: number;
  life: number;
}

function createHorizontalFragmentation(
  img: HTMLImageElement,
  fromIndex: number,
  w: number,
  h: number,
  dpr: number,
  seed: number,
): TransitionInstance | null {
  const rect = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  if (rect.dw < 12 || rect.dh < 12) return null;

  const src = createOutgoingSourceCanvas(img, rect, dpr);
  if (!src) return null;

  const rand = createRng(seed);
  const count = getDeviceTier() === "mobile" ? 26 : 38;
  const strips: StripPiece[] = [];
  const baseTravel = Math.max(rect.dw * 0.72, w * 0.34);

  for (let i = 0; i < count; i++) {
    const ny = i / Math.max(1, count - 1);
    const y0 = (i / count) * rect.dh;
    const y1 = ((i + 1) / count) * rect.dh;
    const sy0 = (i / count) * src.ph;
    const sy1 = ((i + 1) / count) * src.ph;

    const dir = i % 2 === 0 ? 1 : -1;
    // Organic wave + slight randomness across strip departure
    const distFromCenter = Math.abs(ny - 0.5) * 2;
    const trig = 0.01 + clamp01(distFromCenter * 0.24 + rand() * 0.2);

    strips.push({
      srcOffset: sy0,
      srcSize: sy1 - sy0,
      dstOffset: y0,
      dstSize: y1 - y0,
      dir,
      travel: baseTravel * (0.7 + rand() * 0.65),
      drift: (rand() - 0.5) * 26,
      trigger: trig,
      life: Math.min(0.99 - trig, 0.58 + rand() * 0.24),
    });
  }

  return {
    effect: "horizontal-fragmentation",
    fromIndex,
    width: w,
    height: h,
    render(ctx, incomingImg, progress) {
      drawSolidBlack(ctx, w, h);
      drawIncomingUnderlay(ctx, incomingImg, w, h, smoothstep(0.06, 0.58, progress));

      for (let i = 0; i < strips.length; i++) {
        const st = strips[i];
        const lt = progress <= st.trigger ? 0 : (progress - st.trigger) / st.life;
        if (lt >= 1) continue;

        const ease = easeInOutCubic(lt);
        const dx = rect.dx + st.dir * st.travel * ease;
        const dy = rect.dy + st.dstOffset + st.drift * ease;
        const scaleH = 1 - 0.45 * ease;
        const dh = st.dstSize * scaleH + (lt === 0 ? 0.6 : 0);
        const yCentered = dy + (st.dstSize - dh) * 0.5;
        const alpha = lt < 0.15 ? 1 : Math.pow(1 - (lt - 0.15) / 0.85, 1.65);

        ctx.globalAlpha = clamp01(alpha);
        ctx.drawImage(
          src.canvas,
          0,
          st.srcOffset,
          src.pw,
          st.srcSize,
          dx,
          yCentered,
          rect.dw,
          dh,
        );
      }
      ctx.globalAlpha = 1;
    },
    dispose() {
      src.canvas.width = 0;
      src.canvas.height = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 7. VERTICAL FRAGMENTATION (Vertical Columns Disperse & Vanish)              */
/* -------------------------------------------------------------------------- */

function createVerticalFragmentation(
  img: HTMLImageElement,
  fromIndex: number,
  w: number,
  h: number,
  dpr: number,
  seed: number,
): TransitionInstance | null {
  const rect = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  if (rect.dw < 12 || rect.dh < 12) return null;

  const src = createOutgoingSourceCanvas(img, rect, dpr);
  if (!src) return null;

  const rand = createRng(seed);
  const count = getDeviceTier() === "mobile" ? 22 : 34;
  const strips: StripPiece[] = [];
  const baseTravel = Math.max(rect.dh * 0.52, h * 0.45);

  for (let i = 0; i < count; i++) {
    const nx = i / Math.max(1, count - 1);
    const x0 = (i / count) * rect.dw;
    const x1 = ((i + 1) / count) * rect.dw;
    const sx0 = (i / count) * src.pw;
    const sx1 = ((i + 1) / count) * src.pw;

    const dir = i % 2 === 0 ? -1 : 1;
    const distFromCenter = Math.abs(nx - 0.5) * 2;
    const trig = 0.01 + clamp01((1 - distFromCenter) * 0.24 + rand() * 0.2);

    strips.push({
      srcOffset: sx0,
      srcSize: sx1 - sx0,
      dstOffset: x0,
      dstSize: x1 - x0,
      dir,
      travel: baseTravel * (0.68 + rand() * 0.62),
      drift: (nx - 0.5) * 65 + (rand() - 0.5) * 20,
      trigger: trig,
      life: Math.min(0.99 - trig, 0.58 + rand() * 0.24),
    });
  }

  return {
    effect: "vertical-fragmentation",
    fromIndex,
    width: w,
    height: h,
    render(ctx, incomingImg, progress) {
      drawSolidBlack(ctx, w, h);
      drawIncomingUnderlay(ctx, incomingImg, w, h, smoothstep(0.06, 0.58, progress));

      for (let i = 0; i < strips.length; i++) {
        const st = strips[i];
        const lt = progress <= st.trigger ? 0 : (progress - st.trigger) / st.life;
        if (lt >= 1) continue;

        const ease = easeInOutCubic(lt);
        const scaleW = 1 - 0.42 * ease;
        const dw = st.dstSize * scaleW + (lt === 0 ? 0.6 : 0);
        const dx = rect.dx + st.dstOffset + st.drift * ease + (st.dstSize - dw) * 0.5;
        const dy = rect.dy + st.dir * st.travel * ease;
        const alpha = lt < 0.15 ? 1 : Math.pow(1 - (lt - 0.15) / 0.85, 1.65);

        ctx.globalAlpha = clamp01(alpha);
        ctx.drawImage(
          src.canvas,
          st.srcOffset,
          0,
          st.srcSize,
          src.ph,
          dx,
          dy,
          dw,
          rect.dh,
        );
      }
      ctx.globalAlpha = 1;
    },
    dispose() {
      src.canvas.width = 0;
      src.canvas.height = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 8. RADIAL DISINTEGRATION (Center-Out Radial Burst of Fragments)             */
/* -------------------------------------------------------------------------- */

interface RadialCell {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  vx: number;
  vy: number;
  rotSpeed: number;
  trigger: number;
  life: number;
}

function createRadialDisintegration(
  img: HTMLImageElement,
  fromIndex: number,
  w: number,
  h: number,
  dpr: number,
  seed: number,
): TransitionInstance | null {
  const rect = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  if (rect.dw < 16 || rect.dh < 16) return null;

  const src = createOutgoingSourceCanvas(img, rect, dpr);
  if (!src) return null;

  const rand = createRng(seed);
  const tier = getDeviceTier();
  const cols = tier === "mobile" ? 10 : 14;
  const rows = tier === "mobile" ? 14 : 20;
  const centerX = rect.dw * 0.5;
  const centerY = rect.dh * 0.48;
  const maxR = Math.hypot(centerX, centerY);

  const cells: RadialCell[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const dx = (c / cols) * rect.dw;
      const dy = (r / rows) * rect.dh;
      const dw = rect.dw / cols;
      const dh = rect.dh / rows;
      const cx = dx + dw * 0.5;
      const cy = dy + dh * 0.5;

      const relX = cx - centerX;
      const relY = cy - centerY;
      const dist = Math.hypot(relX, relY);
      const normDist = dist / Math.max(1, maxR);
      const angle = Math.atan2(relY, relX) + (rand() - 0.5) * 0.16;

      // Center breaks apart first, outer rings follow in a clean radial wave
      const trig = 0.01 + clamp01(normDist * 0.38 + rand() * 0.08);
      const burstSpeed = (165 + normDist * 220 + rand() * 90) * Math.max(0.8, w / 1000);

      cells.push({
        sx: (c / cols) * src.pw,
        sy: (r / rows) * src.ph,
        sw: src.pw / cols,
        sh: src.ph / rows,
        dx,
        dy,
        dw,
        dh,
        vx: Math.cos(angle) * burstSpeed,
        vy: Math.sin(angle) * burstSpeed,
        rotSpeed: (rand() - 0.5) * 1.45,
        trigger: trig,
        life: Math.min(0.99 - trig, 0.54 + rand() * 0.24),
      });
    }
  }

  return {
    effect: "radial-disintegration",
    fromIndex,
    width: w,
    height: h,
    render(ctx, incomingImg, progress) {
      drawSolidBlack(ctx, w, h);
      drawIncomingUnderlay(ctx, incomingImg, w, h, smoothstep(0.06, 0.58, progress));

      for (let i = 0; i < cells.length; i++) {
        const cl = cells[i];
        const lt = progress <= cl.trigger ? 0 : (progress - cl.trigger) / cl.life;
        if (lt >= 1) continue;

        const ease = easeOutQuart(lt);
        const sc = 1 - 0.58 * ease;
        const cx = rect.dx + cl.dx + cl.dw * 0.5 + cl.vx * ease;
        const cy = rect.dy + cl.dy + cl.dh * 0.5 + cl.vy * ease;
        const alpha = lt < 0.12 ? 1 : Math.pow(1 - (lt - 0.12) / 0.88, 1.75);
        const pad = lt === 0 ? 0.6 : 0;

        ctx.save();
        ctx.globalAlpha = clamp01(alpha);
        ctx.translate(cx, cy);
        if (lt > 0) {
          ctx.rotate(cl.rotSpeed * ease);
          ctx.scale(sc, sc);
        }
        ctx.drawImage(
          src.canvas,
          cl.sx,
          cl.sy,
          cl.sw,
          cl.sh,
          -(cl.dw + pad) * 0.5,
          -(cl.dh + pad) * 0.5,
          cl.dw + pad,
          cl.dh + pad,
        );
        ctx.restore();
      }
    },
    dispose() {
      src.canvas.width = 0;
      src.canvas.height = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 9. WAVE DISSOLUTION (Fluid Sinusoidal Silk-Wave Distortion & Vanishing)     */
/* -------------------------------------------------------------------------- */

function createWaveDissolution(
  img: HTMLImageElement,
  fromIndex: number,
  w: number,
  h: number,
  dpr: number,
  seed: number,
): TransitionInstance | null {
  const rect = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  if (rect.dw < 12 || rect.dh < 12) return null;

  const src = createOutgoingSourceCanvas(img, rect, dpr);
  if (!src) return null;

  const rand = createRng(seed);
  const ribbons = getDeviceTier() === "mobile" ? 56 : 84;
  const fromTop = rand() > 0.5;
  const phaseOffset = rand() * Math.PI * 2;
  const waveCycles = 3.2 + rand() * 1.4;
  const maxAmp = Math.min(w * 0.22, rect.dw * 0.34);

  return {
    effect: "wave-dissolution",
    fromIndex,
    width: w,
    height: h,
    render(ctx, incomingImg, progress) {
      drawSolidBlack(ctx, w, h);
      drawIncomingUnderlay(ctx, incomingImg, w, h, smoothstep(0.06, 0.62, progress));

      const sliceDstH = rect.dh / ribbons;
      const sliceSrcH = src.ph / ribbons;

      for (let i = 0; i < ribbons; i++) {
        const ny = i / Math.max(1, ribbons - 1);
        const order = fromTop ? ny : 1 - ny;
        // Progressive wave sweeps gracefully across all ribbons over the slow transition
        const trig = 0.01 + order * 0.42;
        const life = 0.56;
        const lt = progress <= trig ? 0 : (progress - trig) / life;
        if (lt >= 1) continue;

        const ease = easeInOutCubic(lt);
        const waveArg = ny * Math.PI * 2 * waveCycles - progress * Math.PI * 2.4 + phaseOffset;
        const secondaryArg = ny * Math.PI * 4.0 + progress * Math.PI * 1.4;
        const shiftX =
          (Math.sin(waveArg) * 0.72 + Math.cos(secondaryArg) * 0.28) * maxAmp * ease;
        const shiftY = Math.cos(waveArg * 0.7) * 14 * ease;

        const scaleX = 1 + 0.16 * Math.sin(waveArg) * ease;
        const drawW = rect.dw * scaleX;
        const drawH = sliceDstH * (1 - 0.32 * ease) + (lt === 0 ? 0.65 : 0);
        const dx = rect.dx + (rect.dw - drawW) * 0.5 + shiftX;
        const dy = rect.dy + i * sliceDstH + shiftY + (sliceDstH - drawH) * 0.5;
        const alpha = lt < 0.12 ? 1 : Math.pow(1 - (lt - 0.12) / 0.88, 1.55);

        ctx.globalAlpha = clamp01(alpha);
        ctx.drawImage(
          src.canvas,
          0,
          i * sliceSrcH,
          src.pw,
          sliceSrcH,
          dx,
          dy,
          drawW,
          drawH,
        );
      }
      ctx.globalAlpha = 1;
    },
    dispose() {
      src.canvas.width = 0;
      src.canvas.height = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 10. MOSAIC DISSOLVE (Independent Geometric Mosaic Tiles Flip & Fade)        */
/* -------------------------------------------------------------------------- */

interface MosaicTile {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  trigger: number;
  life: number;
  flipHorizontal: boolean;
  driftX: number;
  driftY: number;
}

function createMosaicDissolve(
  img: HTMLImageElement,
  fromIndex: number,
  w: number,
  h: number,
  dpr: number,
  seed: number,
): TransitionInstance | null {
  const rect = computeContainRect(w, h, img.naturalWidth, img.naturalHeight);
  if (rect.dw < 16 || rect.dh < 16) return null;

  const src = createOutgoingSourceCanvas(img, rect, dpr);
  if (!src) return null;

  const rand = createRng(seed);
  const tier = getDeviceTier();
  const cols = tier === "mobile" ? 9 : 12;
  const rows = tier === "mobile" ? 13 : 17;

  // Checkerboard-modulated random start delays so adjacent tiles vanish independently
  const tiles: MosaicTile[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const checkerBias = ((r + c) % 2) * 0.12;
      const trig = 0.01 + clamp01(rand() * 0.44 + checkerBias);
      tiles.push({
        sx: (c / cols) * src.pw,
        sy: (r / rows) * src.ph,
        sw: src.pw / cols,
        sh: src.ph / rows,
        dx: (c / cols) * rect.dw,
        dy: (r / rows) * rect.dh,
        dw: rect.dw / cols,
        dh: rect.dh / rows,
        trigger: trig,
        life: Math.min(0.99 - trig, 0.42 + rand() * 0.22),
        flipHorizontal: rand() > 0.4,
        driftX: (rand() - 0.5) * 14,
        driftY: (rand() - 0.5) * 14,
      });
    }
  }

  return {
    effect: "mosaic-dissolve",
    fromIndex,
    width: w,
    height: h,
    render(ctx, incomingImg, progress) {
      drawSolidBlack(ctx, w, h);
      drawIncomingUnderlay(ctx, incomingImg, w, h, smoothstep(0.06, 0.58, progress));

      for (let i = 0; i < tiles.length; i++) {
        const tl = tiles[i];
        const lt = progress <= tl.trigger ? 0 : (progress - tl.trigger) / tl.life;
        if (lt >= 1) continue;

        const ease = easeInOutCubic(lt);
        const flipFactor = Math.max(0.04, Math.cos(ease * Math.PI * 0.5));
        const shrink = 1 - 0.22 * ease;
        const sxScale = tl.flipHorizontal ? flipFactor * shrink : shrink;
        const syScale = tl.flipHorizontal ? shrink : flipFactor * shrink;
        const alpha = Math.pow(1 - lt, 1.35);
        const pad = lt === 0 ? 0.65 : 0;

        const cx = rect.dx + tl.dx + tl.dw * 0.5 + tl.driftX * ease;
        const cy = rect.dy + tl.dy + tl.dh * 0.5 + tl.driftY * ease;

        ctx.save();
        ctx.globalAlpha = clamp01(alpha);
        ctx.translate(cx, cy);
        if (lt > 0) {
          ctx.scale(sxScale, syScale);
        }
        ctx.drawImage(
          src.canvas,
          tl.sx,
          tl.sy,
          tl.sw,
          tl.sh,
          -(tl.dw + pad) * 0.5,
          -(tl.dh + pad) * 0.5,
          tl.dw + pad,
          tl.dh + pad,
        );
        ctx.restore();
      }
    },
    dispose() {
      src.canvas.width = 0;
      src.canvas.height = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Factory Dispatcher                                                          */
/* -------------------------------------------------------------------------- */

export function createTransitionInstance(
  effect: TransitionEffectId,
  outgoingImg: HTMLImageElement,
  fromIndex: number,
  cssW: number,
  cssH: number,
  dpr: number,
  cycleCount: number,
): TransitionInstance | null {
  if (
    !outgoingImg.complete ||
    outgoingImg.naturalWidth <= 0 ||
    outgoingImg.naturalHeight <= 0 ||
    cssW < 16 ||
    cssH < 16
  ) {
    return null;
  }

  const w = Math.max(1, Math.round(cssW));
  const h = Math.max(1, Math.round(cssH));
  const seed = 7919 * (fromIndex + 1) + 104729 * (cycleCount + 1) + effect.length * 3571;

  switch (effect) {
    case "particle-disintegration":
      return createParticleDisintegration(outgoingImg, fromIndex, w, h, dpr, seed);
    case "pixel-disintegration":
      return createPixelDisintegration(outgoingImg, fromIndex, w, h, dpr, seed);
    case "shatter-vanishing":
      return createShatterVanishing(outgoingImg, fromIndex, w, h, dpr, seed);
    case "directional-dissolution":
      return createDirectionalDissolution(outgoingImg, fromIndex, w, h, dpr, seed);
    case "smoke-dissipation":
      return createSmokeDissipation(outgoingImg, fromIndex, w, h, dpr, seed);
    case "horizontal-fragmentation":
      return createHorizontalFragmentation(outgoingImg, fromIndex, w, h, dpr, seed);
    case "vertical-fragmentation":
      return createVerticalFragmentation(outgoingImg, fromIndex, w, h, dpr, seed);
    case "radial-disintegration":
      return createRadialDisintegration(outgoingImg, fromIndex, w, h, dpr, seed);
    case "wave-dissolution":
      return createWaveDissolution(outgoingImg, fromIndex, w, h, dpr, seed);
    case "mosaic-dissolve":
      return createMosaicDissolve(outgoingImg, fromIndex, w, h, dpr, seed);
  }
}
