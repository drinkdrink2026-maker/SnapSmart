/**
 * Offscreen canvas shim + pixel-level smoke test for the smart-selection
 * pipeline. Bundled with esbuild and run under Node so the algorithm is
 * verified against known geometry instead of "it compiles, ship it".
 */

interface FakeImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

class FakeCtx {
  canvas: any;
  imageSmoothingQuality = "low";
  imageSmoothingEnabled = true;
  constructor(canvas: any) {
    this.canvas = canvas;
  }

  getImageData(x: number, y: number, w: number, h: number): FakeImageData {
    const out = new Uint8ClampedArray(w * h * 4);
    const src = this.canvas.pixels;
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const sx = x + xx;
        const sy = y + yy;
        const di = (yy * w + xx) * 4;
        if (sx < 0 || sy < 0 || sx >= this.canvas.width || sy >= this.canvas.height) {
          out[di] = out[di + 1] = out[di + 2] = 0;
          out[di + 3] = 255;
          continue;
        }
        const si = (sy * this.canvas.width + sx) * 4;
        out[di] = src[si];
        out[di + 1] = src[si + 1];
        out[di + 2] = src[si + 2];
        out[di + 3] = src[si + 3];
      }
    }
    return { data: out, width: w, height: h };
  }

  putImageData(img: FakeImageData, x: number, y: number) {
    const dst = this.canvas.pixels;
    for (let yy = 0; yy < img.height; yy++) {
      for (let xx = 0; xx < img.width; xx++) {
        const si = (yy * img.width + xx) * 4;
        const dx = x + xx;
        const dy = y + yy;
        if (dx < 0 || dy < 0 || dx >= this.canvas.width || dy >= this.canvas.height) continue;
        const di = (dy * this.canvas.width + dx) * 4;
        dst[di] = img.data[si];
        dst[di + 1] = img.data[si + 1];
        dst[di + 2] = img.data[si + 2];
        dst[di + 3] = img.data[si + 3];
      }
    }
  }

  /** Nearest-neighbour drawImage — good enough for a deterministic harness. */
  drawImage(src: any, dx: number, dy: number, dw?: number, dh?: number) {
    const sw = src.width;
    const sh = src.height;
    const tw = dw ?? sw;
    const th = dh ?? sh;
    const dst = this.canvas.pixels;
    for (let y = 0; y < th; y++) {
      const sy = Math.min(sh - 1, Math.floor((y / th) * sh));
      for (let x = 0; x < tw; x++) {
        const sx = Math.min(sw - 1, Math.floor((x / tw) * sw));
        const si = (sy * sw + sx) * 4;
        const di = ((dy + y) * this.canvas.width + (dx + x)) * 4;
        if (di < 0 || di + 3 >= dst.length) continue;
        dst[di] = src.pixels[si];
        dst[di + 1] = src.pixels[si + 1];
        dst[di + 2] = src.pixels[si + 2];
        dst[di + 3] = src.pixels[si + 3];
      }
    }
  }
}

class FakeCanvas {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  private ctx: FakeCtx;
  constructor() {
    this.width = 0;
    this.height = 0;
    this.pixels = new Uint8ClampedArray(0);
    this.ctx = new FakeCtx(this);
  }
  getContext() {
    // resizing invalidates the backing store, mirroring the real element
    const need = this.width * this.height * 4;
    if (this.pixels.length !== need) this.pixels = new Uint8ClampedArray(need);
    return this.ctx;
  }
  set width_(v: number) {}
}

// `width`/`height` are plain fields; makeCanvas assigns them then calls
// getContext, so we resize lazily there.
function installDom() {
  (globalThis as any).document = {
    createElement(tag: string) {
      if (tag !== "canvas") throw new Error("only canvas is supported");
      return new FakeCanvas();
    },
  };
}

/* ------------------------------------------------------------------ tests */

type Case = {
  name: string;
  w: number;
  h: number;
  paint: (px: Uint8ClampedArray, w: number, h: number) => void;
  seed: { x: number; y: number };
  check: (r: { coverage: number; bounds: any; alpha: Uint8ClampedArray }, w: number, h: number) => string | null;
};

function solidRect(px: Uint8ClampedArray, w: number, x0: number, y0: number, rw: number, rh: number, c: number[]) {
  for (let y = y0; y < y0 + rh; y++) {
    for (let x = x0; x < x0 + rw; x++) {
      const i = (y * w + x) * 4;
      px[i] = c[0];
      px[i + 1] = c[1];
      px[i + 2] = c[2];
      px[i + 3] = 255;
    }
  }
}

function disc(px: Uint8ClampedArray, w: number, cx: number, cy: number, r: number, c: number[]) {
  for (let y = cy - r; y <= cy + r; y++) {
    for (let x = cx - r; x <= cx + r; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      const i = (y * w + x) * 4;
      px[i] = c[0];
      px[i + 1] = c[1];
      px[i + 2] = c[2];
      px[i + 3] = 255;
    }
  }
}

