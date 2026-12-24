/**
 * SnapSmart smart-selection engine (v2).
 *
 * Upgraded pipeline engineered for both sharp UI/graphics and difficult real
 * photos with blurry boundaries, shallow depth-of-field bokeh, low contrast,
 * isoluminant colour transitions, and multi-tone textured subjects:
 *
 *   1. Fast LUT CIE Lab conversion on an adaptive working grid (<= 900px).
 *   2. Multi-scale 3-channel CIE Lab colour gradient (scales r = 1, 3, 6) with
 *      directional alignment gating:
 *        - detects both isoluminant colour edges and wide blurry transitions
 *        - avoids halo bloating around sharp edges and ignores smooth gradients
 *        - estimates local boundary blur width to tune later stages automatically
 *   3. Bucketed Dijkstra geodesic region growing (Dial's algorithm) replacing
 *      arbitrary DFS stack order: finds the true minimum-energy path and stops
 *      cleanly on blurry gradient ridges while riding smooth backdrop ramps.
 *   4. GrabCut-inspired FG/BG CIE Lab K-means colour model + iterative
 *      edge-aware bilateral MRF relaxation in an adaptive uncertainty band:
 *      splits blurry transitions accurately at the true 50% boundary and cleans
 *      noisy/textured perimeters without swallowing intentional large holes.
 *   5. Adaptive-width closed-form alpha matting + O(N) 3-channel Color Guided
 *      Image Filter (He et al.) to recover smooth, halo-free partial alpha
 *      across both crisp and heavily blurred boundaries.
 *   6. Zero-copy-guide colour-guided upsampling back to native resolution.
 */

import { ctx2d, makeCanvas } from "./image";

const WORK_MAX_DIM = 900;
const WORK_MAX_PIXELS = 900_000;

type Vec3 = [number, number, number];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/* ------------------------------------------------------------ colour space */

/** Precomputed sRGB (0..255) -> linear light LUT (eliminates millions of Math.pow). */
const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  SRGB_TO_LIN[i] = s > 0.04045 ? Math.pow((s + 0.055) / 1.055, 2.4) : s / 12.92;
}

function labF(t: number): number {
  return t > 0.008856451679 ? Math.cbrt(t) : 7.787037037 * t + 16 / 116;
}

interface Work {
  w: number;
  h: number;
  rgb: Uint8ClampedArray;
  L: Float32Array;
  A: Float32Array;
  B: Float32Array;
  scale: number;
}

function toWork(src: HTMLCanvasElement): Work {
  const maxDim = Math.max(src.width, src.height);
  let scale = Math.min(1, WORK_MAX_DIM / maxDim);
  const area = src.width * src.height * scale * scale;
  if (area > WORK_MAX_PIXELS) scale *= Math.sqrt(WORK_MAX_PIXELS / area);

  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  let rgb: Uint8ClampedArray;
  if (w === src.width && h === src.height) {
    rgb = ctx2d(src).getImageData(0, 0, w, h).data;
  } else {
    const c = makeCanvas(w, h);
    const ctx = ctx2d(c);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src, 0, 0, w, h);
    rgb = ctx.getImageData(0, 0, w, h).data;
  }

  const n = w * h;
  const L = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const R = SRGB_TO_LIN[rgb[p]];
    const G = SRGB_TO_LIN[rgb[p + 1]];
    const Bl = SRGB_TO_LIN[rgb[p + 2]];

    const X = (R * 0.4124564 + G * 0.3575761 + Bl * 0.1804375) / 0.95047;
    const Y = R * 0.2126729 + G * 0.7151522 + Bl * 0.072175;
    const Z = (R * 0.0193339 + G * 0.119192 + Bl * 0.9503041) / 1.08883;

    const fx = labF(X);
    const fy = labF(Y);
    const fz = labF(Z);
    L[i] = 116 * fy - 16;
    A[i] = 500 * (fx - fy);
    B[i] = 200 * (fy - fz);
  }
  return { w, h, rgb, L, A, B, scale };
}

/** Perceptual colour distance in CIE Lab (slight chroma boost for isoluminant edges). */
function labDist(w: Work, i: number, j: number): number {
  const dl = w.L[i] - w.L[j];
  const da = w.A[i] - w.A[j];
  const db = w.B[i] - w.B[j];
  return Math.sqrt(dl * dl + 1.35 * (da * da + db * db));
}

function labDistTo(w: Work, i: number, ref: Vec3): number {
  const dl = w.L[i] - ref[0];
  const da = w.A[i] - ref[1];
  const db = w.B[i] - ref[2];
  return Math.sqrt(dl * dl + 1.35 * (da * da + db * db));
}

/** Shading-tolerant distance to a reference colour (discounts pure L shifts). */
function labShadeDistTo(w: Work, i: number, ref: Vec3): number {
  const dl = w.L[i] - ref[0];
  const da = w.A[i] - ref[1];
  const db = w.B[i] - ref[2];
  return Math.sqrt(0.5 * dl * dl + 1.55 * (da * da + db * db));
}

/* ------------------------------------------------------ separable box blur */

/** Exact O(N) separable mean box filter with clamped border padding. */
function boxMean1Ch(
  src: Float32Array,
  dst: Float32Array,
  scratch: Float32Array,
  W: number,
  H: number,
  R: number
): void {
  if (R <= 0) {
    dst.set(src);
    return;
  }
  const inv = 1 / (2 * R + 1);
  // horizontal pass
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let sum = 0;
    for (let x = -R; x <= R; x++) {
      sum += src[row + clamp(x, 0, W - 1)];
    }
    for (let x = 0; x < W; x++) {
      scratch[row + x] = sum * inv;
      const add = x + R + 1 < W ? x + R + 1 : W - 1;
      const rem = x - R >= 0 ? x - R : 0;
      sum += src[row + add] - src[row + rem];
    }
  }
  // vertical pass
  for (let x = 0; x < W; x++) {
    let sum = 0;
    for (let y = -R; y <= R; y++) {
      sum += scratch[clamp(y, 0, H - 1) * W + x];
    }
    for (let y = 0; y < H; y++) {
      dst[y * W + x] = sum * inv;
      const add = y + R + 1 < H ? y + R + 1 : H - 1;
      const rem = y - R >= 0 ? y - R : 0;
      sum += scratch[add * W + x] - scratch[rem * W + x];
    }
  }
}

/* --------------------------------------------------- multi-scale gradients */

interface GradientInfo {
  /** Fine 3-channel Lab gradient (r=1) — razor-sharp localization. */
  fine: Float32Array;
  /** Coarse 3-channel Lab gradient (r=6) — responds strongly to blurry boundaries. */
  coarse: Float32Array;
  /** Scale-gated multi-scale gradient used as the geodesic edge barrier. */
  multi: Float32Array;
}

/**
 * Multi-scale 3-channel CIE Lab gradient with slope + directional-alignment
 * gating.
 *
 * Why this solves blurry edges without breaking sharp ones or smooth gradients:
 *   - On a flat interior 4px from a sharp edge: fine gradient is ~0, so coarse
 *     terms are gated off -> zero halo / no early stopping.
 *   - On a sharp edge (or isoluminant colour edge): fine 3-channel Lab gradient
 *     is large -> exact 1px boundary.
 *   - On a blurry / bokeh edge: fine and coarse gradients point in the same
 *     direction (cos > 0.35), so the coarse response amplifies the full colour
 *     jump across the blur width right at the boundary centre.
 *   - On a smooth backdrop gradient: both fine and coarse spans are tiny.
 */
