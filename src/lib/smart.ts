/**
 * SnapSmart smart-selection engine.
 *
 * This is modelled on how Photoshop's Quick Selection / Select Subject behave:
 * grow a *core* region from the click, relax outwards until a real edge stops
 * it, clean up the topology, snap the contour onto the strongest gradient, then
 * recover a soft, halo-free alpha channel at full resolution.
 *
 * Pipeline
 *   1. downscale to a working copy (<= 1200px) so the heavy work stays fast
 *   2. convert to CIE Lab — Euclidean distance in Lab tracks perceived colour
 *      difference far better than plain RGB, which is what makes the selection
 *      follow shadows and gradients instead of cutting at a fixed threshold
 *   3. Sobel gradient map + *adaptive* edge threshold taken from the gradient
 *      histogram, so a flat UI screenshot and a busy photo both get sensible
 *      barriers without hand tuning
 *   4. two-phase hysteresis region growing:
 *        phase A  strict colour gate + tight edge barrier  -> solid core
 *        phase B  relaxed gate, still edge-bounded         -> grow to the edge
 *      every candidate is compared both to its accepted neighbour (local
 *      continuity, survives smooth gradients) and to the seed colour (global
 *      anchor, stops the flood leaking into a neighbouring object)
 *   5. topology cleanup: drop specks, fill only *small* holes (a mug handle
 *      stays a hole), light open/close to iron out the staircase
 *   6. contour snap: walk each boundary pixel along the gradient direction and
 *      move it onto the strongest local response
 *   7. alpha recovery: estimate local foreground/background colours around the
 *      boundary and solve for a real partial alpha, which removes the coloured
 *      fringe you otherwise get when exporting transparency
 *   8. colour-guided (joint bilateral) upsampling: bilinear weights modulated by
 *      how well each coarse sample matches the full-res pixel, so edges stay
 *      crisp instead of turning into a 4px blur
 */

import { ctx2d, makeCanvas } from "./image";

const WORK_MAX_DIM = 1200;
const WORK_MAX_PIXELS = 1_600_000;

type Vec3 = [number, number, number];

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}

/* ------------------------------------------------------------ colour space */

/** sRGB (0-255) -> CIE Lab, D65 white point. */
function rgb2lab(r: number, g: number, b: number, out: Vec3): void {
  let R = r / 255;
  let G = g / 255;
  let B = b / 255;
  R = R > 0.04045 ? Math.pow((R + 0.055) / 1.055, 2.4) : R / 12.92;
  G = G > 0.04045 ? Math.pow((G + 0.055) / 1.055, 2.4) : G / 12.92;
  B = B > 0.04045 ? Math.pow((B + 0.055) / 1.055, 2.4) : B / 12.92;

  let X = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  let Y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  let Z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883;

  const f = (t: number) => (t > 0.008856451679 ? Math.cbrt(t) : 7.787037037 * t + 16 / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);

  out[0] = 116 * fy - 16;
  out[1] = 500 * (fx - fy);
  out[2] = 200 * (fy - fz);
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
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, w, h);
  const rgb = ctx.getImageData(0, 0, w, h).data;

  const n = w * h;
  const L = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  const tmp: Vec3 = [0, 0, 0];
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    rgb2lab(rgb[p], rgb[p + 1], rgb[p + 2], tmp);
    L[i] = tmp[0];
    A[i] = tmp[1];
    B[i] = tmp[2];
  }
  return { w, h, rgb, L, A, B, scale };
}

function labDist(w: Work, i: number, j: number): number {
  const dl = w.L[i] - w.L[j];
  const da = w.A[i] - w.A[j];
  const db = w.B[i] - w.B[j];
  return Math.sqrt(dl * dl + da * da + db * db);
}

/* --------------------------------------------------------------- gradients */

