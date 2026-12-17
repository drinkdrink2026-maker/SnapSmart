import { useEffect, useRef, useState } from "react";
import {
  IcRegion,
  IcWindow,
  IcScreen,
  IcScroll,
  IcClock,
  IcChevron,
  IcCursor,
  IcRect,
  IcArrow,
  IcText,
  IcPen,
  IcShape,
  IcHighlight,
  IcUndo,
  IcRedo,
  IcCopy,
  IcDownload,
  IcWand,
} from "./Icons";
import type { Tool } from "../lib/annotate";
import { DictKey, useT } from "../lib/i18n";

const modes: { id: string; label: DictKey; icon: (p: any) => JSX.Element; disabled?: boolean }[] = [
  { id: "region", label: "mode.region", icon: IcRegion },
  { id: "window", label: "mode.window", icon: IcWindow },
  { id: "screen", label: "mode.screen", icon: IcScreen },
  { id: "scroll", label: "mode.scrolling", icon: IcScroll, disabled: true },
];

const tools: { id: Tool; icon: (p: any) => JSX.Element; title: DictKey }[] = [
  { id: "select", icon: IcCursor, title: "tool.select" },
  { id: "rect", icon: IcRect, title: "tool.rect" },
  { id: "arrow", icon: IcArrow, title: "tool.arrow" },
  { id: "text", icon: IcText, title: "tool.text" },
  { id: "pen", icon: IcPen, title: "tool.pen" },
  { id: "shape", icon: IcShape, title: "tool.ellipse" },
  { id: "highlight", icon: IcHighlight, title: "tool.highlight" },
  { id: "smart", icon: IcWand, title: "tool.smart" },
];

const delays = [0, 3, 5, 10];

export default function TopBar({
  mode,
  setMode,
  delay,
  setDelay,
  onCapture,
  tool,
  setTool,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  onCopy,
  onExport,
  hasShot,
  busy,
}: {
  mode: string;
  setMode: (m: string) => void;
  delay: number;
  setDelay: (d: number) => void;
  onCapture: (m: string) => void;
  tool: Tool;
  setTool: (t: Tool) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onCopy: () => void;
  onExport: () => void;
  hasShot: boolean;
  busy: boolean;
}) {
  const t = useT();
  const [timerOpen, setTimerOpen] = useState(false);
  const timerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!timerOpen) return;
    const h = (e: MouseEvent) => {
      if (!timerRef.current?.contains(e.target as Node)) setTimerOpen(false);
    };
    window.addEventListener("mousedown", h);
    return () => window.removeEventListener("mousedown", h);
  }, [timerOpen]);

  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="pill-group">
        {modes.map((m) => {
          const Icon = m.icon;
          return (
            <button
              key={m.id}
              className={"pill" + (mode === m.id && !m.disabled ? " active" : "")}
              disabled={m.disabled || busy}
              title={m.disabled ? t("mode.scrollingSoon") : t(m.label)}
              onClick={() => {
                setMode(m.id);
                onCapture(m.id);
              }}
            >
              <Icon size={15} />
              <span>{t(m.label)}</span>
            </button>
          );
        })}
        <div style={{ position: "relative" }} ref={timerRef}>
          <button
            className={"pill" + (delay > 0 ? " active" : "")}
            onClick={() => setTimerOpen((v) => !v)}
            disabled={busy}
          >
            <IcClock size={15} />
            <span>{delay > 0 ? `${delay}s` : t("topbar.timer")}</span>
            <IcChevron size={13} style={{ opacity: 0.6 }} />
          </button>
          {timerOpen && (
            <div className="popover popover-left">
              {delays.map((d) => (
                <button
                  key={d}
                  className="win-row"
                  onClick={() => {
                    setDelay(d);
                    setTimerOpen(false);
                  }}
                  style={{ padding: "6px 9px" }}
                >
                  <span className="t">
                    {d === 0 ? t("topbar.delayOff") : t("topbar.delaySec", { n: d })}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="tool-cluster">
        {tools.map((tl) => {
          const Icon = tl.icon;
          return (
            <button
              key={tl.id}
              className={"icon-btn" + (tool === tl.id ? " active" : "")}
              title={t(tl.title)}
              disabled={!hasShot && tl.id !== "select"}
              onClick={() => setTool(tl.id)}
            >
              <Icon size={17} />
            </button>
          );
        })}
        <div className="divider-v" />
        <button className="icon-btn" title={t("topbar.undo")} onClick={onUndo} disabled={!canUndo}>
          <IcUndo size={17} />
        </button>
        <button className="icon-btn" title={t("topbar.redo")} onClick={onRedo} disabled={!canRedo}>
          <IcRedo size={17} />
        </button>
      </div>

      <button
        className="icon-btn icon-btn--boxed"
        title={t("topbar.export")}
        onClick={onExport}
        disabled={!hasShot}
      >
        <IcDownload size={17} />
      </button>

      <button className="btn-primary btn-copy" onClick={onCopy} disabled={!hasShot}>
        <IcCopy size={16} />
        <span>{t("topbar.copy")}</span>
      </button>
    </header>
  );
}