function computeGradients(w: Work): GradientInfo {
  const { w: W, h: H, L, A, B } = w;
  const n = W * H;
  const scratch = new Float32Array(n);

  const L1 = new Float32Array(n);
  const A1 = new Float32Array(n);
  const B1 = new Float32Array(n);
  boxMean1Ch(L, L1, scratch, W, H, 1);
  boxMean1Ch(A, A1, scratch, W, H, 1);
  boxMean1Ch(B, B1, scratch, W, H, 1);

  const L2 = new Float32Array(n);
  const A2 = new Float32Array(n);
  const B2 = new Float32Array(n);
  boxMean1Ch(L, L2, scratch, W, H, 3);
  boxMean1Ch(A, A2, scratch, W, H, 3);
  boxMean1Ch(B, B2, scratch, W, H, 3);

  const L3 = new Float32Array(n);
  const A3 = new Float32Array(n);
  const B3 = new Float32Array(n);
  boxMean1Ch(L, L3, scratch, W, H, 6);
  boxMean1Ch(A, A3, scratch, W, H, 6);
  boxMean1Ch(B, B3, scratch, W, H, 6);

  const fine = new Float32Array(n);
  const coarse = new Float32Array(n);
  const multi = new Float32Array(n);

  const cw = 1.45; // chroma weight for isoluminant colour edges

  for (let y = 0; y < H; y++) {
    const row = y * W;
    const ym1 = (y > 0 ? y - 1 : 0) * W;
    const yp1 = (y < H - 1 ? y + 1 : H - 1) * W;
    const ym2 = (y >= 3 ? y - 3 : 0) * W;
    const yp2 = (y + 3 < H ? y + 3 : H - 1) * W;
    const ym3 = (y >= 6 ? y - 6 : 0) * W;
    const yp3 = (y + 6 < H ? y + 6 : H - 1) * W;

    for (let x = 0; x < W; x++) {
      const i = row + x;

      // scale 1 (fine, stride 1)
      const xm1 = x > 0 ? x - 1 : 0;
      const xp1 = x < W - 1 ? x + 1 : W - 1;
      const dxL1 = L1[row + xp1] - L1[row + xm1];
      const dyL1 = L1[yp1 + x] - L1[ym1 + x];
      const dxA1 = A1[row + xp1] - A1[row + xm1];
      const dyA1 = A1[yp1 + x] - A1[ym1 + x];
      const dxB1 = B1[row + xp1] - B1[row + xm1];
      const dyB1 = B1[yp1 + x] - B1[ym1 + x];
      const g1 = Math.sqrt(
        dxL1 * dxL1 + dyL1 * dyL1 + cw * (dxA1 * dxA1 + dyA1 * dyA1 + dxB1 * dxB1 + dyB1 * dyB1)
      );
      fine[i] = g1;

      // scale 2 (medium, stride 3)
      const xm2 = x >= 3 ? x - 3 : 0;
      const xp2 = x + 3 < W ? x + 3 : W - 1;
      const dxL2 = L2[row + xp2] - L2[row + xm2];
      const dyL2 = L2[yp2 + x] - L2[ym2 + x];
      const dxA2 = A2[row + xp2] - A2[row + xm2];
      const dyA2 = A2[yp2 + x] - A2[ym2 + x];
      const dxB2 = B2[row + xp2] - B2[row + xm2];
      const dyB2 = B2[yp2 + x] - B2[ym2 + x];
      const g2 = Math.sqrt(
        dxL2 * dxL2 + dyL2 * dyL2 + cw * (dxA2 * dxA2 + dyA2 * dyA2 + dxB2 * dxB2 + dyB2 * dyB2)
      );

      // scale 3 (coarse, stride 6)
      const xm3 = x >= 6 ? x - 6 : 0;
      const xp3 = x + 6 < W ? x + 6 : W - 1;
      const dxL3 = L3[row + xp3] - L3[row + xm3];
      const dyL3 = L3[yp3 + x] - L3[ym3 + x];
      const dxA3 = A3[row + xp3] - A3[row + xm3];
      const dyA3 = A3[yp3 + x] - A3[ym3 + x];
      const dxB3 = B3[row + xp3] - B3[row + xm3];
      const dyB3 = B3[yp3 + x] - B3[ym3 + x];
      const g3 = Math.sqrt(
        dxL3 * dxL3 + dyL3 * dyL3 + cw * (dxA3 * dxA3 + dyA3 * dyA3 + dxB3 * dxB3 + dyB3 * dyB3)
      );
      coarse[i] = g3;

      // Gate coarse responses by local slope presence & directional agreement
      // so sharp edges stay 1px crisp and fine textures do not create walls.
      let m = g1;
      if (g1 > 0.35) {
        const slopeGate = g1 >= 1.1 ? 1 : (g1 - 0.35) / 0.75;
        if (g2 > g1) {
          const dot12 =
            dxL1 * dxL2 +
            dyL1 * dyL2 +
            cw * (dxA1 * dxA2 + dyA1 * dyA2 + dxB1 * dxB2 + dyB1 * dyB2);
          const cos12 = dot12 / (g1 * g2 + 1e-6);
          if (cos12 > 0.35) {
            const align = Math.min(1, (cos12 - 0.35) / 0.45);
            const v2 = g1 + (g2 * 0.92 - g1) * slopeGate * align;
            if (v2 > m) m = v2;
          }
        }
        if (g3 > g1) {
          const dot13 =
            dxL1 * dxL3 +
            dyL1 * dyL3 +
            cw * (dxA1 * dxA3 + dyA1 * dyA3 + dxB1 * dxB3 + dyB1 * dyB3);
          const cos13 = dot13 / (g1 * g3 + 1e-6);
          if (cos13 > 0.35) {
            const align = Math.min(1, (cos13 - 0.35) / 0.45);
            const v3 = g1 + (g3 * 0.85 - g1) * slopeGate * align;
            if (v3 > m) m = v3;
          }
        }
      }
      multi[i] = m;
    }
  }

  return { fine, coarse, multi };
}

/** Value at the given quantile of a sampled histogram of `src`. */
function percentile(src: Float32Array, q: number): number {
  const BINS = 256;
  let max = 0;
  for (let i = 0; i < src.length; i++) if (src[i] > max) max = src[i];
  if (max <= 0) return 0;
  const hist = new Uint32Array(BINS);
  const k = (BINS - 1) / max;
  for (let i = 0; i < src.length; i++) hist[(src[i] * k) | 0]++;
  const target = src.length * q;
  let acc = 0;
  for (let b = 0; b < BINS; b++) {
    acc += hist[b];
    if (acc >= target) return (b / (BINS - 1)) * max;
  }
  return max;
}

/** Quantile of `src` inside a rectangular region around the user's click. */
function percentileRoi(
  src: Float32Array,
  W: number,
  H: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  q: number
): number {
  const x0 = Math.max(0, cx - rx);
  const y0 = Math.max(0, cy - ry);
  const x1 = Math.min(W - 1, cx + rx);
  const y1 = Math.min(H - 1, cy + ry);
  const BINS = 256;
  let max = 0;
  let total = 0;
  for (let y = y0; y <= y1; y++) {
    const row = y * W;
    for (let x = x0; x <= x1; x++) {
      const v = src[row + x];
      if (v > max) max = v;
      total++;
    }
  }
  if (max <= 0 || total === 0) return 0;
  const hist = new Uint32Array(BINS);
  const k = (BINS - 1) / max;
  for (let y = y0; y <= y1; y++) {
    const row = y * W;
    for (let x = x0; x <= x1; x++) {
      hist[(src[row + x] * k) | 0]++;
    }
  }
  const target = total * q;
  let acc = 0;
  for (let b = 0; b < BINS; b++) {
    acc += hist[b];
    if (acc >= target) return (b / (BINS - 1)) * max;
  }
  return max;
}

/* ------------------------------------------- bucketed Dijkstra geodesic */

interface GeodesicParams {
  localTol: number;
  edgeTight: number;
  edgeLoose: number;
  driftTol: number;
  seedLab: Vec3;
  seedFreeRadius: number;
}

/**
 * Dial's bucketed Dijkstra geodesic region growing.
 *
 * Unlike a DFS stack, pixels are expanded strictly in order of minimum
 * accumulated path cost, so:
 *   - smooth gradients and shaded surfaces are traversed uniformly;
 *   - blurry edges (where single-pixel steps are small, but multi-scale
 *     gradient is sustained over 5-15px) accumulate a steep barrier cost and
 *     halt the front right on the boundary ridge.
 */