/** Separable 3-pass box blur (approximates Gaussian blur of given sigma) on RGBA pixels. */
function blurRgba(px: Uint8ClampedArray, w: number, h: number, radius: number) {
  const tmp = new Uint8ClampedArray(px.length);
  for (let pass = 0; pass < 3; pass++) {
    // horizontal
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, cnt = 0;
        for (let dx = -radius; dx <= radius; dx++) {
          const xx = Math.max(0, Math.min(w - 1, x + dx));
          const i = (y * w + xx) * 4;
          r += px[i]; g += px[i + 1]; b += px[i + 2]; cnt++;
        }
        const di = (y * w + x) * 4;
        tmp[di] = Math.round(r / cnt);
        tmp[di + 1] = Math.round(g / cnt);
        tmp[di + 2] = Math.round(b / cnt);
        tmp[di + 3] = 255;
      }
    }
    // vertical
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, cnt = 0;
        for (let dy = -radius; dy <= radius; dy++) {
          const yy = Math.max(0, Math.min(h - 1, y + dy));
          const i = (yy * w + x) * 4;
          r += tmp[i]; g += tmp[i + 1]; b += tmp[i + 2]; cnt++;
        }
        const di = (y * w + x) * 4;
        px[di] = Math.round(r / cnt);
        px[di + 1] = Math.round(g / cnt);
        px[di + 2] = Math.round(b / cnt);
        px[di + 3] = 255;
      }
    }
  }
}

/** Intersection over Union against a ground-truth binary mask. */
function maskIoU(alpha: Uint8ClampedArray, gt: Uint8Array): number {
  let inter = 0, union = 0;
  for (let i = 0; i < gt.length; i++) {
    const pred = alpha[i] >= 128 ? 1 : 0;
    const g = gt[i];
    if (pred && g) inter++;
    if (pred || g) union++;
  }
  return union ? inter / union : 0;
}

function makeCanvas(w: number, h: number): any {
  const c = new FakeCanvas();
  c.width = w;
  c.height = h;
  c.pixels = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    c.pixels[p] = 255;
    c.pixels[p + 1] = 255;
    c.pixels[p + 2] = 255;
    c.pixels[p + 3] = 255;
  }
  return c;
}

