// Generates the SnapSmart app icon as a 1024x1024 PNG without external deps.
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";

const S = 1024;
const buf = Buffer.alloc(S * S * 4, 0);

function set(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= S || y >= S) return;
  const i = (y * S + x) * 4;
  const sa = a / 255;
  const da = buf[i + 3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa === 0) return;
  buf[i] = (r * sa + buf[i] * da * (1 - sa)) / oa;
  buf[i + 1] = (g * sa + buf[i + 1] * da * (1 - sa)) / oa;
  buf[i + 2] = (b * sa + buf[i + 2] * da * (1 - sa)) / oa;
  buf[i + 3] = oa * 255;
}

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// rounded-square mask with anti-aliasing
const R = 230;
function sdRoundRect(x, y, w, h, r) {
  const dx = Math.abs(x - w / 2) - (w / 2 - r);
  const dy = Math.abs(y - h / 2) - (h / 2 - r);
  const ax = Math.max(dx, 0);
  const ay = Math.max(dy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(dx, dy), 0) - r;
}

// background gradient
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const d = sdRoundRect(x + 0.5, y + 0.5, S, S, R);
    const alpha = clamp01(0.5 - d) * 255;
    if (alpha <= 0) continue;
    const t = clamp01((x / S) * 0.45 + (y / S) * 0.55);
    const r = lerp(96, 37, t);
    const g = lerp(133, 99, t);
    const b = lerp(255, 235, t);
    set(x, y, r, g, b, alpha);
  }
}

// soft top highlight
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const d = sdRoundRect(x + 0.5, y + 0.5, S, S, R);
    if (d > 0) continue;
    const t = clamp01(1 - y / (S * 0.55));
    set(x, y, 255, 255, 255, 22 * t * t);
  }
}

// white capture brackets
const pad = 212;
const len = 168;
const th = 52;
function rect(x0, y0, x1, y1, color) {
  for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
    for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
      // simple AA via 4x supersample
      let hits = 0;
      for (let sy = 0; sy < 2; sy++)
        for (let sx = 0; sx < 2; sx++) {
          const px = x + (sx + 0.5) / 2;
          const py = y + (sy + 0.5) / 2;
          if (px >= x0 && px <= x1 && py >= y0 && py <= y1) hits++;
        }
      if (hits) set(x, y, color[0], color[1], color[2], (color[3] * hits) / 4);
    }
  }
}

const W = [255, 255, 255, 255];
const L = pad;
const T = pad;
const Rr = S - pad;
const B = S - pad;
const rr = 26;

// top-left
rect(L, T, L + len, T + th, W);
rect(L, T, L + th, T + len, W);
// top-right
rect(Rr - len, T, Rr, T + th, W);
rect(Rr - th, T, Rr, T + len, W);
// bottom-left
rect(L, B - th, L + len, B, W);
rect(L, B - len, L + th, B, W);
// bottom-right
rect(Rr - len, B - th, Rr, B, W);
rect(Rr - th, B - len, Rr, B, W);

// center sparkle (four-point star)
const cx = S / 2;
const cy = S / 2;
const spikes = [
  [0, -104, 30],
  [0, 104, 30],
  [-104, 0, 30],
  [104, 0, 30],
];
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const dx = x - cx;
    const dy = y - cy;
    const r = Math.hypot(dx, dy);
    if (r > 130) continue;
    // star field: |x|^0.6 + |y|^0.6 <= k
    const k = Math.pow(Math.abs(dx), 0.55) + Math.pow(Math.abs(dy), 0.55);
    const edge = Math.pow(70, 0.55);
    const a = clamp01((edge - k) / 8);
    if (a > 0) set(x, y, 255, 255, 255, 255 * a);
  }
}
void rr;
void spikes;

// ---- PNG encode
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, "ascii");
  const body = Buffer.concat([t, data]);
  const crcTable = chunk.table || (chunk.table = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
    return table;
  })());
  let crc = -1;
  for (const b of body) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
  const c = Buffer.alloc(4);
  c.writeUInt32BE((crc ^ -1) >>> 0);
  return Buffer.concat([len, body, c]);
}

const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  buf.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8;
ihdr[9] = 6;
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

mkdirSync("src-tauri/icons", { recursive: true });
writeFileSync("src-tauri/icons/source.png", png);
console.log("icon written", png.length, "bytes");
