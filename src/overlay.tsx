import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import "./overlay.css";
import {
  CaptureMeta,
  cancelCapture,
  completeCapture,
  completeRectCapture,
  getCapture,
  getCaptureImage,
  getCaptureMeta,
  getSettings,
  isTauri,
  logMsg,
  onOverlayClear,
  onOverlayUpdate,
  overlayReady,
  showOverlay,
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

const LENS_SIZE = 108;
const LENS_ZOOM = 7;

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

/** Async canvas -> PNG data URL via toBlob so PNG encoding does not block paint. */
function canvasToPngDataUrlAsync(c: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve) => {
    if (typeof c.toBlob !== "function") {
      resolve(c.toDataURL("image/png"));
      return;
    }
    c.toBlob((blob) => {
      if (!blob) {
        resolve(c.toDataURL("image/png"));
        return;
      }
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : c.toDataURL("image/png"));
      reader.readAsDataURL(blob);
    }, "image/png");
  });
}

function Overlay() {
  const [meta, setMeta] = useState<CaptureMeta | null>(null);
  const [shotUrl, setShotUrl] = useState<string>("");
  const [imgReady, setImgReady] = useState(false);
  const [mode, setMode] = useState<Mode>("rect");
  const [rect, setRect] = useState<Rect | null>(null);
  const [lasso, setLasso] = useState<Pt[]>([]);
  const [poly, setPoly] = useState<Pt[]>([]);
  const [drawing, setDrawing] = useState(false);
  const [busy, setBusy] = useState<DictKey | null>(null);
  const [vw, setVw] = useState(window.innerWidth);
  const [vh, setVh] = useState(window.innerHeight);
  const [lang, setLang] = useState<Lang>(readStoredLang);
  const [cfg, setCfg] = useState<SmartCfg>({ tolerance: 34, edge: 55, feather: 1 });

  const t = useMemo(() => makeT(lang), [lang]);

  const imgElRef = useRef<HTMLImageElement | null>(null);
  const startRef = useRef<Pt>([0, 0]);
  const rectRef = useRef<Rect | null>(null);
  const lassoRef = useRef<Pt[]>([]);
  const loadedIdRef = useRef<number>(0);
  const blobUrlRef = useRef<string>("");

  // Magnifier DOM refs — updated inside requestAnimationFrame so pointermove
  // never triggers a React re-render of the full-screen overlay.
  const lensWrapRef = useRef<HTMLDivElement | null>(null);
  const lensCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const coordRef = useRef<HTMLDivElement | null>(null);
  const lensInitRef = useRef(false);
  const cursorRef = useRef<Pt | null>(null);
  const rafRef = useRef<number>(0);
  const vwRef = useRef(vw);
  const vhRef = useRef(vh);
  vwRef.current = vw;
  vhRef.current = vh;

  const refreshSettings = useCallback(() => {
    getSettings()
      .then((s) => {
        setLang(s.lang === "en" ? "en" : "zh");
        setCfg({ tolerance: s.smart_tolerance, edge: s.smart_edge, feather: s.smart_feather });
      })
      .catch(() => {});
  }, []);

  const clearState = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    cursorRef.current = null;
    if (lensWrapRef.current) lensWrapRef.current.style.display = "none";
    rectRef.current = null;
    lassoRef.current = [];
    setRect(null);
    setLasso([]);
    setPoly([]);
    setDrawing(false);
    setBusy(null);
    setMode("rect");
    setImgReady(false);
    setMeta(null);
    setShotUrl("");
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = "";
    }
  }, []);

  const loadCapture = useCallback(
    async (m: CaptureMeta) => {
      if (loadedIdRef.current === m.id) return;
      loadedIdRef.current = m.id;
      const t0 = performance.now();

      // Reset any leftover state from a previous capture immediately.
      rectRef.current = null;
      lassoRef.current = [];
      cursorRef.current = null;
      if (lensWrapRef.current) lensWrapRef.current.style.display = "none";
      setRect(null);
      setLasso([]);
      setPoly([]);
      setDrawing(false);
      setBusy(null);
      setMode("rect");
      setImgReady(false);
      setVw(window.innerWidth);
      setVh(window.innerHeight);

      refreshSettings();

      try {
        const buf = await getCaptureImage();
        if (loadedIdRef.current !== m.id) return;
        const blob = new Blob([buf], { type: m.mime || "image/bmp" });
        const nextUrl = URL.createObjectURL(blob);
        const prevUrl = blobUrlRef.current;
        blobUrlRef.current = nextUrl;

        setMeta(m);
        setShotUrl(nextUrl);
        if (prevUrl) URL.revokeObjectURL(prevUrl);

        logMsg(
          `overlay: fetched binary ${m.width}x${m.height} (${m.mime}, ${buf.byteLength}B) in ${Math.round(
            performance.now() - t0
          )}ms`
        );
      } catch (e) {
        logMsg(`overlay: get_capture_image FAILED: ${String(e)}`);
        cancelCapture();
      }
    },
    [refreshSettings]
  );

  /* ------------------------------------------------------------- bootstrap */
  useEffect(() => {
    overlayReady();
    refreshSettings();
    logMsg(`overlay mounted, window ${window.innerWidth}x${window.innerHeight}`);

    if (!isTauri) {
      getCapture().then((p) => {
        if (!p) return;
        setMeta({
          id: 1,
          width: p.width,
          height: p.height,
          scale: p.scale,
          mode: p.mode,
          monitor: p.monitor,
          blank: p.blank,
          mime: "image/png",
        });
        setShotUrl(p.data_url);
      });
      return;
    }

    let unUpdate: (() => void) | undefined;
    let unClear: (() => void) | undefined;
    onOverlayUpdate((m) => {
      void loadCapture(m);
    }).then((u) => (unUpdate = u));
    onOverlayClear(() => {
      clearState();
    }).then((u) => (unClear = u));

    // If a capture was already dispatched while this webview was still booting,
    // pick it up immediately; otherwise stay quietly hidden (pre-warmed).
    getCaptureMeta().then((m) => {
      if (m) void loadCapture(m);
    });

    return () => {
      unUpdate?.();
      unClear?.();
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = "";
      }
    };
  }, [clearState, loadCapture, refreshSettings]);

  useEffect(() => {
    const onResize = () => {
      setVw(window.innerWidth);
      setVh(window.innerHeight);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const handleImageLoaded = useCallback(() => {
    setImgReady(true);
    setVw(window.innerWidth);
    setVh(window.innerHeight);
    const id = loadedIdRef.current;
    const im = imgElRef.current;
    logMsg(
      `overlay: image loaded id=${id} ${im?.naturalWidth ?? 0}x${im?.naturalHeight ?? 0}`
    );
    if (id && isTauri) {
      // Do NOT wrap in requestAnimationFrame here: WKWebView / WebView2
      // throttles rAF indefinitely while the window is hidden (`visible(false)`).
      // `onLoad` with `decoding="sync"` already guarantees the frame is decoded.
      showOverlay(id);
    }
  }, []);

  /** css px -> image px */
  const k = useMemo(() => {
    const natW = imgElRef.current?.naturalWidth || meta?.width || vw;
    return natW / Math.max(1, vw);
  }, [imgReady, meta?.width, vw]);

  const kRef = useRef(k);
  kRef.current = k;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  /* ------------------------------------------------------------ magnifier */
  const paintLensNow = useCallback(() => {
    rafRef.current = 0;
    const p = cursorRef.current;
    const wrap = lensWrapRef.current;
    const canvas = lensCanvasRef.current;
    const img = imgElRef.current;
    if (!p || !wrap || !canvas || !img || !img.complete || !img.naturalWidth || busyRef.current) {
      if (wrap) wrap.style.display = "none";
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    const targetPx = Math.round(LENS_SIZE * dpr);
    if (!lensInitRef.current || canvas.width !== targetPx || canvas.height !== targetPx) {
      canvas.width = targetPx;
      canvas.height = targetPx;
      lensInitRef.current = true;
    }

    const lx = Math.min(vwRef.current - 120, p[0] + 18);
    const ly = Math.min(vhRef.current - 150, p[1] + 18);
    wrap.style.display = "block";
    wrap.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;

    const kk = kRef.current;
    if (coordRef.current) {
      coordRef.current.textContent = `${Math.round(p[0] * kk)}, ${Math.round(p[1] * kk)}`;
    }

    const ctx = ctx2d(canvas);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#0b1220";
    ctx.fillRect(0, 0, LENS_SIZE, LENS_SIZE);
    const srcW = LENS_SIZE / LENS_ZOOM;
    const sx = p[0] * kk - srcW / 2;
    const sy = p[1] * kk - srcW / 2;
    ctx.drawImage(img, sx, sy, srcW, srcW, 0, 0, LENS_SIZE, LENS_SIZE);

    // crosshair
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(LENS_SIZE / 2, 0);
    ctx.lineTo(LENS_SIZE / 2, LENS_SIZE);
    ctx.moveTo(0, LENS_SIZE / 2);
    ctx.lineTo(LENS_SIZE, LENS_SIZE / 2);
    ctx.stroke();
    ctx.strokeStyle = "#2f6bff";
    ctx.strokeRect(LENS_SIZE / 2 - 2, LENS_SIZE / 2 - 2, 4, 4);
  }, []);

  const scheduleLens = useCallback(() => {
    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(paintLensNow);
    }
  }, [paintLensNow]);

  useEffect(() => {
    if (busy && lensWrapRef.current) {
      lensWrapRef.current.style.display = "none";
    }
  }, [busy]);

  /* ------------------------------------------------------------ selection */
  const currentRect = useMemo<Rect | null>(() => {
    if (mode === "rect") return rect;
    if (mode === "lasso" && lasso.length > 2) return bboxOf(lasso);
    if (mode === "polygon" && poly.length > 2) return bboxOf(poly);
    return null;
  }, [mode, rect, lasso, poly]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (busy || !imgReady) return;
    const p: Pt = [e.clientX, e.clientY];
    (e.target as Element).setPointerCapture?.(e.pointerId);

    if (mode === "lasso") {
      lassoRef.current = [p];
      setLasso([p]);
      setDrawing(true);
      return;
    }
    if (mode === "polygon") {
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
    cursorRef.current = p;
    scheduleLens();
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
    const r = rectRef.current;
    const ls = lassoRef.current;
    if (mode === "rect" && r && r.w >= 8 && r.h >= 8) void exportRegionWith(undefined, r);
    if (mode === "lasso" && ls.length > 4) void exportRegionWith(ls, bboxOf(ls));
  };

  /**
   * One-step selection: for rectangles on desktop, Rust crops directly out of
   * the lossless in-memory RGBA buffer (~1ms) so JS never blocks on PNG encode.
   * For lasso/polygon, alpha masking runs at native resolution with async PNG.
   */
  const exportRegionWith = async (pts?: Pt[], bbArg?: Rect | null) => {
    const img = imgElRef.current;
    if (!img || !img.naturalWidth || mode === "smart") return;
    const bb = bbArg ?? currentRect;
    if (!bb || bb.w < 4 || bb.h < 4) return;

    const kk = kRef.current;
    const px = Math.max(0, Math.round(bb.x * kk));
    const py = Math.max(0, Math.round(bb.y * kk));
    const pw = Math.max(1, Math.round(bb.w * kk));
    const ph = Math.max(1, Math.round(bb.h * kk));

    if (mode === "rect" && isTauri) {
      setBusy("ov.building");
      try {
        await completeRectCapture(px, py, pw, ph, "rect");
      } finally {
        setBusy(null);
      }
      return;
    }

    setBusy("ov.building");
    try {
      const out = makeCanvas(pw, ph);
      const octx = ctx2d(out);
      octx.drawImage(img, px, py, pw, ph, 0, 0, pw, ph);

      const shape = pts ?? (mode === "lasso" ? lasso : poly);
      if (mode !== "rect" && shape.length > 2) {
        const mask = makeCanvas(pw, ph);
        const mctx = ctx2d(mask);
        mctx.translate(-px, -py);
        mctx.scale(kk, kk);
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

      const dataUrl = await canvasToPngDataUrlAsync(out);
      await completeCapture(dataUrl, pw, ph, mode);
    } finally {
      setBusy(null);
    }
  };

  const exportRegion = async () => exportRegionWith();

  const runSmart = async (p: Pt) => {
    const img = imgElRef.current;
    if (!img || !img.naturalWidth) return;
    setBusy("ov.detecting");
    // let the spinner paint before segmentation runs
    await new Promise((r) => setTimeout(r, 24));
    try {
      const kk = kRef.current;
      const src = makeCanvas(img.naturalWidth, img.naturalHeight);
      ctx2d(src).drawImage(img, 0, 0);
      const res = segmentFromSeed(
        src,
        { x: p[0] * kk, y: p[1] * kk },
        {
          tolerance: cfg.tolerance,
          edgeSensitivity: cfg.edge,
          feather: cfg.feather,
        }
      );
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
      const dataUrl = await canvasToPngDataUrlAsync(out);
      await completeCapture(dataUrl, b.w, b.h, "smart");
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
      if (!meta) return;
      if (e.key === "Escape") {
        cancelCapture();
      } else if (e.key === "Enter") {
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
  }, [meta, mode, poly, rect, lasso, currentRect]);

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

  if (!meta || !shotUrl) {
    return <div className="ov-root" />;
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
      <img
        ref={imgElRef}
        className="ov-shot"
        src={shotUrl}
        alt=""
        decoding="sync"
        onLoad={handleImageLoaded}
        onError={() => logMsg("overlay: image decode FAILED")}
      />

      <svg className="ov-svg" viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="none">
        <path className="ov-dim" d={dimPath} fillRule="evenodd" clipRule="evenodd" />
        {strokePath && <path className="ov-outline" d={strokePath} />}
        {mode === "rect" && rect && rect.w > 2 && (
          <>
            <line
              className="ov-edge"
              x1={rect.x}
              y1={rect.y + rect.h / 3}
              x2={rect.x + rect.w}
              y2={rect.y + rect.h / 3}
            />
            <line
              className="ov-edge"
              x1={rect.x}
              y1={rect.y + (rect.h * 2) / 3}
              x2={rect.x + rect.w}
              y2={rect.y + (rect.h * 2) / 3}
            />
            <line
              className="ov-edge"
              x1={rect.x + rect.w / 3}
              y1={rect.y}
              x2={rect.x + rect.w / 3}
              y2={rect.y + rect.h}
            />
            <line
              className="ov-edge"
              x1={rect.x + (rect.w * 2) / 3}
              y1={rect.y}
              x2={rect.x + (rect.w * 2) / 3}
              y2={rect.y + rect.h}
            />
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

      <div ref={lensWrapRef} className="ov-lens" style={{ display: "none" }}>
        <canvas ref={lensCanvasRef} />
        <div ref={coordRef} className="ov-coord" style={{ left: 4, top: 112 }} />
      </div>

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