function geodesicGrow(
  w: Work,
  grad: Float32Array,
  seeds: number[],
  p: GeodesicParams,
  phase: "core" | "relax"
): Uint8Array {
  const { w: W, h: H } = w;
  const n = W * H;
  const mask = new Uint8Array(n);
  const dist = new Float32Array(n);
  dist.fill(1e9);

  const localTol = phase === "core" ? p.localTol * 0.68 : p.localTol;
  const maxCost = phase === "core" ? p.driftTol * 0.65 : p.driftTol;
  const edgeWall = phase === "core" ? p.edgeTight : p.edgeLoose;
  const edgeSoft = edgeWall * 0.62;
  // Tiny per-pixel texture/shading ripples below `stepFloor` do not drain the
  // geodesic budget, so a 3D-shaded or lightly textured subject stays whole
  // from highlight to shadow while real edges (sharp or blurry) still block.
  const stepFloor = 0.75 + localTol * 0.08;

  const NUM_BUCKETS = 1024;
  const buckets: number[][] = Array.from({ length: NUM_BUCKETS }, () => []);
  const toBucket = (c: number) =>
    clamp(((c / maxCost) * (NUM_BUCKETS - 1)) | 0, 0, NUM_BUCKETS - 1);

  for (const s of seeds) {
    if (dist[s] === 0) continue;
    dist[s] = 0;
    buckets[0].push(s);
  }

  let curB = 0;
  while (curB < NUM_BUCKETS) {
    const bucket = buckets[curB];
    if (!bucket.length) {
      curB++;
      continue;
    }
    const i = bucket.pop()!;
    const di = dist[i];
    if (mask[i]) continue;
    mask[i] = 1;

    const x = i % W;
    const y = (i / W) | 0;

    for (let dir = 0; dir < 4; dir++) {
      let j: number;
      if (dir === 0) {
        if (x === 0) continue;
        j = i - 1;
      } else if (dir === 1) {
        if (x === W - 1) continue;
        j = i + 1;
      } else if (dir === 2) {
        if (y === 0) continue;
        j = i - W;
      } else {
        if (y === H - 1) continue;
        j = i + W;
      }
      if (mask[j]) continue;

      const dl = w.L[i] - w.L[j];
      const da = w.A[i] - w.A[j];
      const db = w.B[i] - w.B[j];
      const step = Math.sqrt(dl * dl + 1.35 * (da * da + db * db));
      if (step > localTol) continue;

      const gj = grad[j];
      // Strong sharp or multi-scale edge wall
      if (gj > edgeWall && step > localTol * 0.25) continue;

      // Smooth quadratic barrier across blurry edge ridges
      let edgeCost = 0;
      if (gj > edgeSoft) {
        const excess = (gj - edgeSoft) / Math.max(2, edgeWall - edgeSoft);
        edgeCost = excess * excess * (localTol * 0.58);
      }

      // Shading-tolerant step accumulation: discount gentle pure-L curvature
      // and micro-grain inside a 3D object while keeping chroma jumps full.
      const shadeStep = Math.sqrt(0.64 * dl * dl + 1.55 * (da * da + db * db));
      const stepCost = shadeStep > stepFloor ? shadeStep - stepFloor : shadeStep * 0.15;

      // Mild global drift guard on edge slopes so wide blurs cannot drift into
      // an unrelated colour family, while 3D shading of the same hue passes.
      let anchorCost = 0;
      if (gj > edgeSoft * 0.85) {
        const fromSeed = labShadeDistTo(w, j, p.seedLab);
        if (fromSeed > p.seedFreeRadius) {
          anchorCost = (fromSeed - p.seedFreeRadius) * 0.14;
        }
      }

      const nd = di + stepCost + edgeCost + anchorCost;
      if (nd > maxCost || nd >= dist[j]) continue;

      dist[j] = nd;
      const nb = toBucket(nd);
      buckets[nb].push(j);
      if (nb < curB) curB = nb;
    }
  }

  return mask;
}

/* ------------------------------------------------------------- morphology */

function dilate(mask: Uint8Array, W: number, H: number, r: number): Uint8Array {
  let cur = mask;
  for (let pass = 0; pass < r; pass++) {
    const next = new Uint8Array(cur.length);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const i = row + x;
        if (
          cur[i] ||
          (x > 0 && cur[i - 1]) ||
          (x < W - 1 && cur[i + 1]) ||
          (y > 0 && cur[i - W]) ||
          (y < H - 1 && cur[i + W])
        ) {
          next[i] = 1;
        }
      }
    }
    cur = next;
  }
  return cur;
}

function erode(mask: Uint8Array, W: number, H: number, r: number): Uint8Array {
  let cur = mask;
  for (let pass = 0; pass < r; pass++) {
    const next = new Uint8Array(cur.length);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const i = row + x;
        if (!cur[i]) continue;
        next[i] =
          x > 0 &&
          x < W - 1 &&
          y > 0 &&
          y < H - 1 &&
          cur[i - 1] &&
          cur[i + 1] &&
          cur[i - W] &&
          cur[i + W]
            ? 1
            : 0;
      }
    }
    cur = next;
  }
  return cur;
}

function outsideRegion(mask: Uint8Array, W: number, H: number): Uint8Array {
  const outside = new Uint8Array(mask.length);
  const stack: number[] = [];
  const push = (i: number) => {
    if (!outside[i] && !mask[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < W; x++) {
    push(x);
    push((H - 1) * W + x);
  }
  for (let y = 0; y < H; y++) {
    push(y * W);
    push(y * W + W - 1);
  }
  if (stack.length === 0 && W > 2 && H > 2) {
    for (let x = 0; x < W; x++) {
      push(W + x);
      push((H - 2) * W + x);
    }
    for (let y = 0; y < H; y++) {
      push(y * W + 1);
      push(y * W + W - 2);
    }
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W;
    const y = (i / W) | 0;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (y > 0) push(i - W);
    if (y < H - 1) push(i + W);
  }
  return outside;
}

function keepsSubject(mask: Uint8Array, W: number, H: number): boolean {
  let ones = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) ones++;
  const coverage = ones / mask.length;

  if (coverage > 0.985) return true;
  if (coverage < 0.004) return true;
  if (coverage < 0.42) return true;

  const outside = outsideRegion(mask, W, H);
  let enclosed = 0;
  for (let i = 0; i < mask.length; i++) if (!mask[i] && !outside[i]) enclosed++;
  const enclosedRatio = enclosed / mask.length;

  if (enclosedRatio > 0.02) return false;
  return true;
}

function fillSmallHoles(
  mask: Uint8Array,
  W: number,
  H: number,
  maxHoleRatio: number,
  keepSubject = true
): Uint8Array {
  if (!keepSubject) return mask.slice();
  const out = mask.slice();
  const outside = outsideRegion(mask, W, H);

  const visited = new Uint8Array(mask.length);
  const stack: number[] = [];
  let subject = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) subject++;
  const limit = Math.max(24, subject * maxHoleRatio);

  for (let start = 0; start < mask.length; start++) {
    if (visited[start] || outside[start] || mask[start]) continue;
    const comp: number[] = [];
    visited[start] = 1;
    stack.push(start);
    let touchesBorder = false;
    while (stack.length) {
      const i = stack.pop()!;
      comp.push(i);
      const x = i % W;
      const y = (i / W) | 0;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) touchesBorder = true;
      if (x > 0 && !visited[i - 1] && !outside[i - 1] && !mask[i - 1]) {
        visited[i - 1] = 1;
        stack.push(i - 1);
      }
      if (x < W - 1 && !visited[i + 1] && !outside[i + 1] && !mask[i + 1]) {
        visited[i + 1] = 1;
        stack.push(i + 1);
      }
      if (y > 0 && !visited[i - W] && !outside[i - W] && !mask[i - W]) {
        visited[i - W] = 1;
        stack.push(i - W);
      }
      if (y < H - 1 && !visited[i + W] && !outside[i + W] && !mask[i + W]) {
        visited[i + W] = 1;
        stack.push(i + W);
      }
    }
    if (!touchesBorder && comp.length <= limit) {
      for (const i of comp) out[i] = 1;
    }
  }
  return out;
}

function dropSpecks(mask: Uint8Array, W: number, H: number, minRatio: number): Uint8Array {
  return filterComponents(mask, W, H, minRatio, false, -1);
}

function keepLargestOnly(mask: Uint8Array, W: number, H: number): Uint8Array {
  return filterComponents(mask, W, H, 1, true, -1);
}

function keepSeedComponent(mask: Uint8Array, W: number, H: number, seedIdx: number): Uint8Array {
  if (!mask[seedIdx]) return keepLargestOnly(mask, W, H);
  return filterComponents(mask, W, H, 0.08, false, seedIdx);
}

