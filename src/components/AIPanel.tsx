import { useEffect, useMemo, useRef, useState } from "react";
import {
  IcSparkles,
  IcClose,
  IcTextScan,
  IcWand,
  IcLayers,
  IcTranslate,
  IcSend,
  IcCopy,
  IcEdit,
  IcTrash,
  IcLoader,
  IcImage,
  IcCheck,
} from "./Icons";
import { ChatMessage, HistoryItem, Settings, llmChat } from "../lib/tauri";
import { runOcr } from "../lib/ocr";
import { removeBackground } from "../lib/smart";
import { ctx2d, makeCanvas, timeAgo } from "../lib/image";
import { DictKey, useLang, useT } from "../lib/i18n";
import { AI_JOBS, AiJob, Swatch, extractPalette, jobSpec, looksStructured, splitSections } from "../lib/aiJobs";

type Kind = "info" | "ok" | "err";

/** What the output card is showing. `job` carries the structured result. */
type Output =
  | { kind: "text"; body: string; job?: AiJob; palette?: Swatch[] }
  | { kind: "ocr"; body: string };

export default function AIPanel({
  getCanvas,
  settings,
  onToast,
  onReplaceShot,
  history,
  onEditHistory,
  onCopyHistory,
  onDeleteHistory,
  onSeeAll,
  actionReq,
  onActionConsumed,
}: {
  getCanvas: () => HTMLCanvasElement | null;
  settings: Settings;
  onToast: (m: string, k?: Kind) => void;
  onReplaceShot: (dataUrl: string, w: number, h: number) => void;
  history: HistoryItem[];
  onEditHistory: (id: string) => void;
  onCopyHistory: (id: string) => void;
  onDeleteHistory: (id: string) => void;
  onSeeAll: () => void;
  actionReq?: { id: string; n: number } | null;
  onActionConsumed?: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const zh = lang === "zh";
  const replyLang = zh ? "zh" : "en";
  const [busyKey, setBusyKey] = useState<DictKey | null>(null);
  const [output, setOutput] = useState<Output | null>(null);
  /** Structured view is the default for the three design jobs; toggle for raw. */
  const [view, setView] = useState<"sections" | "raw">("sections");
  const [ask, setAsk] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const runners = useRef<Record<string, () => void>>({});

  useEffect(() => {
    if (!actionReq) return;
    const fn = runners.current[actionReq.id];
    if (fn) fn();
    onActionConsumed?.();
  }, [actionReq]);

  if (collapsed) return null;

  const withCanvas = async (label: DictKey, fn: (c: HTMLCanvasElement) => Promise<void> | void) => {
    const c = getCanvas();
    if (!c) {
      onToast(t("ai.needShot"), "err");
      return;
    }
    setBusyKey(label);
    try {
      await fn(c);
    } catch (e: any) {
      onToast(e?.message || String(e), "err");
    } finally {
      setBusyKey(null);
    }
  };

  const doOcr = () =>
    withCanvas("ai.ocrRunning", async (c) => {
      const text = await runOcr(c, settings.ocr_lang);
      if (!text) {
        setOutput({ kind: "ocr", body: t("ai.ocrEmptyBody") });
        onToast(t("ai.ocrEmpty"), "err");
        return;
      }
      setOutput({ kind: "ocr", body: text });
      onToast(t("ai.ocrDone"), "ok");
    });

  const doRemoveBg = () =>
    withCanvas("ai.bgRunning", async (c) => {
      const res = removeBackground(c, settings.smart_tolerance);
      if (res.coverage < 0.01 || res.coverage > 0.985) {
        onToast(t("ai.bgLowContrast"), "err");
        return;
      }
      const img = new Image();
      img.src = c.toDataURL("image/png");
      await new Promise((r) => (img.onload = r));
      const out = makeCanvas(c.width, c.height);
      const octx = ctx2d(out);
      octx.drawImage(img, 0, 0);
      const data = octx.getImageData(0, 0, c.width, c.height);
      for (let i = 0, p = 3; i < res.alpha.length; i++, p += 4) {
        data.data[p] = Math.min(data.data[p], res.alpha[i]);
      }
      octx.putImageData(data, 0, 0);
      onReplaceShot(out.toDataURL("image/png"), c.width, c.height);
      onToast(t("ai.bgDone"), "ok");
    });

  /**
   * Downscale a canvas to a JPEG data URL small enough for a vision request.
   *
   * Every screenshot used to be sent as a full-resolution PNG — a 4K shot is
   * ~6 MB, which most providers reject outright. 1568px on the long edge is the
   * sweet spot the major vision APIs internally resize to anyway, so nothing is
   * lost and the request stays well under the size limit.
   */
  const toVisionDataUrl = (c: HTMLCanvasElement): string => {
    const MAX = 1568;
    const long = Math.max(c.width, c.height);
    const s = long > MAX ? MAX / long : 1;
    const w = Math.max(1, Math.round(c.width * s));
    const h = Math.max(1, Math.round(c.height * s));
    const out = makeCanvas(w, h);
    const octx = ctx2d(out);
    octx.imageSmoothingQuality = "high";
    octx.fillStyle = "#ffffff";
    octx.fillRect(0, 0, w, h);
    octx.drawImage(c, 0, 0, w, h);
    return out.toDataURL("image/jpeg", 0.9);
  };

  /**
   * Session palette: sampled once from the shot and reused by the style /
   * variants prompts. The model can see the image, but feeding it concrete
   * hex values anchors its answer to what is actually on screen instead of a
   * guess ("looks like navy blue…").
   */
  const samplePalette = (c: HTMLCanvasElement): Swatch[] => {
    const MAX = 240;
    const long = Math.max(c.width, c.height);
    const s = long > MAX ? MAX / long : 1;
    const w = Math.max(1, Math.round(c.width * s));
    const h = Math.max(1, Math.round(c.height * s));
    const small = makeCanvas(w, h);
    const sctx = ctx2d(small);
    sctx.drawImage(c, 0, 0, w, h);
    const data = sctx.getImageData(0, 0, w, h).data;
    return extractPalette(data, 6);
  };

  const paletteText = (p: Swatch[]) =>
    p.map((x) => `${x.hex} (${Math.round(x.share * 100)}%)`).join(", ");

  /**
   * Send a vision request: system prompt + one user turn carrying the image.
   *
   * Before this existed the image was never attached — the model received only
   * a text prompt ("summarise this screenshot") and had to invent an answer,
   * which is exactly why every reply felt off-topic.
   */
  const askVision = async (
    c: HTMLCanvasElement,
    instruction: string,
    system: string,
    extraText?: string,
    job?: AiJob,
    palette?: Swatch[]
  ) => {
    const dataUrl = toVisionDataUrl(c);
    const parts: ChatMessage["content"] = [
      { type: "text", text: extraText ? `${instruction}\n\n${extraText}` : instruction },
      { type: "image_url", image_url: { url: dataUrl } },
    ];
    let text: string;
    try {
      text = await llmChat([
        { role: "system", content: system },
        { role: "user", content: parts },
      ]);
    } catch (e: any) {
      // A text-only model answers the prompt and ignores the picture, which
      // reads as "答非所问". Make the real cause explicit instead of surfacing
      // a raw provider error.
      const msg = String(e?.message || e || "");
      if (/image|vision|multimodal|content.*type|unsupported/i.test(msg)) {
        throw new Error(t("ai.needVisionModel"));
      }
      throw e;
    }
    setView("sections");
    setOutput({ kind: "text", body: text, job, palette });
  };

  const needKey = () => {
    if (!settings.llm_api_key.trim()) {
      onToast(t("ai.needKey"), "err");
      return true;
    }
    return false;
  };

  /* ------------------------------------------------------------- AI jobs */

  const runJob = (job: AiJob) =>
    withCanvas(
      (job === "analyse"
        ? "ai.analyseRunning"
        : job === "style"
          ? "ai.styleRunning"
          : "ai.variantsRunning") as DictKey,
      async (c) => {
        if (needKey()) return;
        const spec = jobSpec(job, replyLang);
        const palette = samplePalette(c);
        const extra =
          palette.length && job !== "analyse"
            ? zh
              ? `（从画面实际采样到的主色，按占比排序，供参考：${paletteText(palette)}）`
              : `(Colours sampled from the image, by share, for reference: ${paletteText(palette)})`
            : undefined;
        await askVision(c, spec.instruction, spec.system, extra, job, palette);
      }
    );

  /* ------------------------------------------------------------- small jobs */

  /** Free-form question — the screenshot is attached so the answer is grounded. */
  const askAboutShot = (q: string) =>
    withCanvas("ai.thinking", async (c) => {
      if (needKey()) return;
      await askVision(
        c,
        q,
        zh
          ? "你是一个视觉助手。用户会附上一张截图并提问。请基于图片实际内容用中文简洁回答；如果图中确实没有相关信息，就直接说明看不到，不要编造。"
          : "You are a vision assistant. The user attaches a screenshot and asks a question. Answer concisely based on what is actually in the image; if the answer is not visible, say so instead of guessing."
      );
    });

  const translate = () =>
    withCanvas("ai.translating", async (c) => {
      if (needKey()) return;
      const ocr = await runOcr(c, settings.ocr_lang);
      if (!ocr) {
        onToast(t("ai.noTranslatable"), "err");
        return;
      }
      await askVision(
        c,
        zh
          ? `把图中的文字翻译成英文，保持原有的换行与条目结构。OCR 结果如下，请结合图片校正错字：\n\n${ocr}`
          : `Translate the text in the image into English, preserving line breaks and structure. The OCR result is below — use the image to correct mistakes:\n\n${ocr}`,
        zh ? "你是一名专业翻译。" : "You are a professional translator."
      );
    });

  runners.current = {
    ocr: doOcr,
    bg: doRemoveBg,
    translate,
    analyse: () => runJob("analyse"),
    style: () => runJob("style"),
    variants: () => runJob("variants"),
  };

  /* ---------------------------------------------------------------- render */

  const jobMeta: Record<AiJob, { id: AiJob; label: DictKey; busy: DictKey; icon: (p: any) => JSX.Element }> = {
    analyse: { id: "analyse", label: "ai.analyse", busy: "ai.analyseRunning", icon: IcImage },
    style: { id: "style", label: "ai.styleSummary", busy: "ai.styleRunning", icon: IcLayers },
    variants: { id: "variants", label: "ai.variants", busy: "ai.variantsRunning", icon: IcSparkles },
  };

  const quick: { id: string; label: DictKey; icon: (p: any) => JSX.Element; run: () => void; busy: DictKey }[] = [
    { id: "ocr", label: "ai.extract", icon: IcTextScan, run: doOcr, busy: "ai.ocrRunning" },
    { id: "bg", label: "ai.removeBg", icon: IcWand, run: doRemoveBg, busy: "ai.bgRunning" },
    { id: "translate", label: "ai.translate", icon: IcTranslate, run: translate, busy: "ai.translating" },
  ];

  const sections = useMemo(
    () => (output && output.kind === "text" && looksStructured(output.body) ? splitSections(output.body) : []),
    [output]
  );
  const showSections = view === "sections" && sections.length > 0 && output?.kind === "text";

  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    onToast(t("ai.copyDone"), "ok");
  };

  return (
    <aside className="ai-panel">
      <div className="panel-head">
        <div className="panel-title">
          <IcSparkles size={15} className="panel-title-glyph" />
          <span>{t("ai.title")}</span>
        </div>
        <button className="icon-btn" onClick={() => setCollapsed(true)} title={t("ai.collapse")}>
          <IcClose size={15} />
        </button>
      </div>

      <div className="panel-body">
        <div className="panel-q">{t("ai.prompt")}</div>

        <div className="ai-group">
          {AI_JOBS.map((id) => {
            const m = jobMeta[id];
            const Icon = m.icon;
            const active = busyKey === m.busy;
            return (
              <button
                key={id}
                className={"ai-action ai-action--main" + (active ? " is-busy" : "")}
                disabled={!!busyKey}
                onClick={() => runJob(id)}
              >
                <Icon size={15} className="ai-action-glyph" />
                <span className="ai-action-label">{t(m.label)}</span>
                {active ? (
                  <IcLoader size={13} className="spark" />
                ) : (
                  <span className="ai-eta">
                    {t("ai.eta", { eta: jobSpec(id, replyLang).eta[replyLang] })}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="ai-group ai-group--quick">
          {quick.map((q) => {
            const Icon = q.icon;
            const active = busyKey === q.busy;
            return (
              <button key={q.id} className="ai-action" disabled={!!busyKey} onClick={() => q.run()}>
                <Icon size={15} className="ai-action-glyph" />
                <span className="ai-action-label">{t(q.label)}</span>
                {active ? <IcLoader size={13} className="spark" /> : null}
              </button>
            );
          })}
        </div>

        <div className="ask-row">
          <input
            placeholder={t("ai.ask")}
            value={ask}
            disabled={!!busyKey}
            onChange={(e) => setAsk(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && ask.trim()) {
                const q = ask.trim();
                setAsk("");
                askAboutShot(q);
              }
            }}
          />
          <button
            className="ask-send"
            disabled={!ask.trim() || !!busyKey}
            onClick={() => {
              const q = ask.trim();
              if (!q) return;
              setAsk("");
              askAboutShot(q);
            }}
          >
            <IcSend size={14} />
          </button>
        </div>

        {busyKey && (
          <div className="center-load center-load--tight">
            <IcLoader size={15} /> <span>{t(busyKey)}</span>
          </div>
        )}

        {output && !busyKey && (
          <div className="ai-output ai-output--rich">
            {/* ---- header: title + view switch ---- */}
            <div className="ai-out-head">
              <span className="ai-out-title">
                {output.kind === "ocr"
                  ? t("ai.extract")
                  : output.job
                    ? t(jobMeta[output.job].label)
                    : t("ai.title")}
              </span>
              {output.kind === "text" && sections.length > 0 && (
                <span className="ai-view-switch">
                  <button
                    className={"ai-view-btn" + (view === "sections" ? " on" : "")}
                    onClick={() => setView("sections")}
                  >
                    {t("ai.structured")}
                  </button>
                  <button
                    className={"ai-view-btn" + (view === "raw" ? " on" : "")}
                    onClick={() => setView("raw")}
                  >
                    {t("ai.rawText")}
                  </button>
                </span>
              )}
            </div>

            {/* ---- palette chips: only for jobs that lean on colour ---- */}
            {output.kind === "text" && output.palette && output.palette.length > 0 && (
              <div className="ai-palette" title={t("ai.paletteHint")}>
                <span className="ai-palette-label">{t("ai.palette")}</span>
                <span className="ai-palette-chips">
                  {output.palette.map((sw) => (
                    <button
                      key={sw.hex}
                      className="ai-chip"
                      style={{ background: sw.hex }}
                      title={sw.hex}
                      onClick={() => copy(sw.hex)}
                    />
                  ))}
                </span>
              </div>
            )}

            {/* ---- body ---- */}
            {showSections ? (
              <div className="ai-sections">
                {sections.map((sec, i) => (
                  <div className="ai-sec" key={i}>
                    {sec.title && (
                      <div className="ai-sec-head">
                        <span className="ai-sec-title">{sec.title}</span>
                        {sec.body && (
                          <button
                            className="ai-sec-copy"
                            title={t("ai.copySection")}
                            onClick={() => copy(sec.title ? `${sec.title}\n${sec.body}` : sec.body)}
                          >
                            <IcCopy size={11} />
                          </button>
                        )}
                      </div>
                    )}
                    {sec.body && <div className="ai-sec-body">{sec.body}</div>}
                  </div>
                ))}
              </div>
            ) : (
              <div className={output.kind === "ocr" ? "ocr-text" : ""}>{output.body}</div>
            )}

            <div className="ai-output-actions">
              <button className="btn-ghost btn-ghost--sm" onClick={() => copy(output.body)}>
                <IcCopy size={13} /> <span>{t("ai.copyText")}</span>
              </button>
              <button className="btn-ghost btn-ghost--sm" onClick={() => setOutput(null)}>
                {t("common.clear")}
              </button>
            </div>
          </div>
        )}

        <div className="hist-head">
          <span>{t("ai.history")}</span>
          <button onClick={onSeeAll}>{t("ai.seeAll")} →</button>
        </div>

        {history.length === 0 && <div className="thumb-empty">{t("ai.noHistory")}</div>}

        {history.slice(0, 1).map((h) => (
          <div className="thumb-card" key={h.id}>
            <img src={h.thumb} alt="" />
            <div className="thumb-actions">
              <button title={t("common.copy")} onClick={() => onCopyHistory(h.id)}>
                <IcCopy size={12} />
              </button>
              <button title={t("common.edit")} onClick={() => onEditHistory(h.id)}>
                <IcEdit size={12} />
              </button>
              <button title={t("common.delete")} onClick={() => onDeleteHistory(h.id)}>
                <IcTrash size={12} />
              </button>
            </div>
            <div className="thumb-stamp">{timeAgo(h.created_at, lang)}</div>
          </div>
        ))}
      </div>
    </aside>
  );
}
