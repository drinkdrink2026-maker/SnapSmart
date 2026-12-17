export type Tool =
  | "select"
  | "rect"
  | "arrow"
  | "text"
  | "pen"
  | "shape"
  | "highlight"
  | "smart";

export interface Anno {
  id: string;
  type: Exclude<Tool, "select" | "smart">;
  color: string;
  width: number;
  points?: [number, number][];
  from?: [number, number];
  to?: [number, number];
  text?: string;
  at?: [number, number];
  fontSize?: number;
}

export const uid = () => Math.random().toString(36).slice(2, 10);

function arrowHead(
  ctx: CanvasRenderingContext2D,
  from: [number, number],
  to: [number, number],
  size: number
) {
  const ang = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const a1 = ang - Math.PI / 7;
  const a2 = ang + Math.PI / 7;
  ctx.beginPath();
  ctx.moveTo(to[0], to[1]);
  ctx.lineTo(to[0] - size * Math.cos(a1), to[1] - size * Math.sin(a1));
  ctx.lineTo(to[0] - size * Math.cos(a2), to[1] - size * Math.sin(a2));
  ctx.closePath();
  ctx.fillStyle = ctx.strokeStyle as string;
  ctx.fill();
}

export function drawAnnotations(
  ctx: CanvasRenderingContext2D,
  annos: Anno[],
  draft?: Anno | null
) {
  const all = draft ? [...annos, draft] : annos;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const a of all) {
    ctx.strokeStyle = a.color;
    ctx.fillStyle = a.color;
    ctx.lineWidth = a.width;
    ctx.globalAlpha = 1;

    switch (a.type) {
      case "pen": {
        if (!a.points?.length) break;
        ctx.beginPath();
        ctx.moveTo(a.points[0][0], a.points[0][1]);
        for (let i = 1; i < a.points.length; i++) {
          const p = a.points[i];
          const prev = a.points[i - 1];
          const mx = (p[0] + prev[0]) / 2;
          const my = (p[1] + prev[1]) / 2;
          ctx.quadraticCurveTo(prev[0], prev[1], mx, my);
        }
        ctx.stroke();
        break;
      }
      case "highlight": {
        if (!a.points?.length) break;
        ctx.globalAlpha = 0.32;
        ctx.lineWidth = a.width * 4.5;
        ctx.lineCap = "butt";
        ctx.beginPath();
        ctx.moveTo(a.points[0][0], a.points[0][1]);
        for (let i = 1; i < a.points.length; i++) ctx.lineTo(a.points[i][0], a.points[i][1]);
        ctx.stroke();
        ctx.lineCap = "round";
        ctx.globalAlpha = 1;
        break;
      }
      case "rect": {
        if (!a.from || !a.to) break;
        const x = Math.min(a.from[0], a.to[0]);
        const y = Math.min(a.from[1], a.to[1]);
        const w = Math.abs(a.to[0] - a.from[0]);
        const h = Math.abs(a.to[1] - a.from[1]);
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, Math.min(8, w / 6, h / 6));
        ctx.stroke();
        break;
      }
      case "shape": {
        if (!a.from || !a.to) break;
        const cx = (a.from[0] + a.to[0]) / 2;
        const cy = (a.from[1] + a.to[1]) / 2;
        ctx.beginPath();
        ctx.ellipse(
          cx,
          cy,
          Math.abs(a.to[0] - a.from[0]) / 2,
          Math.abs(a.to[1] - a.from[1]) / 2,
          0,
          0,
          Math.PI * 2
        );
        ctx.stroke();
        break;
      }
      case "arrow": {
        if (!a.from || !a.to) break;
        ctx.beginPath();
        ctx.moveTo(a.from[0], a.from[1]);
        ctx.lineTo(a.to[0], a.to[1]);
        ctx.stroke();
        arrowHead(ctx, a.from, a.to, Math.max(10, a.width * 4.2));
        break;
      }
      case "text": {
        if (!a.at || !a.text) break;
        const fs = a.fontSize || 18;
        ctx.font = `600 ${fs}px -apple-system, "PingFang SC", "Helvetica Neue", sans-serif`;
        ctx.textBaseline = "top";
        const lines = a.text.split("\n");
        lines.forEach((line, i) => {
          ctx.fillText(line, a.at![0], a.at![1] + i * fs * 1.3);
        });
        break;
      }
    }
  }
  ctx.restore();
}

export function annoHitTest(a: Anno, p: [number, number], tolerance: number): boolean {
  if (a.type === "rect" || a.type === "shape" || a.type === "arrow") {
    if (!a.from || !a.to) return false;
    const x0 = Math.min(a.from[0], a.to[0]) - tolerance;
    const y0 = Math.min(a.from[1], a.to[1]) - tolerance;
    const x1 = Math.max(a.from[0], a.to[0]) + tolerance;
    const y1 = Math.max(a.from[1], a.to[1]) + tolerance;
    return p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
  }
  if (a.type === "text" && a.at) {
    const fs = a.fontSize || 18;
    const w = (a.text?.length || 0) * fs * 0.62;
    return (
      p[0] >= a.at[0] - 4 &&
      p[0] <= a.at[0] + w &&
      p[1] >= a.at[1] - 4 &&
      p[1] <= a.at[1] + fs * 1.4
    );
  }
  if (a.points?.length) {
    return a.points.some((pt) => Math.hypot(pt[0] - p[0], pt[1] - p[1]) < tolerance + a.width);
  }
  return false;
}