function filterComponents(
  mask: Uint8Array,
  W: number,
  H: number,
  minRatio: number,
  largestOnly: boolean,
  requiredSeed: number
): Uint8Array {
  const out = new Uint8Array(mask.length);
  const visited = new Uint8Array(mask.length);
  const comps: number[][] = [];
  const stack: number[] = [];

  for (let start = 0; start < mask.length; start++) {
    if (visited[start] || !mask[start]) continue;
    const comp: number[] = [];
    visited[start] = 1;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      comp.push(i);
      const x = i % W;
      const y = (i / W) | 0;
      if (x > 0 && !visited[i - 1] && mask[i - 1]) {
        visited[i - 1] = 1;
        stack.push(i - 1);
      }
      if (x < W - 1 && !visited[i + 1] && mask[i + 1]) {
        visited[i + 1] = 1;
        stack.push(i + 1);
      }
      if (y > 0 && !visited[i - W] && mask[i - W]) {
        visited[i - W] = 1;
        stack.push(i - W);
      }
      if (y < H - 1 && !visited[i + W] && mask[i + W]) {
        visited[i + W] = 1;
        stack.push(i + W);
      }
    }
    comps.push(comp);
  }
  if (!comps.length) return out;

  if (requiredSeed >= 0) {
    // Keep the component containing the user's seed click.
    for (const c of comps) {
      if (c.includes(requiredSeed)) {
        for (const i of c) out[i] = 1;
        return out;
      }
    }
  }

  let largest = 0;
  for (const c of comps) if (c.length > largest) largest = c.length;
  const minSize = largestOnly ? largest : Math.max(16, largest * minRatio);

  for (const c of comps) {
    if (c.length < minSize) continue;
    for (const i of c) out[i] = 1;
  }
  return out;
}

function trimSparseTendrils(mask: Uint8Array, W: number, H: number): Uint8Array {
  let cur = mask;
  const keepFrac = 0.18;

  for (let pass = 0; pass < 3; pass++) {
    const rowOnes = new Uint32Array(H);
    const colOnes = new Uint32Array(W);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        if (cur[row + x]) {
          rowOnes[y]++;
          colOnes[x]++;
        }
      }
    }
    let maxRow = 0;
    let maxCol = 0;
    for (let y = 0; y < H; y++) if (rowOnes[y] > maxRow) maxRow = rowOnes[y];
    for (let x = 0; x < W; x++) if (colOnes[x] > maxCol) maxCol = colOnes[x];
    if (maxRow === 0 || maxCol === 0) return cur;

    const rowCut = Math.max(2, maxRow * keepFrac);
    const colCut = Math.max(2, maxCol * keepFrac);
    let changed = false;
    const out = cur.slice();
    for (let y = 0; y < H; y++) {
      if (rowOnes[y] >= rowCut) continue;
      const row = y * W;
      for (let x = 0; x < W; x++) {
        if (out[row + x]) {
          out[row + x] = 0;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (colOnes[x] >= colCut) continue;
      for (let y = 0; y < H; y++) {
        const i = y * W + x;
        if (out[i]) {
          out[i] = 0;
          changed = true;
        }
      }
    }
    if (!changed) return out;
    cur = keepLargestOnly(out, W, H);
  }
  return cur;
}

/* ------------------------------------------- FG/BG colour model + MRF */

interface LabCluster {
  L: number;
  A: number;
  B: number;
  invVarL: number;
  invVarA: number;
  invVarB: number;
}

function fitLabClusters(samples: Vec3[], K: number): LabCluster[] {
  if (!samples.length) return [];
  const kUse = Math.min(K, samples.length);
  const centers: Vec3[] = [];
  for (let k = 0; k < kUse; k++) {
    const idx = Math.min(samples.length - 1, Math.floor(((k + 0.5) * samples.length) / kUse));
    const s = samples[idx];
    centers.push([s[0], s[1], s[2]]);
  }

  const assign = new Int32Array(samples.length);
  for (let iter = 0; iter < 8; iter++) {
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      let best = 0;
      let bestD = Infinity;
      for (let k = 0; k < kUse; k++) {
        const c = centers[k];
        const dl = s[0] - c[0];
        const da = s[1] - c[1];
        const db = s[2] - c[2];
        const d = dl * dl + 1.35 * (da * da + db * db);
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
      assign[i] = best;
    }

    const sumL = new Float64Array(kUse);
    const sumA = new Float64Array(kUse);
    const sumB = new Float64Array(kUse);
    const cnt = new Int32Array(kUse);
    for (let i = 0; i < samples.length; i++) {
      const a = assign[i];
      sumL[a] += samples[i][0];
      sumA[a] += samples[i][1];
      sumB[a] += samples[i][2];
      cnt[a]++;
    }
    for (let k = 0; k < kUse; k++) {
      if (cnt[k] > 0) {
        centers[k] = [sumL[k] / cnt[k], sumA[k] / cnt[k], sumB[k] / cnt[k]];
      }
    }
  }

  const varL = new Float64Array(kUse);
  const varA = new Float64Array(kUse);
  const varB = new Float64Array(kUse);
  const cnt = new Int32Array(kUse);
  for (let i = 0; i < samples.length; i++) {
    const a = assign[i];
    const c = centers[a];
    const dl = samples[i][0] - c[0];
    const da = samples[i][1] - c[1];
    const db = samples[i][2] - c[2];
    varL[a] += dl * dl;
    varA[a] += da * da;
    varB[a] += db * db;
    cnt[a]++;
  }

  const MIN_VAR = 28.0; // prevents overconfident singular clusters on flat colours
  const out: LabCluster[] = [];
  for (let k = 0; k < kUse; k++) {
    if (cnt[k] < 3) continue;
    const vl = Math.max(MIN_VAR, varL[k] / cnt[k]);
    const va = Math.max(MIN_VAR, varA[k] / cnt[k]);
    const vb = Math.max(MIN_VAR, varB[k] / cnt[k]);
    out.push({
      L: centers[k][0],
      A: centers[k][1],
      B: centers[k][2],
      invVarL: 0.5 / vl,
      invVarA: 0.5 / va,
      invVarB: 0.5 / vb,
    });
  }
  if (!out.length && samples.length) {
    const c = centers[0];
    out.push({
      L: c[0],
      A: c[1],
      B: c[2],
      invVarL: 0.5 / MIN_VAR,
      invVarA: 0.5 / MIN_VAR,
      invVarB: 0.5 / MIN_VAR,
    });
  }
  return out;
}

function minClusterEnergy(w: Work, i: number, clusters: LabCluster[]): number {
  const L = w.L[i];
  const A = w.A[i];
  const B = w.B[i];
  let best = Infinity;
  for (let k = 0; k < clusters.length; k++) {
    const c = clusters[k];
    const dl = L - c.L;
    const da = A - c.A;
    const db = B - c.B;
    const e = dl * dl * c.invVarL + 1.35 * (da * da * c.invVarA + db * db * c.invVarB);
    if (e < best) best = e;
  }
  return best;
}

/**
 * Estimate how blurry the current mask perimeter is (0 = crisp sharp edge,
 * 1 = heavily blurred / bokeh transition).
 */
function measureBoundaryBlur(mask: Uint8Array, g: GradientInfo, W: number, H: number): number {
  let ratioSum = 0;
  let count = 0;
  for (let y = 1; y < H - 1; y++) {
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const i = row + x;
      if (!mask[i]) continue;
      if (!mask[i - 1] || !mask[i + 1] || !mask[i - W] || !mask[i + W]) {
        const gf = g.fine[i];
        const gc = g.coarse[i];
        if (gc > 2.5) {
          ratioSum += gc / (gf + 0.8);
          count++;
        }
      }
    }
  }
  if (count < 8) return 0;
  const meanRatio = ratioSum / count;
  // Crisp step edge: meanRatio ~ 0.9 - 1.35 -> 0
  // Moderately blurry (sigma ~ 3-4px): meanRatio ~ 2.0 - 2.8 -> 0.4 - 0.7
  // Heavily blurry (sigma >= 6px): meanRatio >= 3.5 -> 1.0
  return clamp((meanRatio - 1.45) / 2.1, 0, 1);
}

/**
 * GrabCut-inspired iterative refinement inside an adaptive uncertainty band
 * around the initial mask boundary.
 *
 * Returns both the refined binary mask and the soft posterior probability map
 * (which feeds into low-contrast alpha matting).
 */