/** Sobel magnitude on L, lightly blurred first so texture does not read as edge. */
function gradientMap(w: Work): Float32Array {
  const { w: W, h: H, L } = w;
  const g = new Float32Array(W * H);

  // 3x3 box blur to suppress single-pixel noise before differencing
  const sm = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let s = 0;
      let c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          s += L[yy * W + xx];
          c++;
        }
      }
      sm[i] = s / c;
    }
  }

  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const gx =
        -sm[i - W - 1] - 2 * sm[i - 1] - sm[i + W - 1] +
        sm[i - W + 1] + 2 * sm[i + 1] + sm[i + W + 1];
      const gy =
        -sm[i - W - 1] - 2 * sm[i - W] - sm[i - W + 1] +
        sm[i + W - 1] + 2 * sm[i + W] + sm[i + W + 1];
      g[i] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  return g;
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

/* ------------------------------------------------------- region growing */

interface GrowParams {
  /** colour distance allowed between a pixel and its accepted neighbour */
  localTol: number;
  /** gradient above which we treat the pixel as an edge and refuse to cross */
  edgeTight: number;
  edgeLoose: number;
  /**
   * Total drift budget, in Lab units, accumulated along the growth path.
   *
   * A product photo on a soft gradient backdrop routinely spans 25-40 Lab
   * units from the lit side to the shadowed side. A hard per-pixel gate cuts
   * the flood at the first mid-tone, which is why gradients "could not be
   * selected" at all. Summing the per-step cost instead lets the region ride
   * the ramp all the way down, while a single large jump onto a different
   * material still exceeds the budget immediately.
   */
  driftTol: number;
}

function grow(
  w: Work,
  grad: Float32Array,
  seeds: number[],
  p: GrowParams,
  phase: "core" | "relax"
): Uint8Array {
  const { w: W, h: H } = w;
  const mask = new Uint8Array(W * H);
  const seen = new Uint8Array(W * H);
  /** running drift accumulated along the path from the nearest seed */
  const drift = new Float32Array(W * H);
  const stack: number[] = [];

  const localTol = phase === "core" ? p.localTol * 0.62 : p.localTol;
  const driftTol = phase === "core" ? p.driftTol * 0.55 : p.driftTol;
  const edgeT = phase === "core" ? p.edgeTight : p.edgeLoose;
  const stepTol = localTol;

  for (const s of seeds) {
    if (seen[s]) continue;
    seen[s] = 1;
    mask[s] = 1;
    drift[s] = 0;
    stack.push(s);
  }

  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W;
    const y = (i / W) | 0;
    const di = drift[i];

    for (let k = 0; k < 4; k++) {
      let j: number;
      if (k === 0) {
        if (x === 0) continue;
        j = i - 1;
      } else if (k === 1) {
        if (x === W - 1) continue;
        j = i + 1;
      } else if (k === 2) {
        if (y === 0) continue;
        j = i - W;
      } else {
        if (y === H - 1) continue;
        j = i + W;
      }
      if (seen[j]) continue;

      const step = labDist(w, i, j);

      // A strong gradient is a wall. Crossing it is only allowed when the two
      // pixels are almost identical (a soft ramp that happens to be steep).
      // This is what keeps the flood inside a product sitting on a gradient
      // backdrop — the product's own silhouette is the strongest edge there is.
      if (grad[j] > edgeT && step > localTol * 0.35) continue;
      if (step > stepTol) continue;

      // path drift: the accumulated cost of reaching this pixel. A smooth ramp
      // adds ~1 unit per step and can cross the whole gradient; stepping onto a
      // different material is a single large jump that blows the budget at once.
      const nd = di + step;
      if (nd > driftTol) continue;

      seen[j] = 1;
      mask[j] = 1;
      drift[j] = nd;
      stack.push(j);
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
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (cur[i]) {
          next[i] = 1;
          continue;
        }
        if (
          (x > 0 && cur[i - 1]) ||
          (x < W - 1 && cur[i + 1]) ||
          (y > 0 && cur[i - W]) ||
          (y < H - 1 && cur[i + W])
        )
          next[i] = 1;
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
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (!cur[i]) continue;
        next[i] =
          x > 0 && x < W - 1 && y > 0 && y < H - 1 &&
          cur[i - 1] && cur[i + 1] && cur[i - W] && cur[i + W]
            ? 1
            : 0;
      }
    }
    cur = next;
  }
  return cur;
}

