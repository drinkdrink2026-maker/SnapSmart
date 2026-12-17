export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2D context unavailable");
  return ctx;
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片加载失败"));
    img.src = src;
  });
}

export async function dataUrlToCanvas(url: string): Promise<HTMLCanvasElement> {
  const img = await loadImage(url);
  const c = makeCanvas(img.naturalWidth, img.naturalHeight);
  ctx2d(c).drawImage(img, 0, 0);
  return c;
}

export function canvasToDataUrl(c: HTMLCanvasElement, type = "image/png", quality = 0.95): string {
  return c.toDataURL(type, quality);
}

export function crop(c: HTMLCanvasElement, x: number, y: number, w: number, h: number): HTMLCanvasElement {
  const out = makeCanvas(w, h);
  ctx2d(out).drawImage(c, x, y, w, h, 0, 0, w, h);
  return out;
}

export function makeThumb(c: HTMLCanvasElement, max = 240): string {
  const scale = Math.min(1, max / Math.max(c.width, c.height));
  const out = makeCanvas(c.width * scale, c.height * scale);
  const ctx = ctx2d(out);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(c, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

/** Apply an alpha mask (same dimensions as the canvas) to a copy of the canvas. */
export function applyAlpha(src: HTMLCanvasElement, alpha: Uint8ClampedArray): HTMLCanvasElement {
  const out = makeCanvas(src.width, src.height);
  const ctx = ctx2d(out);
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, out.width, out.height);
  for (let i = 0, p = 3; i < alpha.length; i++, p += 4) {
    img.data[p] = Math.min(img.data[p], alpha[i]);
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/** Bounding box of pixels whose alpha is above `threshold`. */
export function alphaBounds(alpha: Uint8ClampedArray, w: number, h: number, threshold = 8) {
  let minX = w,
    minY = h,
    maxX = -1,
    maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (alpha[row + x] > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, w, h };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

export function isBlankCanvas(c: HTMLCanvasElement): boolean {
  const { width, height } = c;
  if (!width || !height) return true;
  const data = ctx2d(c).getImageData(0, 0, width, height).data;
  const r0 = data[0],
    g0 = data[1],
    b0 = data[2];
  for (let i = 4; i < data.length; i += 4 * 37) {
    if (Math.abs(data[i] - r0) > 6 || Math.abs(data[i + 1] - g0) > 6 || Math.abs(data[i + 2] - b0) > 6) {
      return false;
    }
  }
  return true;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function timeAgo(iso: string, lang: "zh" | "en" = "zh"): string {
  const ts = new Date(iso).getTime();
  if (!ts) return "";
  const d = Date.now() - ts;
  const m = Math.floor(d / 60000);
  if (lang === "en") {
    if (m < 1) return "just now";
    if (m < 60) return `${m} min ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h} h ago`;
    const day = Math.floor(h / 24);
    if (day < 30) return `${day} d ago`;
    return new Date(ts).toLocaleDateString("en-US");
  }
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const day = Math.floor(h / 24);
  if (day < 30) return `${day} 天前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}