function refineMaskWithColorModel(
  w: Work,
  initMask: Uint8Array,
  g: GradientInfo,
  blurLevel: number,
  anchorSeed: number
): { mask: Uint8Array; prob: Float32Array } {
  const { w: W, h: H } = w;
  const n = W * H;
  let mask: Uint8Array = initMask.slice();
  const prob = new Float32Array(n);
  for (let i = 0; i < n; i++) prob[i] = mask[i] ? 1 : 0;

  // Measure mask bbox to scale the active band safely for small subjects.
  let minX = W,
    minY = H,
    maxX = -1,
    maxY = -1,
    fgCount = 0;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      if (mask[row + x]) {
        fgCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (fgCount < 32 || maxX <= minX || maxY <= minY) {
    return { mask, prob };
  }

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const maxSafeBand = Math.max(2, Math.floor(Math.min(bw, bh) / 7));
  // Sharp edges use a tight band (2-3px); blurry edges widen up to 10px so
  // the colour model can locate the true 50% boundary across the whole blur.
  const bandR = clamp(Math.round(2 + blurLevel * 8), 2, Math.min(10, maxSafeBand));
  const outerPasses = blurLevel > 0.28 ? 2 : 1;

  // Local background sampling box: stays around the subject so the BG clusters
  // model the actual surrounding background instead of unrelated faraway UI.
  const padX = Math.max(24, Math.round(bw * 0.45));
  const padY = Math.max(24, Math.round(bh * 0.45));
  const bgX0 = Math.max(0, minX - padX);
  const bgY0 = Math.max(0, minY - padY);
  const bgX1 = Math.min(W - 1, maxX + padX);
  const bgY1 = Math.min(H - 1, maxY + padY);

  for (let pass = 0; pass < outerPasses; pass++) {
    const eroded = erode(mask, W, H, Math.max(2, Math.min(bandR, 5)));
    const dilated = dilate(mask, W, H, bandR);
    // Keep a small outer safety ring out of the BG sample pool so a slightly
    // under-segmented blurry rim never contaminates the background clusters.
    const bgGuard = blurLevel > 0.2 ? dilate(dilated, W, H, 3) : dilated;

    // Build active boundary band + definite FG/BG sample pools
    const band = new Uint8Array(n);
    const bandIdx: number[] = [];
    const fgPool: number[] = [];
    const bgPool: number[] = [];

    for (let y = bgY0; y <= bgY1; y++) {
      const row = y * W;
      for (let x = bgX0; x <= bgX1; x++) {
        const i = row + x;
        if (dilated[i] && !eroded[i]) {
          band[i] = 1;
          bandIdx.push(i);
        } else if (eroded[i]) {
          fgPool.push(i);
        } else if (!bgGuard[i]) {
          bgPool.push(i);
        }
      }
    }

    // Fallback if subject is very thin and erosion removed all pixels
    if (fgPool.length < 24) {
      for (let y = minY; y <= maxY; y++) {
        const row = y * W;
        for (let x = minX; x <= maxX; x++) {
          if (mask[row + x]) fgPool.push(row + x);
        }
      }
    }
    if (fgPool.length < 16 || bgPool.length < 16 || !bandIdx.length) {
      break;
    }

    // Deterministic subsampling (<= 1600 points each) keeps K-means under 1ms
    const samplePool = (pool: number[], maxSamples: number): Vec3[] => {
      const step = Math.max(1, Math.floor(pool.length / maxSamples));
      const out: Vec3[] = [];
      for (let k = 0; k < pool.length; k += step) {
        const idx = pool[k];
        out.push([w.L[idx], w.A[idx], w.B[idx]]);
      }
      return out;
    };

    const fgClusters = fitLabClusters(samplePool(fgPool, 1600), 5);
    const bgClusters = fitLabClusters(samplePool(bgPool, 1600), 5);
    if (!fgClusters.length || !bgClusters.length) break;

    // Reset definite interior/exterior probabilities
    for (let i = 0; i < n; i++) {
      if (!band[i]) prob[i] = mask[i] ? 1 : 0;
    }

    // Compute per-pixel data probability in the active band
    const dataProb = new Float32Array(bandIdx.length);
    for (let bi = 0; bi < bandIdx.length; bi++) {
      const i = bandIdx[bi];
      const ef = minClusterEnergy(w, i, fgClusters);
      const eb = minClusterEnergy(w, i, bgClusters);
      const diff = eb - ef; // positive -> looks like FG
      // Mild tie-breaker towards initial geodesic mask when FG and BG energies
      // are nearly equal (ambiguous flat patches).
      const priorBias = (mask[i] ? 0.16 : -0.16) * (1 - 0.55 * blurLevel);
      const p = 1 / (1 + Math.exp(-(diff * 0.65 + priorBias)));
      dataProb[bi] = p;
      prob[i] = p;
    }

    // Adaptive pairwise colour scale beta for edge-preserving MRF smoothing
    const beta = 2 * (11 + blurLevel * 8) * (11 + blurLevel * 8);
    const invBeta = 1 / beta;
    const nextVals = new Float32Array(bandIdx.length);

    // 4 passes of 8-connected bilateral MRF relaxation
    const dataWeight = blurLevel > 0.3 ? 0.42 : 0.52;
    const smoothWeight = 1 - dataWeight;

    for (let iter = 0; iter < 4; iter++) {
      for (let bi = 0; bi < bandIdx.length; bi++) {
        const i = bandIdx[bi];
        const x = i % W;
        const y = (i / W) | 0;
        const Li = w.L[i];
        const Ai = w.A[i];
        const Bi = w.B[i];

        let sw = 0;
        let sp = 0;

        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= H) continue;
          const rOff = yy * W;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const xx = x + dx;
            if (xx < 0 || xx >= W) continue;
            const j = rOff + xx;
            const dl = w.L[j] - Li;
            const da = w.A[j] - Ai;
            const db = w.B[j] - Bi;
            const d2 = dl * dl + 1.35 * (da * da + db * db);
            const spatial = dx !== 0 && dy !== 0 ? 0.707 : 1.0;
            const ww = spatial * Math.exp(-d2 * invBeta);
            sw += ww;
            sp += ww * prob[j];
          }
        }

        const neigh = sw > 1e-6 ? sp / sw : dataProb[bi];
        nextVals[bi] = dataWeight * dataProb[bi] + smoothWeight * neigh;
      }
      for (let bi = 0; bi < bandIdx.length; bi++) {
        prob[bandIdx[bi]] = nextVals[bi];
      }
    }

    // Update mask inside the active band
    const updated = mask.slice();
    for (let bi = 0; bi < bandIdx.length; bi++) {
      const i = bandIdx[bi];
      updated[i] = prob[i] >= 0.5 ? 1 : 0;
    }

    // Keep topological integrity (anchored to seed if direct subject click, or
    // largest component if backdrop-inverted).
    mask =
      anchorSeed >= 0 && updated[anchorSeed]
        ? keepSeedComponent(updated, W, H, anchorSeed)
        : keepLargestOnly(updated, W, H);
  }

  return { mask, prob };
}

/* ------------------------------------------- alpha recovery & guided filter */

/**
 * Adaptive-width closed-form alpha matting inside the boundary band.
 *
 * For sharp edges the band is narrow (1px); for blurry / bokeh edges the band
 * widens automatically so the full soft transition gets real partial alpha
 * instead of a harsh 1px cut.
 */