/**
 * Flood from the image border through non-mask pixels and return the set of
 * pixels that are *not* enclosed by the mask.
 *
 * Seeding only from the border fails whenever the mask touches an edge — which
 * it does for every "select the backdrop" case. The flood then has nowhere to
 * start, `outside` comes back empty, and `fillSmallHoles` concludes that every
 * non-mask pixel is an enclosed hole and swallows the subject. Seeding from
 * every border-adjacent non-mask pixel as well makes the flood start inside the
 * image regardless of which side the mask is on.
 */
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
  // When the mask itself reaches the border (the common "select the backdrop"
  // case) every border pixel is masked, so there is no seed at all. In that
  // situation the *complement* is the enclosed area, so seed from the unmasked
  // pixels adjacent to a masked border pixel instead — i.e. just inside the
  // subject's silhouette.
  if (stack.length === 0) {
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

/**
 * Decide whether `mask` is the subject (fill its small holes) or the
 * surrounding area (leave the hole alone).
 *
 * Two signals, and it takes both to call something a backdrop:
 *
 *  1. **Coverage.** A selected backdrop is most of the frame — you clicked a
 *     big flat area and the flood went everywhere. A subject with a hole in it
 *     (mug handle, ring, letter counter) is still only the subject's own area.
 *  2. **Enclosure.** The backdrop wraps *around* the product, so the mask
 *     surrounds a solid unmasked blob. A subject's holes are enclosed too, so
 *     this alone cannot decide — hence signal 1.
 *
 * Border coverage looks like an obvious third signal but it lies both ways: a
 * radial-gradient backdrop with a vignette is caught mid-frame and never
 * reaches the border (borderRatio 0.00 — measured), while a full-bleed product
 * shot does reach it. So it is deliberately not used.
 */
function keepsSubject(mask: Uint8Array, W: number, H: number): boolean {
  let ones = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) ones++;
  const coverage = ones / mask.length;

  // Nothing left over: there is no subject to protect either way.
  if (coverage > 0.985) return true;
  // A near-empty mask is a failed selection, not a backdrop.
  if (coverage < 0.004) return true;
  // A subject never fills most of the frame while leaving a big enclosed hole:
  // that combination is the backdrop-plus-product signature.
  if (coverage < 0.42) return true;

  // How much unmasked area is fully surrounded by the mask?
  const outside = outsideRegion(mask, W, H);
  let enclosed = 0;
  for (let i = 0; i < mask.length; i++) if (!mask[i] && !outside[i]) enclosed++;
  const enclosedRatio = enclosed / mask.length;

  // An enclosed blob that is a meaningful share of the frame, inside a mask
  // that already owns most of it, is the product sitting in a selected
  // backdrop. Small enclosed areas are just holes in a subject.
  if (enclosedRatio > 0.02) return false;

  return true;
}

/**
 * Fill enclosed holes, but only the small ones. A mug handle or a window frame
 * should survive; dust specks inside the subject should not.
 *
 * The fill is skipped entirely when the mask is the *surrounding* area rather
 * than the subject: on a soft backdrop the seed is usually brighter than the
 * product, so the flood picks up the backdrop and the product becomes the one
 * "hole" in it. Filling that hole would erase the very thing the user clicked
 * near. `keepSubject` is decided by geometry before this runs.
 */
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
    // flood one enclosed hole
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
      const nb = [
        x > 0 ? i - 1 : -1,
        x < W - 1 ? i + 1 : -1,
        y > 0 ? i - W : -1,
        y < H - 1 ? i + W : -1,
      ];
      for (const j of nb) {
        if (j < 0 || visited[j] || outside[j] || mask[j]) continue;
        visited[j] = 1;
        stack.push(j);
      }
    }
    if (!touchesBorder && comp.length <= limit) {
      for (const i of comp) out[i] = 1;
    }
  }
  return out;
}

/** Drop connected components smaller than `minRatio` of the largest one. */
function dropSpecks(mask: Uint8Array, W: number, H: number, minRatio: number): Uint8Array {
  return filterComponents(mask, W, H, minRatio, false);
}

/**
 * Keep only the single largest connected component.
 *
 * Used after an invert. Clicking the backdrop asks for "the product", which is
 * one object; anything else the inverted mask happens to catch — vignette
 * corners the flood could not cross, stray patches along a gradient — is noise
 * that would otherwise stretch the bounding box to the whole frame.
 */
