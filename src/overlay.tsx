import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import "./overlay.css";
import {
  CapturePayload,
  cancelCapture,
  completeCapture,
  getCapture,
  getSettings,
  logMsg,
  overlayReady,
} from "./lib/tauri";
import { ctx2d, makeCanvas } from "./lib/image";
import { segmentFromSeed } from "./lib/smart";
import { DictKey, Lang, makeT, readStoredLang } from "./lib/i18n";
import { IcRect, IcLasso, IcPolygon, IcSparkles, IcLoader } from "./components/Icons";

type Pt = [number, number];
type Mode = "rect" | "lasso" | "polygon" | "smart";

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Selection tuning mirrored from the main window's settings. */
interface SmartCfg {
  tolerance: number;
  edge: number;
  feather: number;
}

function bboxOf(points: Pt[]): Rect {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function Overlay() {
  const [payload, setPayload] = useState<CapturePayload | null>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [mode, setMode] = useState<Mode>("rect");
  const [rect, setRect] = useState<Rect | null>(null);
  const [lasso, setLasso] = useState<Pt[]>([]);
  const [poly, setPoly] = useState<Pt[]>([]);
  const [drawing, setDrawing] = useState(false);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [busy, setBusy] = useState<DictKey | null>(null);
  const [vw, setVw] = useState(window.innerWidth);
  const [vh, setVh] = useState(window.innerHeight);
  const [lang, setLang] = useState<Lang>(readStoredLang);
  const [cfg, setCfg] = useState<SmartCfg>({ tolerance: 34, edge: 55, feather: 1 });

  const t = useMemo(() => makeT(lang), [lang]);

  const startRef = useRef<Pt>([0, 0]);
  // Mirror of the state the pointer handlers need at pointer-up time; React
  // has not re-rendered yet when the last move's update is still queued.
  const rectRef = useRef<Rect | null>(null);
  const lassoRef = useRef<Pt[]>([]);
  const lensRef = useRef<HTMLCanvasElement>(null);

  /* ------------------------------------------------------------- bootstrap */
  useEffect(() => {
    overlayReady();
    logMsg(`overlay mounted, window ${window.innerWidth}x${window.innerHeight}`);
    // Language + selection tuning live in the main window's settings; the
    // overlay is a separate document so it has to read them itself.
    getSettings()
      .then((s) => {
        setLang(s.lang === "en" ? "en" : "zh");
        setCfg({ tolerance: s.smart_tolerance, edge: s.smart_edge, feather: s.smart_feather });
      })
      .catch(() => {});
    getCapture().then((p) => {
      if (!p) {
        logMsg("overlay: get_capture returned null -> cancel");
        cancelCapture();
        return;
      }
      logMsg(
        `overlay: got capture ${p.width}x${p.height} scale=${p.scale} mode=${p.mode} blank=${p.blank}`
      );
      setPayload(p);
      const im = new Image();
      im.onload = () => {
        logMsg(`overlay: image decoded ${im.naturalWidth}x${im.naturalHeight}`);
        setImg(im);
      };
      im.onerror = () => logMsg("overlay: image decode FAILED");
      im.src = p.data_url;
    });
  }, []);

  useEffect(() => {
    const onResize = () => {
      setVw(window.innerWidth);
      setVh(window.innerHeight);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  /** css px -> image px */
  const k = img ? img.naturalWidth / Math.max(1, vw) : 1;

  /* ------------------------------------------------------------ magnifier */
  const drawLens = useCallback(
    (p: Pt) => {
      const canvas = lensRef.current;
      if (!canvas || !img) return;
      const size = 108;
      const zoom = 7;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = size * dpr;
      canvas.height = size * dpr;
      const ctx = ctx2d(canvas);
      ctx.scale(dpr, dpr);
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = "#0b1220";
      ctx.fillRect(0, 0, size, size);
      const srcW = size / zoom;
      const sx = p[0] * k - srcW / 2;
      const sy = p[1] * k - srcW / 2;
      ctx.drawImage(img, sx, sy, srcW, srcW, 0, 0, size, size);

      // crosshair
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(size / 2, 0);
      ctx.lineTo(size / 2, size);
      ctx.moveTo(0, size / 2);
      ctx.lineTo(size, size / 2);
      ctx.stroke();
      ctx.strokeStyle = "#2f6bff";
      ctx.strokeRect(size / 2 - 2, size / 2 - 2, 4, 4);
    },
    [img, k]
  );

  useEffect(() => {
    if (cursor) drawLens(cursor);
  }, [cursor, drawLens]);

  /* ------------------------------------------------------------ selection */
  const currentRect = useMemo<Rect | null>(() => {
    if (mode === "rect") return rect;
    if (mode === "lasso" && lasso.length > 2) return bboxOf(lasso);
    if (mode === "polygon" && poly.length > 2) return bboxOf(poly);
    return null;
  }, [mode, rect, lasso, poly]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (busy) return;
    const p: Pt = [e.clientX, e.clientY];
    (e.target as Element).setPointerCapture?.(e.pointerId);

    if (mode === "lasso") {
      lassoRef.current = [p];
      setLasso([p]);
      setDrawing(true);
      return;
    }
    if (mode === "polygon") {
      // First click starts the shape, second click closes it and exports.
      if (!poly.length) {
        setPoly([p]);
        return;
      }
      setPoly((prev) => [...prev, p]);
      void exportRegionWith([...poly, p]);
      return;
    }
    if (mode === "smart") {
      runSmart(p);
      return;
    }
    startRef.current = p;
    const zero = { x: p[0], y: p[1], w: 0, h: 0 };
    rectRef.current = zero;
    setRect(zero);
    setDrawing(true);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p: Pt = [e.clientX, e.clientY];
    setCursor(p);
    if (!drawing) return;
    if (mode === "lasso") {
      setLasso((prev) => {
        const last = prev[prev.length - 1];
        if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 2) return prev;
        const next = [...prev, p];
        lassoRef.current = next;
        return next;
      });
      return;
    }
    if (mode === "rect") {
      const s = startRef.current;
      const next = {
        x: Math.min(s[0], p[0]),
        y: Math.min(s[1], p[1]),
        w: Math.abs(p[0] - s[0]),
        h: Math.abs(p[1] - s[1]),
      };
      rectRef.current = next;
      setRect(next);
    }
  };

  const onPointerUp = () => {
    const wasDrawing = drawing;
    setDrawing(false);
    if (!wasDrawing) return;
    // `rect` and `lasso` in this closure are one render behind — the last
    // pointermove queued its state update and React has not re-rendered yet.
    // Read the freshest values through refs so the auto-export uses the shape
    // the user actually drew.
    const r = rectRef.current;
    const ls = lassoRef.current;
    if (mode === "rect" && r && r.w >= 8 && r.h >= 8) void exportRegionWith(undefined, r);
    if (mode === "lasso" && ls.length > 4) void exportRegionWith(ls, bboxOf(ls));
  };


  /**
   * One-step selection: cut the region out of the *full-resolution* capture and
   * hand it straight to the editor. No second lasso pass there, and the alpha
   * mask is applied at native resolution instead of to the downscaled copy the
   * preview uses, so edges stay sharp.
   *
   * `pts` is passed explicitly because state updates are async — the polygon
   * closing click must export the shape it just appended, not the old one.
   */
  const exportRegionWith = async (pts?: Pt[], bbArg?: Rect | null) => {
    if (!img || mode === "smart") return;
    const bb = bbArg ?? currentRect;
    if (!bb || bb.w < 4 || bb.h < 4) return;

    setBusy("ov.building");
    try {
      const px = Math.round(bb.x * k);
      const py = Math.round(bb.y * k);
      const pw = Math.max(1, Math.round(bb.w * k));
      const ph = Math.max(1, Math.round(bb.h * k));

      const out = makeCanvas(pw, ph);
      const octx = ctx2d(out);
      octx.drawImage(img, px, py, pw, ph, 0, 0, pw, ph);

      const shape = pts ?? (mode === "lasso" ? lasso : poly);
      if (mode !== "rect" && shape.length > 2) {
        const mask = makeCanvas(pw, ph);
        const mctx = ctx2d(mask);
        mctx.translate(-px, -py);
        mctx.scale(k, k);
        mctx.beginPath();
        shape.forEach((p, i) => (i ? mctx.lineTo(p[0], p[1]) : mctx.moveTo(p[0], p[1])));
        mctx.closePath();
        mctx.fillStyle = "#fff";
        mctx.fill();

        const mdata = mctx.getImageData(0, 0, pw, ph).data;
        const data = octx.getImageData(0, 0, pw, ph);
        for (let i = 0, p = 3; i < mdata.length; i += 4, p += 4) {
          data.data[p] = Math.min(data.data[p], mdata[i]);
        }
        octx.putImageData(data, 0, 0);
      }

      await completeCapture(out.toDataURL("image/png"), pw, ph, mode);
    } finally {
      setBusy(null);
    }
  };

  const exportRegion = async () => exportRegionWith();

  const runSmart = async (p: Pt) => {
    if (!img) return;
    setBusy("ov.detecting");
    // let the spinner paint before the (synchronous) segmentation blocks
    await new Promise((r) => setTimeout(r, 30));
    try {
      const src = makeCanvas(img.naturalWidth, img.naturalHeight);
      ctx2d(src).drawImage(img, 0, 0);
      const res = segmentFromSeed(src, { x: p[0] * k, y: p[1] * k }, {
        tolerance: cfg.tolerance,
        edgeSensitivity: cfg.edge,
        feather: cfg.feather,
      });
      if (res.coverage < 0.004 || res.quality === "weak") {
        setBusy("ov.noSubject");
        setTimeout(() => setBusy(null), 1200);
        return;
      }
      const b = res.bounds;
      const out = makeCanvas(b.w, b.h);
      const octx = ctx2d(out);
      octx.drawImage(img, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
      const data = octx.getImageData(0, 0, b.w, b.h);
      for (let y = 0; y < b.h; y++) {
        for (let x = 0; x < b.w; x++) {
          const si = (b.y + y) * img.naturalWidth + (b.x + x);
          const di = (y * b.w + x) * 4 + 3;
          data.data[di] = Math.min(data.data[di], res.alpha[si]);
        }
      }
      octx.putImageData(data, 0, 0);
      await completeCapture(out.toDataURL("image/png"), b.w, b.h, "smart");
    } finally {
      setBusy(null);
    }
  };

  const resetSelection = (m: Mode) => {
    setMode(m);
    rectRef.current = null;
    lassoRef.current = [];
    setRect(null);
    setLasso([]);
    setPoly([]);
    setDrawing(false);
  };

  /* ------------------------------------------------------------- keyboard */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        cancelCapture();
      } else if (e.key === "Enter") {
        // Selection is already committed on pointer-up; Enter now means
        // "redo with the current shape" and is mostly useful for polygon.
        exportRegion();
      } else if (e.key === "1") resetSelection("rect");
      else if (e.key === "2") resetSelection("lasso");
      else if (e.key === "3") resetSelection("polygon");
      else if (e.key === "4") resetSelection("smart");
      else if (e.key === "Backspace" && mode === "polygon" && poly.length) {
        setPoly(poly.slice(0, -1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, poly, rect, lasso, currentRect]);

  /* --------------------------------------------------------------- render */
  const dimPath = useMemo(() => {
    const outer = `M0,0 H${vw} V${vh} H0 Z`;
    if (mode === "rect" && rect && rect.w > 2 && rect.h > 2) {
      return `${outer} M${rect.x},${rect.y} h${rect.w} v${rect.h} h${-rect.w} Z`;
    }
    if (mode === "lasso" && lasso.length > 2) {
      return `${outer} M${lasso.map((p) => `${p[0]},${p[1]}`).join(" L")} Z`;
    }
    if (mode === "polygon" && poly.length > 1) {
      return `${outer} M${poly.map((p) => `${p[0]},${p[1]}`).join(" L")} Z`;
    }
    return outer;
  }, [vw, vh, mode, rect, lasso, poly]);

  const strokePath = useMemo(() => {
    if (mode === "lasso" && lasso.length > 2)
      return `M${lasso.map((p) => `${p[0]},${p[1]}`).join(" L")} Z`;
    if (mode === "polygon" && poly.length > 1)
      return `M${poly.map((p) => `${p[0]},${p[1]}`).join(" L")}${drawing ? "" : " Z"}`;
    if (mode === "rect" && rect && rect.w > 2)
      return `M${rect.x},${rect.y} h${rect.w} v${rect.h} h${-rect.w} Z`;
    return "";
  }, [mode, rect, lasso, poly, drawing]);

  const hint =
    mode === "rect"
      ? t("ov.hintRect")
      : mode === "lasso"
        ? t("ov.hintLasso")
        : mode === "polygon"
          ? t("ov.hintPolygon")
          : t("ov.hintSmart");

  if (!payload) {
    return (
      <div className="ov-root" style={{ background: "#000" }}>
        <div className="ov-spin">
          <IcLoader size={14} /> <span>{t("ov.reading")}</span>
        </div>
      </div>
    );
  }

  const badge = currentRect;

  return (
    <div
      className="ov-root"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onDoubleClick={() => {
        if (mode === "polygon" && poly.length > 2) exportRegion();
      }}
    >
      <img className="ov-shot" src={payload.data_url} alt="" />

      <svg className="ov-svg" viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="none">
        <path className="ov-dim" d={dimPath} fillRule="evenodd" clipRule="evenodd" />
        {strokePath && <path className="ov-outline" d={strokePath} />}
        {mode === "rect" && rect && rect.w > 2 && (
          <>
            <line className="ov-edge" x1={rect.x} y1={rect.y + rect.h / 3} x2={rect.x + rect.w} y2={rect.y + rect.h / 3} />
            <line className="ov-edge" x1={rect.x} y1={rect.y + (rect.h * 2) / 3} x2={rect.x + rect.w} y2={rect.y + (rect.h * 2) / 3} />
            <line className="ov-edge" x1={rect.x + rect.w / 3} y1={rect.y} x2={rect.x + rect.w / 3} y2={rect.y + rect.h} />
            <line className="ov-edge" x1={rect.x + (rect.w * 2) / 3} y1={rect.y} x2={rect.x + (rect.w * 2) / 3} y2={rect.y + rect.h} />
          </>
        )}
      </svg>

      {badge && badge.w > 4 && (
        <div
          className="ov-badge"
          style={{
            left: badge.x,
            top: badge.y > 26 ? badge.y - 24 : badge.y + badge.h + 6,
          }}
        >
          {Math.round(badge.w * k)} × {Math.round(badge.h * k)}
        </div>
      )}

      <div className="ov-hint">
        <span>{hint}</span>
        <span className="ov-hint-sep">·</span>
        <b>Esc</b>
        <span>{t("ov.cancel")}</span>
      </div>

      {cursor && !busy && (
        <div
          className="ov-lens"
          style={{
            left: Math.min(vw - 120, cursor[0] + 18),
            top: Math.min(vh - 150, cursor[1] + 18),
          }}
        >
          <canvas ref={lensRef} />
          <div className="ov-coord" style={{ left: 4, top: 112 }}>
            {Math.round(cursor[0] * k)}, {Math.round(cursor[1] * k)}
          </div>
        </div>
      )}

      {busy && (
        <div className="ov-spin">
          <IcLoader size={14} /> <span>{t(busy)}</span>
        </div>
      )}

      <div className="ov-bar" onPointerDown={(e) => e.stopPropagation()}>
        <button className={"ov-tool" + (mode === "rect" ? " on" : "")} onClick={() => resetSelection("rect")}>
          <IcRect size={15} />
          <span className="ov-tool-label">{t("ov.rect")}</span>
        </button>
        <button className={"ov-tool" + (mode === "lasso" ? " on" : "")} onClick={() => resetSelection("lasso")}>
          <IcLasso size={15} />
          <span className="ov-tool-label">{t("ov.lasso")}</span>
        </button>
        <button className={"ov-tool" + (mode === "polygon" ? " on" : "")} onClick={() => resetSelection("polygon")}>
          <IcPolygon size={15} />
          <span className="ov-tool-label">{t("ov.polygon")}</span>
        </button>
        <button className={"ov-tool" + (mode === "smart" ? " on" : "")} onClick={() => resetSelection("smart")}>
          <IcSparkles size={15} />
          <span className="ov-tool-label">{t("ov.smart")}</span>
        </button>
        <div className="ov-sep" />
        <button className="ov-btn ov-cancel" onClick={() => cancelCapture()}>
          {t("ov.cancel")}
        </button>
        <button
          className="ov-btn ov-ok"
          disabled={!currentRect || currentRect.w < 4 || !!busy}
          onClick={exportRegion}
        >
          <span>{t("ov.confirm")}</span>
          <span className="ov-ok-key">⏎</span>
        </button>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Overlay />);