function matteBand(
  w: Work,
  mask: Uint8Array,
  prob: Float32Array | null,
  bandHalf: number,
  sampleRadius: number
): { alpha: Float32Array; band: Uint8Array } {
  const { w: W, h: H, rgb } = w;
  const n = W * H;
  const alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) alpha[i] = mask[i] ? 1 : 0;

  // Build boundary band of half-width `bandHalf`
  const outer = dilate(mask, W, H, bandHalf);
  const inner = erode(mask, W, H, bandHalf);
  const band = new Uint8Array(n);
  let hasBand = false;
  for (let i = 0; i < n; i++) {
    if (outer[i] && !inner[i]) {
      band[i] = 1;
      hasBand = true;
    }
  }
  if (!hasBand) return { alpha, band };

  const R = sampleRadius;
  const accFg = new Float32Array(n * 4);
  const accBg = new Float32Array(n * 4);
  const fgSum = new Float32Array(n * 4);
  const bgSum = new Float32Array(n * 4);
  const scratch = new Float32Array(n * 4);

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const inside = mask[i] && !band[i];
    const outside = !mask[i] && !band[i];
    if (inside) {
      accFg[p] = rgb[p];
      accFg[p + 1] = rgb[p + 1];
      accFg[p + 2] = rgb[p + 2];
      accFg[p + 3] = 1;
    } else if (outside) {
      accBg[p] = rgb[p];
      accBg[p + 1] = rgb[p + 1];
      accBg[p + 2] = rgb[p + 2];
      accBg[p + 3] = 1;
    }
  }

  const boxSum4 = (src: Float32Array, dst: Float32Array) => {
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let x = -R; x <= R; x++) sum += src[(row + clamp(x, 0, W - 1)) * 4 + c];
        for (let x = 0; x < W; x++) {
          scratch[(row + x) * 4 + c] = sum;
          const add = x + R + 1 < W ? x + R + 1 : W - 1;
          const rem = x - R >= 0 ? x - R : 0;
          sum += src[(row + add) * 4 + c] - src[(row + rem) * 4 + c];
        }
      }
    }
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let y = -R; y <= R; y++) sum += scratch[(clamp(y, 0, H - 1) * W + x) * 4 + c];
        for (let y = 0; y < H; y++) {
          dst[(y * W + x) * 4 + c] = sum;
          const add = y + R + 1 < H ? y + R + 1 : H - 1;
          const rem = y - R >= 0 ? y - R : 0;
          sum += scratch[(add * W + x) * 4 + c] - scratch[(rem * W + x) * 4 + c];
        }
      }
    }
  };

  boxSum4(accFg, fgSum);
  boxSum4(accBg, bgSum);

  for (let i = 0; i < n; i++) {
    if (!band[i]) continue;
    const p = i * 4;
    const nf = fgSum[p + 3];
    const nb = bgSum[p + 3];
    if (nf < 1 || nb < 1) {
      if (prob) alpha[i] = prob[i];
      continue;
    }

    const fr = fgSum[p] / nf;
    const fgG = fgSum[p + 1] / nf;
    const fb = fgSum[p + 2] / nf;
    const br = bgSum[p] / nb;
    const bgG = bgSum[p + 1] / nb;
    const bb = bgSum[p + 2] / nb;

    const dr = fr - br;
    const dg = fgG - bgG;
    const db = fb - bb;
    const denom = dr * dr + dg * dg + db * db;

    if (denom < 120) {
      // Very low contrast between local F and B: fall back smoothly to MRF prob
      if (prob) alpha[i] = prob[i];
      continue;
    }

    const ir = rgb[p] - br;
    const ig = rgb[p + 1] - bgG;
    const ib = rgb[p + 2] - bb;
    const rawA = clamp((ir * dr + ig * dg + ib * db) / denom, 0, 1);

    // When contrast is moderate, blend closed-form matting with MRF probability
    // to suppress noisy colour-projection speckles.
    if (prob && denom < 900) {
      const conf = clamp((denom - 120) / 780, 0, 1);
      alpha[i] = rawA * conf + prob[i] * (1 - conf);
    } else {
      alpha[i] = rawA;
    }
  }
  return { alpha, band };
}

/**
 * O(N) 3-channel Color Guided Image Filter (He, Sun, Tang 2013).
 *
 * Solves a local linear model `alpha = a_r * R + a_g * G + a_b * B + b` per
 * pixel in exact linear time using separable box filters. Only writes inside
 * `activeRegion` so the deep subject interior stays strictly 1.0 and far
 * background stays strictly 0.0.
 */
function guidedFilterColor(
  w: Work,
  pIn: Float32Array,
  activeRegion: Uint8Array,
  r: number,
  eps: number
): Float32Array {
  const { w: W, h: H, rgb } = w;

  // Compute tight ROI around `activeRegion` (padded by 2*r for exact border
  // equivalence) so small/medium subjects skip running 17 box filters over
  // untouched background pixels.
  let minX = W,
    minY = H,
    maxX = -1,
    maxY = -1;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      if (activeRegion[row + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return pIn.slice();

  const pad = r * 2 + 2;
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(W - 1, maxX + pad);
  const y1 = Math.min(H - 1, maxY + pad);
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  const rn = rw * rh;
  const inv255 = 1 / 255;

  const Ir = new Float32Array(rn);
  const Ig = new Float32Array(rn);
  const Ib = new Float32Array(rn);
  const P = new Float32Array(rn);
  for (let y = 0; y < rh; y++) {
    const srcRow = (y0 + y) * W + x0;
    const dstRow = y * rw;
    for (let x = 0; x < rw; x++) {
      const si = srcRow + x;
      const di = dstRow + x;
      const sp = si * 4;
      Ir[di] = rgb[sp] * inv255;
      Ig[di] = rgb[sp + 1] * inv255;
      Ib[di] = rgb[sp + 2] * inv255;
      P[di] = pIn[si];
    }
  }

  const scratch = new Float32Array(rn);
  const meanR = new Float32Array(rn);
  const meanG = new Float32Array(rn);
  const meanB = new Float32Array(rn);
  const meanP = new Float32Array(rn);

  boxMean1Ch(Ir, meanR, scratch, rw, rh, r);
  boxMean1Ch(Ig, meanG, scratch, rw, rh, r);
  boxMean1Ch(Ib, meanB, scratch, rw, rh, r);
  boxMean1Ch(P, meanP, scratch, rw, rh, r);

  const tmp = new Float32Array(rn);
  const corrRP = new Float32Array(rn);
  const corrGP = new Float32Array(rn);
  const corrBP = new Float32Array(rn);

  for (let i = 0; i < rn; i++) tmp[i] = Ir[i] * P[i];
  boxMean1Ch(tmp, corrRP, scratch, rw, rh, r);
  for (let i = 0; i < rn; i++) tmp[i] = Ig[i] * P[i];
  boxMean1Ch(tmp, corrGP, scratch, rw, rh, r);
  for (let i = 0; i < rn; i++) tmp[i] = Ib[i] * P[i];
  boxMean1Ch(tmp, corrBP, scratch, rw, rh, r);

  const varRR = new Float32Array(rn);
  const varRG = new Float32Array(rn);
  const varRB = new Float32Array(rn);
  const varGG = new Float32Array(rn);
  const varGB = new Float32Array(rn);
  const varBB = new Float32Array(rn);

  for (let i = 0; i < rn; i++) tmp[i] = Ir[i] * Ir[i];
  boxMean1Ch(tmp, varRR, scratch, rw, rh, r);
  for (let i = 0; i < rn; i++) tmp[i] = Ir[i] * Ig[i];
  boxMean1Ch(tmp, varRG, scratch, rw, rh, r);
  for (let i = 0; i < rn; i++) tmp[i] = Ir[i] * Ib[i];
  boxMean1Ch(tmp, varRB, scratch, rw, rh, r);
  for (let i = 0; i < rn; i++) tmp[i] = Ig[i] * Ig[i];
  boxMean1Ch(tmp, varGG, scratch, rw, rh, r);
  for (let i = 0; i < rn; i++) tmp[i] = Ig[i] * Ib[i];
  boxMean1Ch(tmp, varGB, scratch, rw, rh, r);
  for (let i = 0; i < rn; i++) tmp[i] = Ib[i] * Ib[i];
  boxMean1Ch(tmp, varBB, scratch, rw, rh, r);

  const ar = new Float32Array(rn);
  const ag = new Float32Array(rn);
  const ab = new Float32Array(rn);
  const bb = new Float32Array(rn);

  for (let i = 0; i < rn; i++) {
    const mr = meanR[i];
    const mg = meanG[i];
    const mb = meanB[i];
    const mp = meanP[i];

    const cRR = varRR[i] - mr * mr + eps;
    const cRG = varRG[i] - mr * mg;
    const cRB = varRB[i] - mr * mb;
    const cGG = varGG[i] - mg * mg + eps;
    const cGB = varGB[i] - mg * mb;
    const cBB = varBB[i] - mb * mb + eps;

    const vR = corrRP[i] - mr * mp;
    const vG = corrGP[i] - mg * mp;
    const vB = corrBP[i] - mb * mp;

    const inv00 = cGG * cBB - cGB * cGB;
    const inv01 = cGB * cRB - cRG * cBB;
    const inv02 = cRG * cGB - cGG * cRB;
    const inv11 = cRR * cBB - cRB * cRB;
    const inv12 = cRB * cRG - cRR * cGB;
    const inv22 = cRR * cGG - cRG * cRG;

    const det = cRR * inv00 + cRG * inv01 + cRB * inv02;
    const invDet = det > 1e-12 ? 1 / det : 0;

    const a0 = (inv00 * vR + inv01 * vG + inv02 * vB) * invDet;
    const a1 = (inv01 * vR + inv11 * vG + inv12 * vB) * invDet;
    const a2 = (inv02 * vR + inv12 * vG + inv22 * vB) * invDet;

    ar[i] = a0;
    ag[i] = a1;
    ab[i] = a2;
    bb[i] = mp - a0 * mr - a1 * mg - a2 * mb;
  }

  const meanAr = new Float32Array(rn);
  const meanAg = new Float32Array(rn);
  const meanAb = new Float32Array(rn);
  const meanBb = new Float32Array(rn);
  boxMean1Ch(ar, meanAr, scratch, rw, rh, r);
  boxMean1Ch(ag, meanAg, scratch, rw, rh, r);
  boxMean1Ch(ab, meanAb, scratch, rw, rh, r);
  boxMean1Ch(bb, meanBb, scratch, rw, rh, r);

  const out = pIn.slice();
  for (let y = 0; y < rh; y++) {
    const srcRow = (y0 + y) * W + x0;
    const dstRow = y * rw;
    for (let x = 0; x < rw; x++) {
      const si = srcRow + x;
      if (!activeRegion[si]) continue;
      const di = dstRow + x;
      out[si] = clamp(
        meanAr[di] * Ir[di] + meanAg[di] * Ig[di] + meanAb[di] * Ib[di] + meanBb[di],
        0,
        1
      );
    }
  }
  return out;
}

/* ----------------------------------------------------- guided upsampling */

function upsampleAlpha(
  w: Work,
  alphaWork: Float32Array,
  fullW: number,
  fullH: number,
  guide: Uint8ClampedArray,
  sigmaColor: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(fullW * fullH);
  const { w: W, h: H } = w;

  // Fast path when working grid is already at 1:1 native resolution
  if (W === fullW && H === fullH) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.round(clamp(alphaWork[i], 0, 1) * 255);
    }
    return out;
  }

  const inv = 1 / (2 * sigmaColor * sigmaColor);
  const maxX = W - 1;
  const maxY = H - 1;

  for (let y = 0; y < fullH; y++) {
    const wy = clamp((y + 0.5) * w.scale - 0.5, 0, maxY);
    const y0 = Math.floor(wy);
    const y1 = Math.min(maxY, y0 + 1);
    const fy = wy - y0;

    for (let x = 0; x < fullW; x++) {
      const wx = clamp((x + 0.5) * w.scale - 0.5, 0, maxX);
      const x0 = Math.floor(wx);
      const x1 = Math.min(maxX, x0 + 1);
      const fx = wx - x0;

      const a00 = alphaWork[y0 * W + x0];
      const a10 = alphaWork[y0 * W + x1];
      const a01 = alphaWork[y1 * W + x0];
      const a11 = alphaWork[y1 * W + x1];

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const bil = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      const di = y * fullW + x;

      if (bil <= 0.002) {
        out[di] = 0;
        continue;
      }
      if (bil >= 0.998) {
        out[di] = 255;
        continue;
      }

      const gp = di * 4;
      const gr = guide[gp];
      const gg = guide[gp + 1];
      const gb = guide[gp + 2];

      const c00 = (y0 * W + x0) * 4;
      const c10 = (y0 * W + x1) * 4;
      const c01 = (y1 * W + x0) * 4;
      const c11 = (y1 * W + x1) * 4;

      let sw = 0;
      let sa = 0;

      let dr = w.rgb[c00] - gr;
      let dg = w.rgb[c00 + 1] - gg;
      let db = w.rgb[c00 + 2] - gb;
      let ww = w00 * Math.exp(-(dr * dr + dg * dg + db * db) * inv);
      sw += ww;
      sa += ww * a00;

      dr = w.rgb[c10] - gr;
      dg = w.rgb[c10 + 1] - gg;
      db = w.rgb[c10 + 2] - gb;
      ww = w10 * Math.exp(-(dr * dr + dg * dg + db * db) * inv);
      sw += ww;
      sa += ww * a10;

      dr = w.rgb[c01] - gr;
      dg = w.rgb[c01 + 1] - gg;
      db = w.rgb[c01 + 2] - gb;
      ww = w01 * Math.exp(-(dr * dr + dg * dg + db * db) * inv);
      sw += ww;
      sa += ww * a01;

      dr = w.rgb[c11] - gr;
      dg = w.rgb[c11 + 1] - gg;
      db = w.rgb[c11 + 2] - gb;
      ww = w11 * Math.exp(-(dr * dr + dg * dg + db * db) * inv);
      sw += ww;
      sa += ww * a11;

      const a = sw > 1e-6 ? sa / sw : bil;
      out[di] = Math.round(clamp(a, 0, 1) * 255);
    }
  }
  return out;
}

