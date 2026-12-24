import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ctx2d, loadImage, makeCanvas } from "../lib/image";
import { Anno, Tool, drawAnnotations, uid } from "../lib/annotate";
import { segmentFromSeed } from "../lib/smart";
import { IcLoader } from "./Icons";
import { useT } from "../lib/i18n";

export interface Shot {
  id: string;
  dataUrl: string;
  width: number;
  height: number;
  mode: string;
}

export interface SmartOptionsProp {
  tolerance: number;
  edge: number;
  feather: number;
}

export interface EditorHandle {
  undo: () => void;
  redo: () => void;
  exportCanvas: () => HTMLCanvasElement | null;
  getFrame: () => { x: number; y: number; w: number; h: number };
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const COLORS = ["#2f6bff", "#ef4444", "#f5b301", "#22c55e", "#111827", "#ffffff"];
const WIDTHS = [1, 2, 4, 8];

type HandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

const HANDLES: { id: HandleId; cx: number; cy: number; cursor: string }[] = [
  { id: "nw", cx: 0, cy: 0, cursor: "nwse-resize" },
  { id: "n", cx: 0.5, cy: 0, cursor: "ns-resize" },
  { id: "ne", cx: 1, cy: 0, cursor: "nesw-resize" },
  { id: "e", cx: 1, cy: 0.5, cursor: "ew-resize" },
  { id: "se", cx: 1, cy: 1, cursor: "nwse-resize" },
  { id: "s", cx: 0.5, cy: 1, cursor: "ns-resize" },
  { id: "sw", cx: 0, cy: 1, cursor: "nesw-resize" },
  { id: "w", cx: 0, cy: 0.5, cursor: "ew-resize" },
];

const Editor = forwardRef<
  EditorHandle,
  {
    shot: Shot;
    tool: Tool;
    setTool: (t: Tool) => void;
    color: string;
    setColor: (c: string) => void;
    stroke: number;
    setStroke: (w: number) => void;
    onHistory: (canUndo: boolean, canRedo: boolean) => void;
    onShotChange: (dataUrl: string, w: number, h: number) => void;
    onUndoShot?: () => void;
    onRedoShot?: () => void;
    onToast: (msg: string, kind?: "info" | "ok" | "err") => void;
    onDone: () => void;
    smart: SmartOptionsProp;
  }
>(function Editor(props, ref) {
  const { shot, tool, setTool, color, setColor, stroke, setStroke } = props;
  const t = useT();

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [loaded, setLoaded] = useState(false);
  const [stage, setStage] = useState({ w: 820, h: 520 });
  const [stack, setStack] = useState<{ items: Anno[]; redo: Anno[] }>({
    items: [],
    redo: [],
  });
  const annos = stack.items;
  const redoStack = stack.redo;
  const [draft, setDraft] = useState<Anno | null>(null);
  const [frame, setFrame] = useState<Rect>({ x: 0, y: 0, w: shot.width, h: shot.height });
  const [textEdit, setTextEdit] = useState<{ x: number; y: number; value: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [widthMenu, setWidthMenu] = useState(false);

  const dragRef = useRef<{ mode: "handle" | "move" | "draw"; handle?: HandleId; start: Rect; px: number; py: number } | null>(null);

  const fit = Math.min(
    Math.max(0.05, (stage.w - 96) / shot.width),
    Math.max(0.05, (stage.h - 132) / shot.height),
    1
  );
  const dispW = shot.width * fit;
  const dispH = shot.height * fit;

  /* ------------------------------------------------------------- image load */
  const lastShotId = useRef("");
  useEffect(() => {
    setLoaded(false);
    if (lastShotId.current !== shot.id) {
      lastShotId.current = shot.id;
      setStack({ items: [], redo: [] });
      setFrame({ x: 0, y: 0, w: shot.width, h: shot.height });
    }
    loadImage(shot.dataUrl).then((img) => {
      imgRef.current = img;
      setLoaded(true);
    });
  }, [shot.dataUrl, shot.id, shot.width, shot.height]);

  /* ------------------------------------------------------------ stage size */
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setStage({ w: el.clientWidth, h: el.clientHeight });
    });
    ro.observe(el);
    setStage({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  /* ---------------------------------------------------------------- render */
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    if (canvas.width !== shot.width || canvas.height !== shot.height) {
      canvas.width = shot.width;
      canvas.height = shot.height;
    }
    const ctx = ctx2d(canvas);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, shot.width, shot.height);
    drawAnnotations(ctx, annos, draft);
  }, [annos, draft, shot.width, shot.height]);

