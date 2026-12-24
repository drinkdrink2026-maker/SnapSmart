import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IcSparkles, IcClose, IcCopy, IcLoader, IcRefresh, IcCheck } from "./Icons";
import { dataUrlToCanvas } from "../lib/image";
import { Settings } from "../lib/tauri";
import { useLang, useT } from "../lib/i18n";
import { hasLlm, visionChat } from "../lib/aiClient";
import {
  QuickAnalysis,
  parseQuickAnalysis,
  quickAnalysisInstruction,
  shapeLabel,
} from "../lib/quickAnalyse";

/**
 * Post-capture popover: appears docked to the right edge of the workspace
 * after every screenshot and runs the image through the vision model straight
 * away — a one-line content read plus a bilingual reverse-engineered prompt
 * (subject / style / colour / light / composition / texture / resolution /
 * detail / lens / material), each block copyable on its own.
 */
function ratio(w: number, h: number): string {
  const g = (a: number, b: number): number => (b === 0 ? a : g(b, a % b));
  const d = g(w, h) || 1;
  return `${Math.round(w / d)}:${Math.round(h / d)}`;
}

export default function QuickAnalysisPopover({
  open,
  dataUrl,
  shotId,
  settings,
  onClose,
  onToast,
}: {
  open: boolean;
  dataUrl: string;
  shotId: string;
  settings: Settings;
  onClose: () => void;
  onToast: (m: string, k?: "info" | "ok" | "err") => void;
}) {
  const t = useT();
  const lang = useLang();
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [result, setResult] = useState<QuickAnalysis | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<string>("");
  /** Guards against a late reply from a previous shot overwriting a new one. */
  const runId = useRef(0);

  const copy = useCallback(
    async (text: string, key: string) => {
      await navigator.clipboard.writeText(text).catch(() => {});
      setCopied(key);
      onToast(t("ai.copyDone"), "ok");
      setTimeout(() => setCopied((c) => (c === key ? "" : c)), 1400);
    },
    [onToast, t]
  );

  const run = useCallback(async () => {
    if (!dataUrl) return;
    const my = ++runId.current;

    if (!hasLlm(settings)) {
      setState("error");
      setError(t("quick.needConfig"));
      return;
    }
    setState("loading");
    setError("");
    setResult(null);
    try {
      const canvas = await dataUrlToCanvas(dataUrl);
      if (my !== runId.current) return;
      const text = await visionChat({
        canvas,
        settings,
        needVisionText: t("ai.needVisionModel"),
        system:
          "你只输出一个 JSON 对象，不输出 Markdown 代码块、不输出解释。所有字段必须是合法 JSON 字符串、数组或 null。",
        instruction:
          quickAnalysisInstruction(lang) +
          "\n\n" +
          (lang === "zh"
            ? `图片参数（供参考）：${canvas.width}×${canvas.height}，宽高比 ${ratio(canvas.width, canvas.height)}`
            : `Image facts (for reference): ${canvas.width}×${canvas.height}, aspect ratio ${ratio(canvas.width, canvas.height)}`),
      });
      if (my !== runId.current) return;
      const parsed = parseQuickAnalysis(text);
      if (!parsed) {
        setState("error");
        setError(t("quick.parseFail"));
        return;
      }
      setResult(parsed);
      setState("done");
    } catch (e: any) {
      if (my !== runId.current) return;
      setState("error");
      setError(e?.message || String(e));
    }
  }, [dataUrl, settings, t, lang]);

  // New shot (or the popover being opened for the first time) → run again after
  // a brief delay so the main editor canvas paints smoothly first.
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      void run();
    }, 180);
    return () => clearTimeout(timer);
    // shotId is the identity of the capture; settings changes should not refire
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shotId]);

  // Leaving the popover open after closing resets for the next shot.
  useEffect(() => {
    if (!open) {
      runId.current++;
      setState("idle");
      setResult(null);
      setError("");
    }
  }, [open]);

  if (!open) return null;

  return createPortal(
    <aside className="qa-pop" role="dialog" aria-label={t("quick.title")}>
      <div className="qa-head">
        <div className="qa-title">
          <IcSparkles size={14} className="qa-glyph" />
          <span>{t("quick.title")}</span>
        </div>
        <div className="qa-head-actions">
          {state === "done" && (
            <button className="qa-icon-btn" title={t("quick.rerun")} onClick={() => run()}>
              <IcRefresh size={13} />
            </button>
          )}
          <button className="qa-icon-btn" title={t("common.close")} onClick={onClose}>
            <IcClose size={14} />
          </button>
        </div>
      </div>

      <div className="qa-body">
        {state === "loading" && (
          <div className="qa-loading">
            <IcLoader size={15} className="spark" />
            <span>{t("quick.reading")}</span>
          </div>
        )}

        {state === "error" && (
          <div className="qa-error">
            <div className="qa-error-text">{error}</div>
            <div className="qa-error-actions">
              <button className="qa-btn" onClick={() => run()}>
                {t("quick.retry")}
              </button>
            </div>
          </div>
        )}

        {state === "done" && result && (
          <>
            <div className="qa-section">
              <div className="qa-label">{t("quick.content")}</div>
              <div className="qa-summary">{result.summary}</div>
              {(result.tags.length > 0 || result.shape) && (
                <div className="qa-tags">
                  {result.shape && <span className="qa-tag qa-tag--shape">{shapeLabel(result.shape, lang)}</span>}
                  {result.tags.map((tag) => (
                    <span className="qa-tag" key={tag}>
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {result.promptZh && (
              <div className="qa-section">
                <div className="qa-label-row">
                  <span className="qa-label">Prompt · 中文</span>
                  <button
                    className="qa-copy"
                    onClick={() => copy(result.promptZh, "zh")}
                    title={t("quick.copyPrompt")}
                  >
                    {copied === "zh" ? <IcCheck size={12} /> : <IcCopy size={12} />}
                  </button>
                </div>
                <div className="qa-prompt">{result.promptZh}</div>
              </div>
            )}

            {result.promptEn && (
              <div className="qa-section">
                <div className="qa-label-row">
                  <span className="qa-label">Prompt · EN</span>
                  <button
                    className="qa-copy"
                    onClick={() => copy(result.promptEn, "en")}
                    title={t("quick.copyPrompt")}
                  >
                    {copied === "en" ? <IcCheck size={12} /> : <IcCopy size={12} />}
                  </button>
                </div>
                <div className="qa-prompt qa-prompt--en">{result.promptEn}</div>
              </div>
            )}

            {(result.promptZh || result.promptEn) && (
              <div className="qa-foot">
                <button
                  className="qa-btn qa-btn--primary"
                  onClick={() => copy([result.summary, "", result.promptZh, "", result.promptEn].filter(Boolean).join("\n"), "all")}
                >
                  {copied === "all" ? <IcCheck size={12} /> : <IcCopy size={12} />}
                  <span>{t("quick.copyAll")}</span>
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </aside>,
    document.body
  );
}