/* ------------------------------------------------------------- public API */

export interface SegmentResult {
  alpha: Uint8ClampedArray;
  bounds: { x: number; y: number; w: number; h: number };
  coverage: number;
  /** which stage produced the result, useful for the UI hint */
  quality: "good" | "weak";
}

export interface SmartOptions {
  /** 1..100, higher selects more of the clicked colour family */
  tolerance?: number;
  /** 1..100, higher treats more gradients as edges (tighter selection) */
  edgeSensitivity?: number;
  /** extra feather in full-res pixels */
  feather?: number;
}

function boundsFromAlpha(alpha: Uint8ClampedArray, W: number, H: number) {
  let minX = W;
  let minY = H;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      if (alpha[row + x] > 8) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { rect: { x: 0, y: 0, w: W, h: H }, count: 0 };
  return {
    rect: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
    count,
  };
}

function seedPatchStats(w: Work, cx: number, cy: number, r: number): { median: Vec3; spread: number } {
  const { w: W, h: H } = w;
  const ls: number[] = [];
  const as: number[] = [];
  const bs: number[] = [];
  for (let dy = -r; dy <= r; dy++) {
    const y = cy + dy;
    if (y < 0 || y >= H) continue;
    for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx;
      if (x < 0 || x >= W) continue;
      const i = y * W + x;
      ls.push(w.L[i]);
      as.push(w.A[i]);
      bs.push(w.B[i]);
    }
  }
  const med = (arr: number[]) => {
    arr.sort((p, q) => p - q);
    return arr[arr.length >> 1];
  };
  const mL = med(ls);
  const mA = med(as);
  const mB = med(bs);

  const devs: number[] = [];
  for (let k = 0; k < ls.length; k++) {
    const dl = ls[k] - mL;
    const da = as[k] - mA;
    const db = bs[k] - mB;
    devs.push(Math.sqrt(dl * dl + 1.35 * (da * da + db * db)));
  }
  const spread = clamp(med(devs), 0, 8);
  return { median: [mL, mA, mB], spread };
}

/**
 * Click-to-select. `seed` is in **source canvas** coordinates.
 */
