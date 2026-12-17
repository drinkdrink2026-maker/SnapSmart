import { ctx2d, makeCanvas } from "./image";

/**
 * A synthetic "screenshot" used when the app runs in a plain browser
 * (design review / UI work) instead of inside Tauri.
 */
export function demoShot(w = 1280, h = 760): string {
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c);

  // sky
  const sky = ctx.createLinearGradient(0, 0, w * 0.4, h);
  sky.addColorStop(0, "#8fb6e8");
  sky.addColorStop(0.45, "#a9c6ea");
  sky.addColorStop(1, "#c9d8ea");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // ground
  const ground = ctx.createLinearGradient(0, h * 0.72, 0, h);
  ground.addColorStop(0, "#8e9aa8");
  ground.addColorStop(1, "#5d6874");
  ctx.fillStyle = ground;
  ctx.fillRect(0, h * 0.78, w, h * 0.22);

  // curved museum-like building
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(-20, h * 0.82);
  ctx.bezierCurveTo(w * 0.22, h * 0.34, w * 0.46, h * 0.18, w * 0.72, h * 0.3);
  ctx.bezierCurveTo(w * 0.88, h * 0.38, w * 0.95, h * 0.62, w * 1.02, h * 0.86);
  ctx.lineTo(w * 1.02, h * 0.9);
  ctx.lineTo(-20, h * 0.9);
  ctx.closePath();
  const body = ctx.createLinearGradient(0, h * 0.2, w * 0.6, h * 0.9);
  body.addColorStop(0, "#f4f0e8");
  body.addColorStop(0.5, "#e8e1d5");
  body.addColorStop(1, "#cfc7ba");
  ctx.fillStyle = body;
  ctx.fill();
  ctx.restore();

  // glass band
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(w * 0.04, h * 0.86);
  ctx.bezierCurveTo(w * 0.2, h * 0.56, w * 0.44, h * 0.42, w * 0.68, h * 0.48);
  ctx.lineTo(w * 0.72, h * 0.7);
  ctx.bezierCurveTo(w * 0.5, h * 0.64, w * 0.28, h * 0.76, w * 0.16, h * 0.9);
  ctx.closePath();
  const glass = ctx.createLinearGradient(w * 0.1, h * 0.5, w * 0.7, h * 0.9);
  glass.addColorStop(0, "#2f4a63");
  glass.addColorStop(0.4, "#4d6f8c");
  glass.addColorStop(0.7, "#7c9cb4");
  glass.addColorStop(1, "#3d5970");
  ctx.fillStyle = glass;
  ctx.fill();
  ctx.restore();

  // window mullions
  ctx.strokeStyle = "rgba(240,246,252,0.5)";
  ctx.lineWidth = 2;
  for (let i = 0; i < 16; i++) {
    const x = w * 0.06 + (i * w * 0.6) / 16;
    ctx.beginPath();
    ctx.moveTo(x, h * 0.86 - i * 6);
    ctx.lineTo(x + w * 0.03, h * 0.5 + i * 4);
    ctx.stroke();
  }

  // right tower
  ctx.fillStyle = "rgba(214,220,228,0.95)";
  ctx.fillRect(w * 0.78, h * 0.42, w * 0.24, h * 0.44);
  ctx.fillStyle = "rgba(160,178,196,0.75)";
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 6; x++) {
      ctx.fillRect(w * 0.79 + x * w * 0.038, h * 0.44 + y * h * 0.032, w * 0.028, h * 0.019);
    }
  }

  // subtle vignette
  const vg = ctx.createRadialGradient(w / 2, h / 2, h * 0.3, w / 2, h / 2, h * 0.95);
  vg.addColorStop(0, "rgba(0,0,0,0)");
  vg.addColorStop(1, "rgba(10,20,35,0.16)");
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, w, h);

  return c.toDataURL("image/jpeg", 0.92);
}

/** A screenshot-like frame with readable text, handy for OCR checks. */
export function demoTextShot(w = 900, h = 520): string {
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#0f172a";
  ctx.font = "600 34px -apple-system, 'PingFang SC', sans-serif";
  ctx.fillText("SnapSmart 产品说明", 56, 96);
  ctx.font = "400 19px -apple-system, 'PingFang SC', sans-serif";
  ctx.fillStyle = "#475569";
  const lines = [
    "1. 支持矩形、自由套索、多边形与 AI 智能选区。",
    "2. OCR 可识别中英文，并一键复制文本。",
    "3. 选区可导出为透明背景 PNG。",
    "4. 所有截图自动进入历史记录，随时二次编辑。",
    "5. 快捷键 Cmd+Shift+A 随时唤起截图。",
  ];
  lines.forEach((l, i) => ctx.fillText(l, 56, 160 + i * 44));
  ctx.strokeStyle = "#e2e8f0";
  ctx.strokeRect(40, 40, w - 80, h - 80);
  return c.toDataURL("image/png");
}