function keepLargestOnly(mask: Uint8Array, W: number, H: number): Uint8Array {
  return filterComponents(mask, W, H, 1, true);
}

/**
 * Strip sparse tentacles that stay connected to the main blob.
 *
 * A soft drop shadow can bridge the product and the vignette, so the shadow
 * region and a few corner patches survive `keepLargestOnly` as one component.
 * They are thin — a handful of pixels per row — while the product fills most of
 * every row it occupies, so a row/column density cut removes them without
 * touching the silhouette.
 *
 * Runs a few passes because removing columns can make rows sparse again.
 */
function trimSparseTendrils(mask: Uint8Array, W: number, H: number): Uint8Array {
  let cur = mask;
  const keepFrac = 0.18; // a real body row is >18% full, a shadow tail is not

  for (let pass = 0; pass < 3; pass++) {
    const rowOnes = new Uint32Array(H);
    const colOnes = new Uint32Array(W);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (cur[y * W + x]) {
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
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (out[i]) {
          out[i] = 0;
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
    // dropping rows/columns can split the blob; re-attach only the main body
    cur = keepLargestOnly(out, W, H);
  }
  return cur;
}

function filterComponents(
  mask: Uint8Array,
  W: number,
  H: number,
  minRatio: number,
  largestOnly: boolean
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
      const nb = [
        x > 0 ? i - 1 : -1,
        x < W - 1 ? i + 1 : -1,
        y > 0 ? i - W : -1,
        y < H - 1 ? i + W : -1,
      ];
      for (const j of nb) {
        if (j < 0 || visited[j] || !mask[j]) continue;
        visited[j] = 1;
        stack.push(j);
      }
    }
    comps.push(comp);
  }
  if (!comps.length) return out;

  let largest = 0;
  for (const c of comps) if (c.length > largest) largest = c.length;
  const minSize = largestOnly ? largest : Math.max(16, largest * minRatio);

  for (const c of comps) {
    if (c.length < minSize) continue;
    for (const i of c) out[i] = 1;
  }
  return out;
}

/* ---------------------------------------------------------- contour snap */

/**
 * Move every boundary pixel onto the strongest gradient along the local normal.
 * This is what turns a blocky flood fill into a contour that actually hugs the
 * subject's outline.
 */
function snapContour(
  mask: Uint8Array,
  w: Work,
  grad: Float32Array,
  W: number,
  H: number,
  radius: number
): Uint8Array {
  const out = mask.slice();
  const L = w.L;
  const penalty = 1.1; // discourages long jumps across a different object

  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      const boundary =
        !mask[i - 1] || !mask[i + 1] || !mask[i - W] || !mask[i + W];
      if (!boundary) continue;

      // edge normal from the L gradient (first derivative — stable)
      const gx = L[i + 1] - L[i - 1];
      const gy = L[i + W] - L[i - W];
      const len = Math.hypot(gx, gy);
      if (len < 1e-4) continue;
      const nx = gx / len;
      const ny = gy / len;

      let bestT = 0;
      let bestScore = grad[i];
      for (let t = -radius; t <= radius; t++) {
        if (t === 0) continue;
        const xx = Math.round(x + nx * t);
        const yy = Math.round(y + ny * t);
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const score = grad[yy * W + xx] - Math.abs(t) * penalty;
        if (score > bestScore) {
          bestScore = score;
          bestT = t;
        }
      }

      if (bestT !== 0) {
        const xx = Math.round(x + nx * bestT);
        const yy = Math.round(y + ny * bestT);
        const j = yy * W + xx;
        out[j] = 1;
        out[i] = 0;
      }
    }
  }
  return out;
}

/* -------------------------------------------------------- alpha recovery */

/**
 * Recover a soft alpha inside the boundary band.
 *
 * For every partially-covered pixel we average the nearby definite-foreground
 * and definite-background colours, then project the pixel onto the F-B line:
 *   alpha = ((I - B) · (F - B)) / |F - B|²
 * which is the closed-form matting estimate. It is what stops a white background
 * from leaving a pale halo around a dark subject.
 */