export function segmentFromSeed(
  src: HTMLCanvasElement,
  seed: { x: number; y: number },
  opts: SmartOptions | number = {}
): SegmentResult {
  const o: SmartOptions = typeof opts === "number" ? { tolerance: opts } : opts;
  const sens = clamp(o.tolerance ?? 34, 1, 100);
  const edgeSens = clamp(o.edgeSensitivity ?? 55, 1, 100);
  const feather = o.feather ?? 1;

  const work = toWork(src);
  const { w: W, h: H } = work;
  const grads = computeGradients(work);

  const sx = clamp(Math.round(seed.x * work.scale), 0, W - 1);
  const sy = clamp(Math.round(seed.y * work.scale), 0, H - 1);
  const seedIdx = sy * W + sx;

  // Adaptive edge barrier on the multi-scale Lab gradient, anchored to a
  // generous local ROI around the click so crisp UI chrome far away cannot
  // drown out a soft blurry subject near the cursor.
  const q = 0.992 - (edgeSens / 100) * 0.30; // 99.2% .. 69.2%
  const rx = Math.max(48, Math.round(W * 0.38));
  const ry = Math.max(48, Math.round(H * 0.38));
  const edgeBase = percentileRoi(grads.multi, W, H, sx, sy, rx, ry, q);
  const localPeak = percentileRoi(grads.multi, W, H, sx, sy, rx, ry, 0.985);
  const globalPeak = percentile(grads.multi, 0.99);
  const refPeak = localPeak > 2 ? Math.min(globalPeak, localPeak) : globalPeak;
  const edgeLoose = Math.max(edgeBase, refPeak * 0.21, 5.2);
  const edgeTight = edgeLoose * 0.74;

  const { median: seedLab, spread: seedSpread } = seedPatchStats(work, sx, sy, 2);

  // Local texture around the seed gently widens step tolerance so textured
  // subjects do not fracture while crisp/smooth regions stay tight.
  const localTol = 4.2 + sens * 0.28 + seedSpread * 0.45;
  const driftTol = 28 + sens * 0.95 + seedSpread * 1.4;
  const seedFreeRadius = 18 + sens * 0.55;

  const params: GeodesicParams = {
    localTol,
    edgeTight,
    edgeLoose,
    driftTol,
    seedLab,
    seedFreeRadius,
  };

  // Phase A: tight geodesic core
  const core = geodesicGrow(work, grads.multi, [seedIdx], params, "core");

  // Phase B: relax outwards from core perimeter
  const frontier: number[] = [];
  for (let y = 1; y < H - 1; y++) {
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const i = row + x;
      if (!core[i]) continue;
      if (!core[i - 1] || !core[i + 1] || !core[i - W] || !core[i + W]) frontier.push(i);
    }
  }
  if (!frontier.length) frontier.push(seedIdx);

  const relaxed = geodesicGrow(work, grads.multi, frontier, params, "relax");
  let mask: Uint8Array = new Uint8Array(W * H);
  for (let i = 0; i < mask.length; i++) mask[i] = core[i] || relaxed[i] ? 1 : 0;

  mask = dropSpecks(mask, W, H, 0.06);

  // Geometric backdrop test: clicking the backdrop means "give me the enclosed
  // product" (same convention as PS magic wand + invert).
  const backdrop = !keepsSubject(mask, W, H);
  if (backdrop) {
    const inv = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) inv[i] = mask[i] ? 0 : 1;
    const outside = outsideRegion(mask, W, H);
    for (let i = 0; i < mask.length; i++) if (outside[i]) inv[i] = 0;
    mask = keepLargestOnly(inv, W, H);
    mask = trimSparseTendrils(mask, W, H);
  }

  mask = fillSmallHoles(mask, W, H, 0.12, !backdrop);

  const initialCount = mask.reduce((a, v) => a + v, 0);
  if (!initialCount) {
    return {
      alpha: new Uint8ClampedArray(src.width * src.height),
      bounds: { x: 0, y: 0, w: src.width, h: src.height },
      coverage: 0,
      quality: "weak",
    };
  }

  // Measure whether the subject contour is sharp or blurry, then run
  // GrabCut-inspired FG/BG colour model + edge-aware MRF refinement.
  const blurLevel = measureBoundaryBlur(mask, grads, W, H);
  const refined = refineMaskWithColorModel(work, mask, grads, blurLevel, backdrop ? -1 : seedIdx);
  mask = fillSmallHoles(refined.mask, W, H, 0.10, !backdrop);

  const subject = mask.reduce((a, v) => a + v, 0);
  if (!subject) {
    return {
      alpha: new Uint8ClampedArray(src.width * src.height),
      bounds: { x: 0, y: 0, w: src.width, h: src.height },
      coverage: 0,
      quality: "weak",
    };
  }

  // Adaptive-width alpha matting + O(N) 3-channel Color Guided Filter
  const bandHalf = blurLevel > 0.25 ? clamp(Math.round(1 + blurLevel * 4), 2, 5) : 1;
  const sampleRadius = bandHalf + 3;
  const { alpha: matteAlpha, band } = matteBand(work, mask, refined.prob, bandHalf, sampleRadius);

  const gfRadius = blurLevel > 0.25 ? clamp(Math.round(2 + blurLevel * 4), 3, 6) : 2;
  const gfEps = blurLevel > 0.25 ? 0.00045 : 0.00012;
  const activeRegion = dilate(band, W, H, Math.min(3, gfRadius));
  const soft = guidedFilterColor(work, matteAlpha, activeRegion, gfRadius, gfEps);

  // Read full-res RGB guide directly from `src` (no redundant full-res copy)
  const guide =
    work.w === src.width && work.h === src.height
      ? work.rgb
      : ctx2d(src).getImageData(0, 0, src.width, src.height).data;

  const sigma = 14 + (100 - sens) * 0.20 + blurLevel * 10;
  const alpha = upsampleAlpha(work, soft, src.width, src.height, guide, sigma);

  if (feather > 0) {
    const k = clamp(feather / 2, 0, 1);
    for (let i = 0; i < alpha.length; i++) {
      const a = alpha[i];
      if (a > 0 && a < 255) {
        const t = a / 255;
        const s = t * t * (3 - 2 * t);
        alpha[i] = Math.round(255 * (t * (1 - k) + s * k));
      }
    }
  }

  const { rect, count } = boundsFromAlpha(alpha, src.width, src.height);
  const total = src.width * src.height;

  return {
    alpha,
    bounds: rect,
    coverage: count / total,
    quality: count / total < 0.002 ? "weak" : "good",
  };
}

/**
 * Lift the subject off a (roughly uniform or gradient) background.
 *
 * Upgraded to use the multi-scale CIE Lab colour gradient, FG/BG colour-model
 * MRF refinement, and Color Guided Filter matting for crisp or blurry edges.
 */
export function removeBackground(src: HTMLCanvasElement, tolerance = 30): SegmentResult {
  const sens = clamp(tolerance, 1, 100);
  const work = toWork(src);
  const { w: W, h: H } = work;
  const grads = computeGradients(work);

  // ---- background colour model: k-means (k=4) over the border ring
  const samples: Vec3[] = [];
  const ring = Math.max(2, Math.round(Math.min(W, H) * 0.014));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (x < ring || y < ring || x >= W - ring || y >= H - ring) {
        const i = y * W + x;
        samples.push([work.L[i], work.A[i], work.B[i]]);
      }
    }
  }

  const bgClusters = fitLabClusters(samples, 4);
  const thr = 6 + sens * 0.72;
  const edgeBase = Math.max(percentile(grads.multi, 0.975), 6.5);

  const isBgLike = (i: number) => {
    for (const c of bgClusters) {
      const dl = work.L[i] - c.L;
      const da = work.A[i] - c.A;
      const db = work.B[i] - c.B;
      if (dl * dl + 1.35 * (da * da + db * db) < thr * thr) return true;
    }
    return false;
  };

  // Flood inwards from the border, stopping on multi-scale colour edges
  const bg = new Uint8Array(W * H);
  const stack: number[] = [];
  const seedBg = (i: number) => {
    if (bg[i] || !isBgLike(i)) return;
    bg[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < W; x++) {
    seedBg(x);
    seedBg((H - 1) * W + x);
  }
  for (let y = 0; y < H; y++) {
    seedBg(y * W);
    seedBg(y * W + W - 1);
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W;
    const y = (i / W) | 0;
    if (x > 0 && grads.multi[i - 1] < edgeBase) seedBg(i - 1);
    if (x < W - 1 && grads.multi[i + 1] < edgeBase) seedBg(i + 1);
    if (y > 0 && grads.multi[i - W] < edgeBase) seedBg(i - W);
    if (y < H - 1 && grads.multi[i + W] < edgeBase) seedBg(i + W);
  }

  let mask: Uint8Array = new Uint8Array(W * H);
  for (let i = 0; i < mask.length; i++) mask[i] = bg[i] ? 0 : 1;

  mask = dropSpecks(mask, W, H, 0.05);
  mask = fillSmallHoles(mask, W, H, 0.10, keepsSubject(mask, W, H));

  const blurLevel = measureBoundaryBlur(mask, grads, W, H);
  const refined = refineMaskWithColorModel(work, mask, grads, blurLevel, -1);
  mask = fillSmallHoles(refined.mask, W, H, 0.10, keepsSubject(refined.mask, W, H));

  const bandHalf = blurLevel > 0.25 ? clamp(Math.round(1 + blurLevel * 4), 2, 5) : 1;
  const { alpha: matteAlpha, band } = matteBand(work, mask, refined.prob, bandHalf, bandHalf + 3);
  const gfRadius = blurLevel > 0.25 ? clamp(Math.round(2 + blurLevel * 4), 3, 6) : 2;
  const gfEps = blurLevel > 0.25 ? 0.00045 : 0.00012;
  const activeRegion = dilate(band, W, H, Math.min(3, gfRadius));
  const soft = guidedFilterColor(work, matteAlpha, activeRegion, gfRadius, gfEps);

  const guide =
    work.w === src.width && work.h === src.height
      ? work.rgb
      : ctx2d(src).getImageData(0, 0, src.width, src.height).data;

  const alpha = upsampleAlpha(work, soft, src.width, src.height, guide, 16 + blurLevel * 10);
  const { rect, count } = boundsFromAlpha(alpha, src.width, src.height);

  return {
    alpha,
    bounds: rect,
    coverage: count / (src.width * src.height),
    quality: count / (src.width * src.height) < 0.002 ? "weak" : "good",
  };
}