async function main() {
  installDom();
  const { segmentFromSeed, removeBackground } = await import("../src/lib/smart");

  const cases: Case[] = [
    {
      name: "白底上的红色圆",
      w: 400,
      h: 300,
      paint: (px, w) => disc(px, w, 200, 150, 80, [220, 40, 40]),
      seed: { x: 200, y: 150 },
      check: (r, w, h) => {
        const expected = (Math.PI * 80 * 80) / (w * h);
        if (Math.abs(r.coverage - expected) > 0.035)
          return `覆盖率 ${r.coverage.toFixed(3)} 期望约 ${expected.toFixed(3)}`;
        if (Math.abs(r.bounds.x - 120) > 6 || Math.abs(r.bounds.y - 70) > 6)
          return `包围盒起点 ${r.bounds.x},${r.bounds.y} 期望约 120,70`;
        if (Math.abs(r.bounds.w - 161) > 8 || Math.abs(r.bounds.h - 161) > 8)
          return `包围盒尺寸 ${r.bounds.w}x${r.bounds.h} 期望约 161x161`;
        const center = r.alpha[150 * w + 200];
        const corner = r.alpha[2 * w + 2];
        if (center < 240) return `中心 alpha=${center} 应为实心`;
        if (corner > 12) return `角落 alpha=${corner} 应为透明`;
        return null;
      },
    },
    {
      name: "灰色渐变背景上的深色方块（渐变不泄漏）",
      w: 360,
      h: 240,
      paint: (px, w, h) => {
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const v = 180 + Math.round((x / w) * 70);
            const i = (y * w + x) * 4;
            px[i] = px[i + 1] = px[i + 2] = v;
          }
        }
        solidRect(px, w, 140, 80, 80, 80, [30, 30, 30]);
      },
      seed: { x: 180, y: 120 },
      check: (r, w, h) => {
        const expected = (80 * 80) / (w * h);
        if (Math.abs(r.coverage - expected) > 0.02)
          return `覆盖率 ${r.coverage.toFixed(3)} 期望约 ${expected.toFixed(3)}（疑似泄漏到背景）`;
        if (Math.abs(r.bounds.w - 80) > 6) return `宽度 ${r.bounds.w} 期望 80`;
        return null;
      },
    },
    {
      name: "主体内部的小孔保留 / 小噪点剔除",
      w: 300,
      h: 300,
      paint: (px, w) => {
        solidRect(px, w, 60, 60, 180, 180, [60, 120, 200]);
        // 大孔（应当保留）
        solidRect(px, w, 110, 110, 60, 60, [255, 255, 255]);
        // 远处小噪点（应当剔除）
        solidRect(px, w, 5, 5, 3, 3, [60, 120, 200]);
      },
      seed: { x: 70, y: 70 },
      check: (r, w, h) => {
        const hole = r.alpha[140 * w + 140];
        if (hole > 30) return `大孔 alpha=${hole} 应保留为透明`;
        const speck = r.alpha[6 * w + 6];
        if (speck > 30) return `噪点 alpha=${speck} 应被剔除`;
        const body = r.alpha[70 * w + 70];
        if (body < 240) return `主体 alpha=${body} 应为实心`;
        return null;
      },
    },
    {
      name: "低对比主体（浅灰压深灰）仍可分",
      w: 320,
      h: 240,
      paint: (px, w) => {
        for (let y = 0; y < 240; y++) {
          for (let x = 0; x < 320; x++) {
            const i = (y * 320 + x) * 4;
            px[i] = px[i + 1] = px[i + 2] = 205;
          }
        }
        solidRect(px, w, 110, 70, 100, 100, [150, 150, 150]);
      },
      seed: { x: 160, y: 120 },
      check: (r, w) => {
        const expected = (100 * 100) / (320 * 240);
        if (Math.abs(r.coverage - expected) > 0.03)
          return `覆盖率 ${r.coverage.toFixed(3)} 期望约 ${expected.toFixed(3)}`;
        if (r.alpha[120 * w + 160] < 220) return "主体中心不够实心";
        return null;
      },
    },
  ];

  let failed = 0;
  for (const c of cases) {
    const src = makeCanvas(c.w, c.h);
    c.paint(src.pixels, c.w, c.h);
    const t0 = Date.now();
    const res = segmentFromSeed(src, c.seed, { tolerance: 34, edgeSensitivity: 55 });
    const ms = Date.now() - t0;
    const err = c.check(res, c.w, c.h);
    if (err) {
      failed++;
      console.log(`✗ ${c.name}  (${ms}ms)\n    ${err}`);
    } else {
      console.log(`✓ ${c.name}  (${ms}ms) coverage=${res.coverage.toFixed(3)} bounds=${res.bounds.w}x${res.bounds.h}`);
    }
  }

  // ---------------------------------------------------------------- gradient
  // The real-world failure the user reported: a product sitting on a soft
  // gradient backdrop. The backdrop must be selectable end to end (it spans
  // ~35 Lab units from lit to shadowed) while the product itself must stay out.
  {
    const W = 420;
    const H = 320;
    const src = makeCanvas(W, H);

    // vertical gradient backdrop: RGB 235 -> 178, roughly 22 Lab units of drift
    for (let y = 0; y < H; y++) {
      const t = y / (H - 1);
      const v = Math.round(235 - t * 57);
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        src.pixels[i] = v;
        src.pixels[i + 1] = v;
        src.pixels[i + 2] = v + 6;
        src.pixels[i + 3] = 255;
      }
    }
    // product: a dark warm box in the middle, clearly different material
    solidRect(src.pixels, W, 160, 110, 100, 100, [58, 44, 38]);

    // seed on the *bright* end of the gradient — the old global gate stopped
    // about a third of the way down and left the shadowed half unselected
    const t0 = Date.now();
    const res = segmentFromSeed(src, { x: 30, y: 12 }, { tolerance: 34, edgeSensitivity: 55 });
    const ms = Date.now() - t0;

    // Clicking the backdrop means "give me the product" (magic-wand + invert),
    // so the expected result is the 100x100 product box, not the backdrop.
    const expected = (100 * 100) / (W * H);
    const coverageOk = Math.abs(res.coverage - expected) < 0.05;

    const at = (x: number, y: number) => res.alpha[y * W + x];
    // the product must be fully selected...
    const productOk = at(210, 160) > 200 && at(165, 115) > 200 && at(255, 205) > 200;
    // ...and every corner of the gradient backdrop must be left out
    const topOk = at(40, 8) < 40;
    const bottomOk = at(40, H - 8) < 40;
    const midOk = at(40, Math.round(H / 2)) < 40;

    if (coverageOk && topOk && bottomOk && midOk && productOk) {
      console.log(`✓ 渐变背景点选反选出产品 (${ms}ms) coverage=${res.coverage.toFixed(3)} 期望约 ${expected.toFixed(3)}`);
    } else {
      failed++;
      console.log(
        `✗ 渐变背景可完整选中 coverage=${res.coverage.toFixed(3)} 期望约 ${expected.toFixed(3)} ` +
          `top=${at(40, 8)} mid=${at(40, Math.round(H / 2))} bottom=${at(40, H - 8)} product=${at(210, 160)}`
      );
    }
  }

  // Same scene, but seeded on the *dark* end — the drift budget must work in
  // both directions, not just from light to dark.
  {
    const W = 420;
    const H = 320;
    const src = makeCanvas(W, H);
    for (let y = 0; y < H; y++) {
      const t = y / (H - 1);
      const v = Math.round(235 - t * 57);
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        src.pixels[i] = v;
        src.pixels[i + 1] = v;
        src.pixels[i + 2] = v + 6;
        src.pixels[i + 3] = 255;
      }
    }
    solidRect(src.pixels, W, 160, 110, 100, 100, [58, 44, 38]);

    const res = segmentFromSeed(src, { x: 30, y: H - 12 }, { tolerance: 34, edgeSensitivity: 55 });
    const at = (x: number, y: number) => res.alpha[y * W + x];
    const ok = at(210, 160) > 200 && at(40, 8) < 40 && at(40, H - 8) < 40;
    if (ok) console.log(`✓ 从暗端起选同样能反选出产品`);
    else {
      failed++;
      console.log(`✗ 从暗端起选失败 product=${at(210, 160)} top=${at(40, 8)} bottom=${at(40, H - 8)}`);
    }
  }

  // A gradient that ends in a *different colour family* must still be bounded:
  // the drift budget stops the flood before it reaches the neighbouring object.
  {
    const W = 400;
    const H = 260;
    const src = makeCanvas(W, H);
    // left half: neutral gradient; right half: strong blue block
    for (let y = 0; y < H; y++) {
      const t = y / (H - 1);
      const v = Math.round(240 - t * 40);
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        if (x < 200) {
          src.pixels[i] = v;
          src.pixels[i + 1] = v;
          src.pixels[i + 2] = v;
        } else {
          src.pixels[i] = 40;
          src.pixels[i + 1] = 70;
          src.pixels[i + 2] = 200;
        }
        src.pixels[i + 3] = 255;
      }
    }
    const res = segmentFromSeed(src, { x: 60, y: 130 }, { tolerance: 34, edgeSensitivity: 55 });
    const at = (x: number, y: number) => res.alpha[y * W + x];
    const ok = at(60, 130) > 200 && at(340, 130) < 40;
    if (ok) console.log(`✓ 漂移预算不越过异色物体边界`);
    else {
      failed++;
      console.log(`✗ 漂移泄漏到异色物体 left=${at(60, 130)} right=${at(340, 130)}`);
    }
  }

  // Clicking the product and clicking the backdrop must agree. Without the
  // geometric side test, seeding on the backdrop returns the backdrop and
  // seeding on the product returns the product — two different answers to the
  // same question, which is what made gradient scenes feel broken.
  {
    const W = 420;
    const H = 320;
    const make = () => {
      const c = makeCanvas(W, H);
      for (let y = 0; y < H; y++) {
        const t = y / (H - 1);
        const v = Math.round(235 - t * 57);
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          c.pixels[i] = v;
          c.pixels[i + 1] = v;
          c.pixels[i + 2] = v + 6;
          c.pixels[i + 3] = 255;
        }
      }
      solidRect(c.pixels, W, 160, 110, 100, 100, [58, 44, 38]);
      return c;
    };
    const seeds = [
      { x: 30, y: 12 },
      { x: 30, y: H - 12 },
      { x: 210, y: 160 },
      { x: 165, y: 115 },
    ];
    const results = seeds.map((s) => segmentFromSeed(make(), s, { tolerance: 34, edgeSensitivity: 55 }));
    const box = results[0].bounds;
    const same = results.every(
      (r) =>
        Math.abs(r.bounds.x - box.x) <= 2 &&
        Math.abs(r.bounds.y - box.y) <= 2 &&
        Math.abs(r.bounds.w - box.w) <= 2 &&
        Math.abs(r.bounds.h - box.h) <= 2
    );
    const ok = same && Math.abs(box.x - 160) <= 3 && Math.abs(box.w - 100) <= 4;
    if (ok) console.log(`✓ 点背景与点产品结果一致 bounds=${box.x},${box.y} ${box.w}x${box.h}`);
    else {
      failed++;
      console.log(`✗ 两种点选结果不一致 ${results.map((r) => `${r.bounds.x},${r.bounds.y} ${r.bounds.w}x${r.bounds.h}`).join(" | ")}`);
    }
  }

  // ------------------------------------------------------- realistic product
  // A shot closer to a real e-commerce listing: radial gradient with a
  // vignette, a product whose own surface is shaded, and a soft drop shadow
  // bleeding into the backdrop. This is what the user's screenshots looked
  // like, and it broke two earlier versions of the side test:
  //   - the vignette never reaches the frame border, so a border-based test
  //     called the backdrop a "subject" and returned the whole frame;
  //   - the shadow bridges product and backdrop, so after the invert the mask
  //     grew thin tentacles that stretched the bounds back to the frame.
  {
    const W = 600;
    const H = 420;
    const PX = 220;
    const PY = 120;
    const PW = 170;
    const PH = 190;

    const make = () => {
      const c = makeCanvas(W, H);
      const px = c.pixels;
      // radial gradient, warm centre falling off to cool dark corners
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const d = Math.hypot((x - W * 0.42) / W, (y - H * 0.4) / H) / 0.72;
          const t = Math.min(1, d);
          px[i] = Math.round(232 - t * 78);
          px[i + 1] = Math.round(226 - t * 74);
          px[i + 2] = Math.round(214 - t * 66);
          px[i + 3] = 255;
        }
      }
      // soft shadow: blurred rounded box offset down-right
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const dx = Math.max(PX + 18 - x, 0, x - (PX + PW + 18));
          const dy = Math.max(PY + 26 - y, 0, y - (PY + PH + 26));
          const dist = Math.hypot(dx, dy);
          if (dist > 46) continue;
          const k = Math.pow(1 - dist / 46, 2) * 0.5;
          const i = (y * W + x) * 4;
          px[i] = Math.round(px[i] * (1 - k));
          px[i + 1] = Math.round(px[i + 1] * (1 - k));
          px[i + 2] = Math.round(px[i + 2] * (1 - k));
        }
      }
      // product with its own vertical shading
      for (let y = PY; y < PY + PH; y++) {
        const ty = (y - PY) / (PH - 1);
        for (let x = PX; x < PX + PW; x++) {
          const tx = (x - PX) / (PW - 1);
          const shade = 1 - ty * 0.42 + Math.sin(tx * Math.PI) * 0.1;
          const i = (y * W + x) * 4;
          px[i] = Math.round(64 * shade);
          px[i + 1] = Math.round(96 * shade);
          px[i + 2] = Math.round(150 * shade);
          px[i + 3] = 255;
        }
      }
      return c;
    };

    // Every parameter combination the settings sliders can produce must agree.
    const failures: string[] = [];
    for (const edge of [15, 25, 40, 55, 70, 85]) {
      for (const tol of [34, 50]) {
        const r = segmentFromSeed(make(), { x: 40, y: 30 }, { tolerance: tol, edgeSensitivity: edge });
        const b = r.bounds;
        // must contain the product, may extend into its own shadow
        const contains =
          b.x <= PX + 8 && b.y <= PY + 8 && b.x + b.w >= PX + PW - 8 && b.y + b.h >= PY + PH - 8;
        const notRunaway = b.w <= PW * 1.6 && b.h <= PH * 1.65;
        if (!contains || !notRunaway) {
          failures.push(`edge=${edge} tol=${tol} -> ${b.x},${b.y} ${b.w}x${b.h}`);
        }
      }
    }
    if (!failures.length) {
      console.log(`✓ 真实电商图（径向渐变+暗角+软阴影）12 组参数均抠出产品`);
    } else {
      failed++;
      console.log(`✗ 真实电商图有 ${failures.length} 组参数失败\n    ${failures.join("\n    ")}`);
    }
  }

  // A subject with a large hole must not be mistaken for a selected backdrop.
  // The mug-handle case: the hole is enclosed, but the mask is not most of the
  // frame, so no invert may fire.
  {
    const W = 300;
    const H = 300;
    const src = makeCanvas(W, H);
    // white backdrop
    for (let i = 0; i < src.pixels.length; i += 4) {
      src.pixels[i] = src.pixels[i + 1] = src.pixels[i + 2] = 250;
      src.pixels[i + 3] = 255;
    }
    // ring: outer 180x180 minus an inner 100x100 hole, i.e. 28% of the frame
    solidRect(src.pixels, W, 60, 60, 180, 180, [40, 90, 170]);
    solidRect(src.pixels, W, 100, 100, 100, 100, [250, 250, 250]);

    const r = segmentFromSeed(src, { x: 70, y: 70 }, { tolerance: 34, edgeSensitivity: 55 });
    const hole = r.alpha[150 * W + 150];
    const body = r.alpha[70 * W + 70];
    const b = r.bounds;
    const ok = hole < 40 && body > 240 && Math.abs(b.x - 60) <= 4 && Math.abs(b.w - 180) <= 8;
    if (ok) {
      console.log(`✓ 环形主体（大孔）不被误判为背景 bounds=${b.x},${b.y} ${b.w}x${b.h}`);
    } else {
      failed++;
      console.log(`✗ 环形主体被误判 hole=${hole} body=${body} bounds=${b.x},${b.y} ${b.w}x${b.h}`);
    }
  }

  // removeBackground smoke test
  {
    const src = makeCanvas(300, 200);
    disc(src.pixels, 300, 150, 100, 55, [200, 30, 30]);
    const t0 = Date.now();
    const res = removeBackground(src, 30);
    const ms = Date.now() - t0;
    const expected = (Math.PI * 55 * 55) / (300 * 200);
    const ok = Math.abs(res.coverage - expected) < 0.04 && res.alpha[100 * 300 + 150] > 230;
    if (ok) console.log(`✓ 一键去背景 (${ms}ms) coverage=${res.coverage.toFixed(3)}`);
    else {
      failed++;
      console.log(`✗ 一键去背景 coverage=${res.coverage.toFixed(3)} 期望约 ${expected.toFixed(3)} center=${res.alpha[100 * 300 + 150]}`);
    }
  }

  // ------------------------------------------------ blurry & difficult cases
  // 1) Heavily blurred boundary (bokeh / out-of-focus subject, blur radius ~6px)
  {
    const W = 400;
    const H = 300;
    const src = makeCanvas(W, H);
    for (let i = 0; i < W * H; i++) {
      src.pixels[i * 4] = 228;
      src.pixels[i * 4 + 1] = 232;
      src.pixels[i * 4 + 2] = 238;
      src.pixels[i * 4 + 3] = 255;
    }
    const gt = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if ((x - 200) ** 2 + (y - 150) ** 2 <= 75 * 75) {
          gt[y * W + x] = 1;
          const i = (y * W + x) * 4;
          src.pixels[i] = 75;
          src.pixels[i + 1] = 115;
          src.pixels[i + 2] = 165;
        }
      }
    }
    blurRgba(src.pixels, W, H, 6);
    const t0 = Date.now();
    const res = segmentFromSeed(src, { x: 200, y: 150 }, { tolerance: 34, edgeSensitivity: 55 });
    const ms = Date.now() - t0;
    const iou = maskIoU(res.alpha, gt);
    const edgeMid = res.alpha[150 * W + 275]; // right on blurred perimeter
    const bgCorner = res.alpha[10 * W + 10];
    const center = res.alpha[150 * W + 200];
    const ok = iou >= 0.90 && center > 240 && bgCorner < 15 && edgeMid > 30 && edgeMid < 235;
    if (ok) {
      console.log(`✓ 重度模糊边界主体 (${ms}ms) IoU=${iou.toFixed(3)} edgeAlpha=${edgeMid}`);
    } else {
      failed++;
      console.log(`✗ 重度模糊边界主体 IoU=${iou.toFixed(3)} center=${center} edgeAlpha=${edgeMid} bg=${bgCorner}`);
    }
  }

  // 2) Low-contrast blurry subject (~10 Lab contrast + Gaussian blur r=5)
  {
    const W = 400;
    const H = 300;
    const src = makeCanvas(W, H);
    for (let i = 0; i < W * H; i++) {
      src.pixels[i * 4] = 222;
      src.pixels[i * 4 + 1] = 224;
      src.pixels[i * 4 + 2] = 228;
      src.pixels[i * 4 + 3] = 255;
    }
    const gt = new Uint8Array(W * H);
    for (let y = 75; y < 225; y++) {
      for (let x = 125; x < 275; x++) {
        gt[y * W + x] = 1;
        const i = (y * W + x) * 4;
        src.pixels[i] = 194;
        src.pixels[i + 1] = 188;
        src.pixels[i + 2] = 178;
      }
    }
    blurRgba(src.pixels, W, H, 5);
    const t0 = Date.now();
    const res = segmentFromSeed(src, { x: 200, y: 150 }, { tolerance: 34, edgeSensitivity: 55 });
    const ms = Date.now() - t0;
    const iou = maskIoU(res.alpha, gt);
    const ok = iou >= 0.85 && res.alpha[150 * W + 200] > 235 && res.alpha[10 * W + 10] < 15;
    if (ok) {
      console.log(`✓ 低对比度+模糊边缘主体 (${ms}ms) IoU=${iou.toFixed(3)}`);
    } else {
      failed++;
      console.log(`✗ 低对比度+模糊边缘主体 IoU=${iou.toFixed(3)} coverage=${res.coverage.toFixed(3)} bg=${res.alpha[10 * W + 10]}`);
    }
  }

  // 3) Isoluminant blurry colour boundary (same brightness L, different hue, blurred)
  {
    const W = 380;
    const H = 280;
    const src = makeCanvas(W, H);
    for (let i = 0; i < W * H; i++) {
      // muted rose, L ~ 61
      src.pixels[i * 4] = 174;
      src.pixels[i * 4 + 1] = 136;
      src.pixels[i * 4 + 2] = 152;
      src.pixels[i * 4 + 3] = 255;
    }
    const gt = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if ((x - 190) ** 2 + (y - 140) ** 2 <= 68 * 68) {
          gt[y * W + x] = 1;
          const i = (y * W + x) * 4;
          // muted sage green, L ~ 62 (nearly identical brightness!)
          src.pixels[i] = 122;
          src.pixels[i + 1] = 162;
          src.pixels[i + 2] = 134;
        }
      }
    }
    blurRgba(src.pixels, W, H, 5);
    const t0 = Date.now();
    const res = segmentFromSeed(src, { x: 190, y: 140 }, { tolerance: 34, edgeSensitivity: 55 });
    const ms = Date.now() - t0;
    const iou = maskIoU(res.alpha, gt);
    const ok = iou >= 0.88 && res.alpha[140 * W + 190] > 235 && res.alpha[10 * W + 10] < 15;
    if (ok) {
      console.log(`✓ 等亮度异色+模糊边界 (${ms}ms) IoU=${iou.toFixed(3)}`);
    } else {
      failed++;
      console.log(`✗ 等亮度异色+模糊边界 IoU=${iou.toFixed(3)} coverage=${res.coverage.toFixed(3)} bg=${res.alpha[10 * W + 10]}`);
    }
  }

  // 4) Blurry subject inside a screenshot that ALSO contains crisp high-contrast UI chrome
  {
    const W = 440;
    const H = 320;
    const src = makeCanvas(W, H);
    for (let i = 0; i < W * H; i++) {
      src.pixels[i * 4] = 238;
      src.pixels[i * 4 + 1] = 238;
      src.pixels[i * 4 + 2] = 242;
      src.pixels[i * 4 + 3] = 255;
    }
    const gt = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if ((x - 240) ** 2 + (y - 180) ** 2 <= 68 * 68) {
          gt[y * W + x] = 1;
          const i = (y * W + x) * 4;
          src.pixels[i] = 175;
          src.pixels[i + 1] = 160;
          src.pixels[i + 2] = 152;
        }
      }
    }
    blurRgba(src.pixels, W, H, 5);
    // Paint crisp high-contrast UI toolbar stripes at top (creates huge sharp gradients)
    for (let x = 10; x < 420; x += 12) {
      solidRect(src.pixels, W, x, 8, 6, 18, [12, 12, 18]);
    }
    const t0 = Date.now();
    const res = segmentFromSeed(src, { x: 240, y: 180 }, { tolerance: 34, edgeSensitivity: 55 });
    const ms = Date.now() - t0;
    const iou = maskIoU(res.alpha, gt);
    const ok = iou >= 0.85 && res.alpha[180 * W + 240] > 235 && res.alpha[50 * W + 50] < 15;
    if (ok) {
      console.log(`✓ 含锐利 UI 干扰的模糊主体 (${ms}ms) IoU=${iou.toFixed(3)}`);
    } else {
      failed++;
      console.log(`✗ 含锐利 UI 干扰的模糊主体 IoU=${iou.toFixed(3)} coverage=${res.coverage.toFixed(3)} bg=${res.alpha[50 * W + 50]}`);
    }
  }

  // 5) Multi-tone 3D-shaded subject with blurry outline (highlight + shadow + texture)
  {
    const W = 420;
    const H = 320;
    const src = makeCanvas(W, H);
    for (let y = 0; y < H; y++) {
      const v = 225 - Math.round((y / H) * 28);
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        src.pixels[i] = v;
        src.pixels[i + 1] = v + 2;
        src.pixels[i + 2] = v + 6;
        src.pixels[i + 3] = 255;
      }
    }
    const gt = new Uint8Array(W * H);
    const cx = 210, cy = 160, R = 78;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const dx = (x - cx) / R;
        const dy = (y - cy) / R;
        const r2 = dx * dx + dy * dy;
        if (r2 <= 1) {
          gt[y * W + x] = 1;
          const nz = Math.sqrt(Math.max(0, 1 - r2));
          // Directional lighting: bright top-left highlight, dark bottom-right shadow
          const light = Math.max(0.28, 0.55 - dx * 0.35 - dy * 0.35 + nz * 0.35);
          const grain = (((x * 13 + y * 29) % 11) - 5) * 1.4;
          const i = (y * W + x) * 4;
          src.pixels[i] = Math.max(0, Math.min(255, Math.round(180 * light + grain)));
          src.pixels[i + 1] = Math.max(0, Math.min(255, Math.round(92 * light + grain)));
          src.pixels[i + 2] = Math.max(0, Math.min(255, Math.round(68 * light + grain)));
        }
      }
    }
    blurRgba(src.pixels, W, H, 4);
    const t0 = Date.now();
    const res = segmentFromSeed(src, { x: cx, y: cy }, { tolerance: 34, edgeSensitivity: 55 });
    const ms = Date.now() - t0;
    const iou = maskIoU(res.alpha, gt);
    const ok = iou >= 0.85 && res.alpha[cy * W + cx] > 235 && res.alpha[10 * W + 10] < 15;
    if (ok) {
      console.log(`✓ 多明暗立体纹理+模糊轮廓主体 (${ms}ms) IoU=${iou.toFixed(3)}`);
    } else {
      failed++;
      console.log(`✗ 多明暗立体纹理+模糊轮廓主体 IoU=${iou.toFixed(3)} coverage=${res.coverage.toFixed(3)}`);
    }
  }

  // 6) Clicking the backdrop around a blurry-edged subject (invert path + guided matting)
  {
    const W = 400;
    const H = 300;
    const src = makeCanvas(W, H);
    for (let y = 0; y < H; y++) {
      const v = 232 - Math.round((y / H) * 32);
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        src.pixels[i] = v;
        src.pixels[i + 1] = v;
        src.pixels[i + 2] = v + 5;
        src.pixels[i + 3] = 255;
      }
    }
    const gt = new Uint8Array(W * H);
    for (let y = 85; y < 215; y++) {
      for (let x = 135; x < 265; x++) {
        gt[y * W + x] = 1;
        const i = (y * W + x) * 4;
        src.pixels[i] = 95;
        src.pixels[i + 1] = 80;
        src.pixels[i + 2] = 72;
      }
    }
    blurRgba(src.pixels, W, H, 5);
    const t0 = Date.now();
    const res = segmentFromSeed(src, { x: 25, y: 20 }, { tolerance: 34, edgeSensitivity: 55 });
    const ms = Date.now() - t0;
    const iou = maskIoU(res.alpha, gt);
    const ok = iou >= 0.90 && res.alpha[150 * W + 200] > 240 && res.alpha[20 * W + 25] < 15;
    if (ok) {
      console.log(`✓ 渐变背景点选反选模糊边缘产品 (${ms}ms) IoU=${iou.toFixed(3)}`);
    } else {
      failed++;
      console.log(`✗ 渐变背景点选反选模糊边缘产品 IoU=${iou.toFixed(3)} coverage=${res.coverage.toFixed(3)}`);
    }
  }

  // 7) removeBackground on a heavily blurred-edge subject
  {
    const W = 360;
    const H = 260;
    const src = makeCanvas(W, H);
    for (let i = 0; i < W * H; i++) {
      src.pixels[i * 4] = 240;
      src.pixels[i * 4 + 1] = 242;
      src.pixels[i * 4 + 2] = 246;
      src.pixels[i * 4 + 3] = 255;
    }
    const gt = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if ((x - 180) ** 2 + (y - 130) ** 2 <= 62 * 62) {
          gt[y * W + x] = 1;
          const i = (y * W + x) * 4;
          src.pixels[i] = 185;
          src.pixels[i + 1] = 92;
          src.pixels[i + 2] = 74;
        }
      }
    }
    blurRgba(src.pixels, W, H, 5);
    const t0 = Date.now();
    const res = removeBackground(src, 30);
    const ms = Date.now() - t0;
    const iou = maskIoU(res.alpha, gt);
    const ok = iou >= 0.90 && res.alpha[130 * W + 180] > 240 && res.alpha[8 * W + 8] < 15;
    if (ok) {
      console.log(`✓ 模糊边缘主体一键去背景 (${ms}ms) IoU=${iou.toFixed(3)}`);
    } else {
      failed++;
      console.log(`✗ 模糊边缘主体一键去背景 IoU=${iou.toFixed(3)} coverage=${res.coverage.toFixed(3)}`);
    }
  }

  // 4K performance check — the guided upsampler is the only full-res pass.
  {
    const W = 3840;
    const H = 2160;
    const src = makeCanvas(W, H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        // soft vertical gradient background
        const v = 200 + Math.round((y / H) * 40);
        src.pixels[i] = v;
        src.pixels[i + 1] = v;
        src.pixels[i + 2] = 235;
        src.pixels[i + 3] = 255;
      }
    }
    disc(src.pixels, W, 1900, 1080, 700, [30, 90, 200]);
    const t0 = Date.now();
    const res = segmentFromSeed(src, { x: 1900, y: 1080 }, { tolerance: 34 });
    const ms = Date.now() - t0;
    const expected = (Math.PI * 700 * 700) / (W * H);
    const ok = Math.abs(res.coverage - expected) < 0.03;
    console.log(`${ok ? "✓" : "✗"} 4K 性能 (${ms}ms) coverage=${res.coverage.toFixed(3)} 期望约 ${expected.toFixed(3)}`);
    if (!ok) failed++;
    if (ms > 3000) {
      console.log(`   注意：${ms}ms 偏慢，4K 下建议保留进度提示`);
    }
  }

  console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