  useEffect(() => {
    redraw();
  }, [redraw, loaded]);

  useEffect(() => {
    props.onHistory(annos.length > 0, redoStack.length > 0);
  }, [annos.length, redoStack.length]);

  /* ---------------------------------------------------------------- export */
  const exportCanvas = useCallback((): HTMLCanvasElement | null => {
    const img = imgRef.current;
    if (!img) return null;
    const full = makeCanvas(shot.width, shot.height);
    const fctx = ctx2d(full);
    fctx.drawImage(img, 0, 0, shot.width, shot.height);
    drawAnnotations(fctx, annos);

    const f = clampFrame(frame, shot.width, shot.height);
    const out = makeCanvas(f.w, f.h);
    ctx2d(out).drawImage(full, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
    return out;
  }, [annos, frame, shot.width, shot.height]);

  const undo = useCallback(() => {
    setStack((s) =>
      s.items.length
        ? { items: s.items.slice(0, -1), redo: [...s.redo, s.items[s.items.length - 1]] }
        : s
    );
  }, []);

  const redo = useCallback(() => {
    setStack((s) =>
      s.redo.length
        ? { items: [...s.items, s.redo[s.redo.length - 1]], redo: s.redo.slice(0, -1) }
        : s
    );
  }, []);

  useImperativeHandle(ref, () => ({
    undo,
    redo,
    exportCanvas,
    getFrame: () => clampFrame(frame, shot.width, shot.height),
  }));

  /* ------------------------------------------------------------ interaction */
  const toImage = (e: React.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / fit,
      y: (e.clientY - rect.top) / fit,
    };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!loaded || busy) return;
    const p = toImage(e);

    if (tool === "select") {
      dragRef.current = { mode: "move", start: { ...frame }, px: p.x, py: p.y };
      (e.target as Element).setPointerCapture?.(e.pointerId);
      return;
    }

    if (tool === "text") {
      setTextEdit({ x: p.x, y: p.y, value: "" });
      return;
    }

    if (tool === "smart") {
      runSmart(p.x, p.y);
      return;
    }