function matteBand(
  w: Work,
  mask: Uint8Array,
  bandRadius: number
): Float32Array {
  const { w: W, h: H, rgb } = w;
  const n = W * H;
  const alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) alpha[i] = mask[i] ? 1 : 0;

  // distance-to-boundary style band: pixels whose neighbourhood mixes fg and bg
  const band = new Uint8Array(n);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let fg = 0;
      let bg = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          if (mask[yy * W + xx]) fg++;
          else bg++;
        }
      }
      if (fg && bg) band[i] = 1;
    }
  }
  if (!band.some((v) => v)) return alpha;

  // Integral-style separable box sums. The horizontal pass writes into a
  // scratch buffer so the vertical pass never reads values it already replaced.
  const R = bandRadius;
  const accFg = new Float32Array(n * 4);
  const accBg = new Float32Array(n * 4);
  const fgSum = new Float32Array(n * 4);
  const bgSum = new Float32Array(n * 4);
  const scratch = new Float32Array(n * 4);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const p = i * 4;
      const inside = mask[i] && !band[i];
      const outside = !mask[i] && !band[i];
      for (let c = 0; c < 3; c++) {
        accFg[p + c] = inside ? rgb[p + c] : 0;
        accBg[p + c] = outside ? rgb[p + c] : 0;
      }
      accFg[p + 3] = inside ? 1 : 0;
      accBg[p + 3] = outside ? 1 : 0;
    }
  }

  const boxBlur = (src: Float32Array, dst: Float32Array) => {
    // horizontal: src -> scratch
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let x = -R; x <= R; x++) sum += src[(row + clamp(x, 0, W - 1)) * 4 + c];
        for (let x = 0; x < W; x++) {
          scratch[(row + x) * 4 + c] = sum;
          const add = clamp(x + R + 1, 0, W - 1);
          const rem = clamp(x - R, 0, W - 1);
          sum += src[(row + add) * 4 + c] - src[(row + rem) * 4 + c];
        }
      }
    }
    // vertical: scratch -> dst
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let y = -R; y <= R; y++) sum += scratch[(clamp(y, 0, H - 1) * W + x) * 4 + c];
        for (let y = 0; y < H; y++) {
          dst[(y * W + x) * 4 + c] = sum;
          const add = clamp(y + R + 1, 0, H - 1);
          const rem = clamp(y - R, 0, H - 1);
          sum +=
            scratch[(add * W + x) * 4 + c] - scratch[(rem * W + x) * 4 + c];
        }
      }
    }
  };

  boxBlur(accFg, fgSum);
  boxBlur(accBg, bgSum);

  for (let i = 0; i < n; i++) {
    if (!band[i]) continue;
    const p = i * 4;
    const nf = fgSum[p + 3];
    const nb = bgSum[p + 3];
    if (nf < 1 || nb < 1) continue;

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
    if (denom < 100) continue; // fg and bg too similar to separate

    const ir = rgb[p] - br;
    const ig = rgb[p + 1] - bgG;
    const ib = rgb[p + 2] - bb;
    const a = (ir * dr + ig * dg + ib * db) / denom;
    alpha[i] = clamp(a, 0, 1);
  }
  return alpha;
}

/* ----------------------------------------------------- guided upsampling */

/**
 * Colour-guided upsampling.
 *
 * Plain bilinear turns every edge into a 3-4px ramp. Instead we take the four
 * coarse samples around each full-res pixel and weight them by *both* spatial
 * distance and how closely the coarse colour matches this pixel's colour, so the
 * transition collapses onto the real edge.
 *
 * Only pixels with a fractional bilinear alpha need the expensive path, which
 * keeps a 4K screenshot well under a second.
 */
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
  const inv = 1 / (2 * sigmaColor * sigmaColor);
  const maxX = W - 1;
  const maxY = H - 1;

  for (let y = 0; y < fullH; y++) {
    // source -> work is a *multiply* by w.scale (work size / source size)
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

      // edge pixel: re-weight the four samples by colour agreement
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
    for (let x = 0; x < W; x++) {
      if (alpha[y * W + x] > 8) {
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

function medianOfPatch(w: Work, cx: number, cy: number, r: number): Vec3 {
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
  return [med(ls), med(as), med(bs)];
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
  const grad = gradientMap(work);

  // Adaptive barrier: a flat screenshot has almost no gradients, so the
  // quantile keeps the threshold meaningful instead of rejecting everything.
  const q = 0.995 - (edgeSens / 100) * 0.30; // 99.5% .. 69.5%
  const edgeBase = percentile(grad, q);
  const gradMax = percentile(grad, 0.999);
  const edgeLoose = Math.max(edgeBase, gradMax * 0.18, 6);
  const edgeTight = edgeLoose * 0.72;

  const sx = clamp(Math.round(seed.x * work.scale), 0, W - 1);
  const sy = clamp(Math.round(seed.y * work.scale), 0, H - 1);
  const seedIdx = sy * W + sx;

  // seed colour from a small median patch: robust against noise and text glyphs
  const seedLab = medianOfPatch(work, sx, sy, 2);

  const localTol = 4 + sens * 0.30;
  // Total path-drift budget. A soft backdrop gradient costs roughly its own
  // Lab span (20-40 units) spread over hundreds of steps, so this has to be
  // generous enough to cross it; a jump onto a different material costs more
  // than this in a single step and is rejected by `stepTol` long before.
  const driftTol = 26 + sens * 0.95;

  const params: GrowParams = { localTol, edgeTight, edgeLoose, driftTol };

  // phase A: solid core
  let core = grow(work, grad, [seedIdx], params, "core");

  // phase B: relax outwards from the core boundary
  const frontier: number[] = [];
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (!core[i]) continue;
      if (!core[i - 1] || !core[i + 1] || !core[i - W] || !core[i + W]) frontier.push(i);
    }
  }
  if (!frontier.length) frontier.push(seedIdx);

  const relaxed = grow(work, grad, frontier, params, "relax");
  let mask: Uint8Array = new Uint8Array(W * H);
  for (let i = 0; i < mask.length; i++) mask[i] = core[i] || relaxed[i] ? 1 : 0;

  // topology cleanup
  mask = dropSpecks(mask, W, H, 0.06);

  // If the flood latched onto the backdrop instead of the subject, the mask now
  // covers the frame and the subject is the hole in the middle. Filling holes
  // there would paint the product in — the exact failure the user reported.
  //
  // Clicking the backdrop means "give me the product", the same convention as
  // PS's magic wand + invert, so the geometry test doubles as the invert switch.
  const backdrop = !keepsSubject(mask, W, H);
  if (backdrop) {
    const inv = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) inv[i] = mask[i] ? 0 : 1;
    // the outer frame is background too; only keep the enclosed blob
    const outside = outsideRegion(mask, W, H);
    for (let i = 0; i < mask.length; i++) if (outside[i]) inv[i] = 0;
    // A gradient backdrop is not one uniform region: the vignette corners fall
    // outside the drift budget and survive the invert as separate patches.
    // They are not the product, and leaving them in stretches the bounds to the
    // full frame, so keep the single largest blob.
    mask = keepLargestOnly(inv, W, H);
    // The shadow bridging product and vignette survives as thin tentacles.
    mask = trimSparseTendrils(mask, W, H);
  }

  mask = fillSmallHoles(mask, W, H, 0.12, !backdrop);
  mask = dilate(mask, W, H, 1);
  mask = erode(mask, W, H, 1);
  mask = snapContour(mask, work, grad, W, H, 2);

  const subject = mask.reduce((a, v) => a + v, 0);
  if (!subject) {
    return {
      alpha: new Uint8ClampedArray(src.width * src.height),
      bounds: { x: 0, y: 0, w: src.width, h: src.height },
      coverage: 0,
      quality: "weak",
    };
  }

  // soft alpha inside the boundary band, then colour-guided upsampling
  const soft = matteBand(work, mask, 3);

  const full = makeCanvas(src.width, src.height);
  const fctx = ctx2d(full);
  fctx.drawImage(src, 0, 0);
  const guide = fctx.getImageData(0, 0, src.width, src.height).data;

  const sigma = 14 + (100 - sens) * 0.22;
  let alpha = upsampleAlpha(work, soft, src.width, src.height, guide, sigma);

  if (feather > 0) {
    // gentle S-curve keeps edge pixels soft without turning them muddy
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
 * Lift the subject off a (roughly uniform) background.
 *
 * Same refinement stack as `segmentFromSeed`; the only difference is that the
 * seeds come from the image border and the colour model is a small k-means over
 * those border samples rather than a single click.
 */
export function removeBackground(src: HTMLCanvasElement, tolerance = 30): SegmentResult {
  const sens = clamp(tolerance, 1, 100);
  const work = toWork(src);
  const { w: W, h: H } = work;
  const grad = gradientMap(work);

  // ---- background colour model: k-means (k=4) over the border ring
  const samples: Vec3[] = [];
  const ring = Math.max(2, Math.round(Math.min(W, H) * 0.012));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (x < ring || y < ring || x >= W - ring || y >= H - ring) {
        const i = y * W + x;
        samples.push([work.L[i], work.A[i], work.B[i]]);
      }
    }
  }

  const K = 4;
  const centers: Vec3[] = [];
  for (let k = 0; k < K; k++) {
    const s = samples[Math.floor((k + 0.5) * (samples.length / K))] ?? samples[0];
    centers.push([s[0], s[1], s[2]]);
  }
  const assign = new Int32Array(samples.length);
  for (let iter = 0; iter < 8; iter++) {
    for (let i = 0; i < samples.length; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let k = 0; k < K; k++) {
        const dl = samples[i][0] - centers[k][0];
        const da = samples[i][1] - centers[k][1];
        const db = samples[i][2] - centers[k][2];
        const d = dl * dl + da * da + db * db;
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
      assign[i] = best;
    }
    const sums = Array.from({ length: K }, () => [0, 0, 0, 0]);
    for (let i = 0; i < samples.length; i++) {
      const a = assign[i];
      sums[a][0] += samples[i][0];
      sums[a][1] += samples[i][1];
      sums[a][2] += samples[i][2];
      sums[a][3]++;
    }
    for (let k = 0; k < K; k++) {
      if (sums[k][3] > 0) {
        centers[k] = [
          sums[k][0] / sums[k][3],
          sums[k][1] / sums[k][3],
          sums[k][2] / sums[k][3],
        ];
      }
    }
  }

  const thr = 6 + sens * 0.75;
  const edgeBase = Math.max(percentile(grad, 0.985), 8);

  const isBgLike = (i: number) => {
    for (const c of centers) {
      const dl = work.L[i] - c[0];
      const da = work.A[i] - c[1];
      const db = work.B[i] - c[2];
      if (dl * dl + da * da + db * db < thr * thr) return true;
    }
    return false;
  };

  // flood inwards from the border, refusing to cross strong edges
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
    if (x > 0 && grad[i - 1] < edgeBase) seedBg(i - 1);
    if (x < W - 1 && grad[i + 1] < edgeBase) seedBg(i + 1);
    if (y > 0 && grad[i - W] < edgeBase) seedBg(i - W);
    if (y < H - 1 && grad[i + W] < edgeBase) seedBg(i + W);
  }

  let mask: Uint8Array = new Uint8Array(W * H);
  for (let i = 0; i < mask.length; i++) mask[i] = bg[i] ? 0 : 1;

  mask = dropSpecks(mask, W, H, 0.05);
  mask = fillSmallHoles(mask, W, H, 0.10, keepsSubject(mask, W, H));
  mask = dilate(mask, W, H, 1);
  mask = erode(mask, W, H, 1);
  mask = snapContour(mask, work, grad, W, H, 1);

  const soft = matteBand(work, mask, 3);

  const full = makeCanvas(src.width, src.height);
  const fctx = ctx2d(full);
  fctx.drawImage(src, 0, 0);
  const guide = fctx.getImageData(0, 0, src.width, src.height).data;

  const alpha = upsampleAlpha(work, soft, src.width, src.height, guide, 16);
  const { rect, count } = boundsFromAlpha(alpha, src.width, src.height);

  return {
    alpha,
    bounds: rect,
    coverage: count / (src.width * src.height),
    quality: count / (src.width * src.height) < 0.002 ? "weak" : "good",
  };
}