    const base: Anno = {
      id: uid(),
      type: tool as Anno["type"],
      color,
      width: Math.max(1, stroke / fit),
    };
    if (tool === "pen" || tool === "highlight") {
      base.points = [[p.x, p.y]];
    } else {
      base.from = [p.x, p.y];
      base.to = [p.x, p.y];
    }
    setDraft(base);
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!loaded) return;
    const p = toImage(e);

    const drag = dragRef.current;
    if (drag?.mode === "move") {
      const dx = p.x - drag.px;
      const dy = p.y - drag.py;
      setFrame({
        x: clamp(drag.start.x + dx, 0, shot.width - drag.start.w),
        y: clamp(drag.start.y + dy, 0, shot.height - drag.start.h),
        w: drag.start.w,
        h: drag.start.h,
      });
      return;
    }
    if (drag?.mode === "handle" && drag.handle) {
      setFrame(resizeFrame(drag.start, drag.handle, p.x - drag.px, p.y - drag.py, shot.width, shot.height));
      return;
    }
    if (!draft) return;
    if (draft.type === "pen" || draft.type === "highlight") {
      setDraft({ ...draft, points: [...(draft.points || []), [p.x, p.y]] });
    } else {
      setDraft({ ...draft, to: [p.x, p.y] });
    }
  };

  const onPointerUp = () => {
    if (dragRef.current?.mode !== "draw") dragRef.current = null;
    if (!draft) return;
    const isTiny =
      draft.from && draft.to
        ? Math.abs(draft.to[0] - draft.from[0]) < 3 && Math.abs(draft.to[1] - draft.from[1]) < 3
        : (draft.points?.length || 0) < 2;
    if (!isTiny) {
      setStack((s) => ({ items: [...s.items, draft], redo: [] }));
    }
    setDraft(null);
  };

  const startHandle = (e: React.PointerEvent, h: HandleId) => {
    e.stopPropagation();
    dragRef.current = { mode: "handle", handle: h, start: { ...frame }, px: 0, py: 0 };
    const rect = canvasRef.current!.getBoundingClientRect();
    dragRef.current.px = (e.clientX - rect.left) / fit;
    dragRef.current.py = (e.clientY - rect.top) / fit;
  };

  /* ----------------------------------------------------------- smart select */
  const runSmart = async (x: number, y: number) => {
    const img = imgRef.current;
    if (!img) return;
    setBusy(t("editor.analyzing"));
    await new Promise((r) => setTimeout(r, 30));
    try {
      const src = makeCanvas(shot.width, shot.height);
      ctx2d(src).drawImage(img, 0, 0);
      const res = segmentFromSeed(src, { x, y }, {
        tolerance: props.smart.tolerance,
        edgeSensitivity: props.smart.edge,
        feather: props.smart.feather,
      });
      if (res.coverage < 0.004 || res.quality === "weak") {
        props.onToast(t("editor.noSubject"), "err");
        return;
      }
      const out = makeCanvas(shot.width, shot.height);
      const octx = ctx2d(out);
      octx.drawImage(img, 0, 0);
      const data = octx.getImageData(0, 0, shot.width, shot.height);
      for (let i = 0, p = 3; i < res.alpha.length; i++, p += 4) {
        data.data[p] = Math.min(data.data[p], res.alpha[i]);
      }
      octx.putImageData(data, 0, 0);
      setFrame(res.bounds);
      props.onShotChange(out.toDataURL("image/png"), shot.width, shot.height);
      props.onToast(t("editor.selected", { n: (res.coverage * 100).toFixed(0) }), "ok");
      setTool("select");
    } finally {
      setBusy(null);
    }
  };

  /* ------------------------------------------------------------- shortcuts */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          if (redoStack.length) redo();
          else props.onRedoShot?.();
        } else {
          if (annos.length) undo();
          else {
            setFrame({ x: 0, y: 0, w: shot.width, h: shot.height });
            props.onUndoShot?.();
          }
        }
        return;
      }
      if (e.key === "Escape") {
        setTextEdit(null);
        setDraft(null);
        setWidthMenu(false);
      }
      const map: Record<string, Tool> = {
        v: "select",
        r: "rect",
        a: "arrow",
        t: "text",
        p: "pen",
        o: "shape",
        h: "highlight",
        s: "smart",
      };
      if (!meta && map[e.key.toLowerCase()]) setTool(map[e.key.toLowerCase()]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, setTool, annos.length, redoStack.length, props.onUndoShot, props.onRedoShot, shot.width, shot.height]);

  const commitText = () => {
    if (textEdit && textEdit.value.trim()) {
      setStack((s) => ({
        items: [
          ...s.items,
          {
            id: uid(),
            type: "text",
            color,
            width: 2,
            text: textEdit.value,
            at: [textEdit.x, textEdit.y],
            fontSize: Math.max(14, (stroke * 9) / fit),
          },
        ],
        redo: [],
      }));
    }
    setTextEdit(null);
  };

  const f = clampFrame(frame, shot.width, shot.height);

  return (
    <div className="stage" ref={stageRef}>
      {!loaded && (
        <div className="center-load">
          <IcLoader size={16} /> <span>{t("editor.loading")}</span>
        </div>
      )}

      {loaded && (
        <div
          className="canvas-wrap"
          style={{ width: dispW, height: dispH }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          <canvas
            ref={canvasRef}
            className="checker"
            style={{
              width: dispW,
              height: dispH,
              cursor:
                tool === "select" ? "default" : tool === "smart" ? "crosshair" : "crosshair",
            }}
          />

          {/* selection frame */}
          <div
            className="frame"
            style={{
              left: f.x * fit,
              top: f.y * fit,
              width: f.w * fit,
              height: f.h * fit,
            }}
          >
            <div className="frame-grid">
              <i style={{ left: "33.33%", top: 0, width: 1, height: "100%" }} />
              <i style={{ left: "66.66%", top: 0, width: 1, height: "100%" }} />
              <i style={{ top: "33.33%", left: 0, height: 1, width: "100%" }} />
              <i style={{ top: "66.66%", left: 0, height: 1, width: "100%" }} />
            </div>
          </div>

          {HANDLES.map((h) => (
            <div
              key={h.id}
              className="handle"
              style={{
                left: (f.x + f.w * h.cx) * fit,
                top: (f.y + f.h * h.cy) * fit,
                cursor: h.cursor,
              }}
              onPointerDown={(e) => startHandle(e, h.id)}
            />
          ))}

          <div
            className="badge badge--top"
            style={{ left: Math.max(0, f.x * fit), top: Math.max(2, f.y * fit - 22) }}
          >
            {Math.round(f.w)} × {Math.round(f.h)}
          </div>
          <div
            className="badge badge--bottom"
            style={{
              left: (f.x + f.w / 2) * fit,
              top: Math.min(dispH + 7, (f.y + f.h) * fit + 7),
            }}
          >
            {Math.round(f.w)} px
          </div>
          <div
            className="badge badge--right"
            style={{
              left: Math.min(dispW + 7, (f.x + f.w) * fit + 7),
              top: (f.y + f.h / 2) * fit - 9,
            }}
          >
            {Math.round(f.h)} px
          </div>

          {textEdit && (
            <input
              className="text-input-float"
              autoFocus
              value={textEdit.value}
              style={{ left: textEdit.x * fit, top: textEdit.y * fit }}
              onChange={(e) => setTextEdit({ ...textEdit, value: e.target.value })}
              onBlur={commitText}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitText();
                if (e.key === "Escape") setTextEdit(null);
              }}
            />
          )}

          {busy && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                background: "rgba(255,255,255,0.6)",
                display: "grid",
                placeItems: "center",
                zIndex: 20,
                backdropFilter: "blur(1px)",
              }}
            >
              <div className="center-load" style={{ padding: 0 }}>
                <IcLoader size={16} /> {busy}
              </div>
            </div>
          )}
        </div>
      )}

      {loaded && (
        <div className="float-bar">
          <div className="stroke-preview">
            <i style={{ height: Math.max(1.5, stroke) }} />
          </div>
          <div style={{ position: "relative" }}>
            <button className="mini-select" onClick={() => setWidthMenu((v) => !v)}>
              {stroke}px
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M6.5 9.5 12 15l5.5-5.5" />
              </svg>
            </button>
            {widthMenu && (
              <div
                style={{
                  position: "absolute",
                  bottom: 30,
                  left: -4,
                  background: "#fff",
                  border: "1px solid var(--border)",
                  borderRadius: 9,
                  boxShadow: "var(--shadow-md)",
                  padding: 4,
                  zIndex: 30,
                }}
              >
                {WIDTHS.map((w) => (
                  <button
                    key={w}
                    className="win-row"
                    style={{ padding: "5px 12px 5px 8px", gap: 8 }}
                    onClick={() => {
                      setStroke(w);
                      setWidthMenu(false);
                    }}
                  >
                    <span
                      style={{
                        display: "block",
                        width: 22,
                        height: w,
                        background: "var(--text)",
                        borderRadius: 4,
                      }}
                    />
                    <span className="t">{w}px</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="swatches">
            {COLORS.map((c) => (
              <button
                key={c}
                className={"swatch" + (color === c ? " active" : "")}
                style={{ background: c }}
                onClick={() => setColor(c)}
              />
            ))}
          </div>

          <button className="btn-done" onClick={props.onDone}>
            {t("editor.done")}
          </button>
        </div>
      )}
    </div>
  );
});

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

function clampFrame(f: Rect, w: number, h: number): Rect {
  const x = clamp(f.x, 0, w - 1);
  const y = clamp(f.y, 0, h - 1);
  return {
    x,
    y,
    w: clamp(f.w, 1, w - x),
    h: clamp(f.h, 1, h - y),
  };
}

function resizeFrame(
  start: Rect,
  handle: HandleId,
  dx: number,
  dy: number,
  maxW: number,
  maxH: number
): Rect {
  let { x, y, w, h } = start;
  if (handle.includes("w")) {
    const nx = clamp(start.x + dx, 0, start.x + start.w - 8);
    w = start.w + (start.x - nx);
    x = nx;
  }
  if (handle.includes("e")) {
    w = clamp(start.w + dx, 8, maxW - start.x);
  }
  if (handle.includes("n")) {
    const ny = clamp(start.y + dy, 0, start.y + start.h - 8);
    h = start.h + (start.y - ny);
    y = ny;
  }
  if (handle.includes("s")) {
    h = clamp(start.h + dy, 8, maxH - start.y);
  }
  return { x, y, w, h };
}

export default Editor;
