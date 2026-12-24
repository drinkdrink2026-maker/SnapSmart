import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Sidebar, { View } from "./components/Sidebar";
import TopBar from "./components/TopBar";
import Editor, { EditorHandle, Shot } from "./components/Editor";
import AIPanel from "./components/AIPanel";
import QuickAnalysisPopover from "./components/QuickAnalysisPopover";
import HistoryView from "./components/HistoryView";
import SettingsView from "./components/SettingsView";
import ToolsView from "./components/ToolsView";
import WindowPicker from "./components/WindowPicker";
import Toasts, { useToasts } from "./components/Toasts";
import { IcRegion, IcWindow, IcScreen, IcSparkles } from "./components/Icons";
import { Tool, uid } from "./lib/annotate";
import { dataUrlToCanvas, makeThumb } from "./lib/image";
import {
  I18nContext,
  IS_MAC,
  Lang,
  formatShortcut,
  makeT,
  readStoredLang,
  storeLang,
  useT,
} from "./lib/i18n";
import {
  DEFAULT_SETTINGS,
  HistoryItem,
  Settings,
  WinInfo,
  captureDirect,
  checkPermissions,
  clearHistory,
  copyImage,
  deleteHistory,
  getSettings,
  getCapture,
  isTauri,
  listHistory,
  listWindows,
  logMsg,
  onCaptureFailed,
  onCaptureReady,
  onHistoryAdded,
  onPermissionDenied,
  onPermissionGranted,
  onPermissionNeeded,
  openScreenSettings,
  readHistory,
  requestPermission,
  saveHistory,
  savePngFile,
  setSettings,
  startCapture,
  takePendingCapture,
  takePendingCaptureBytes,
} from "./lib/tauri";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";

export default function App() {
  const [view, setView] = useState<View>("home");
  const [mode, setMode] = useState("region");
  const [delay, setDelay] = useState(0);
  const [tool, setTool] = useState<Tool>("select");
  const [color, setColor] = useState("#2f6bff");
  const [stroke, setStroke] = useState(2);
  const [shot, setShot] = useState<Shot | null>(null);
  const [shotUndo, setShotUndo] = useState<Shot[]>([]);
  const [shotRedo, setShotRedo] = useState<Shot[]>([]);
  const [hist, setHist] = useState({ canUndo: false, canRedo: false });
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [settings, setSettingsState] = useState<Settings>({
    ...DEFAULT_SETTINGS,
    // localStorage wins on the very first paint so the window does not flash
    // Chinese for one frame before get_settings() resolves.
    lang: readStoredLang(),
  });
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<{ open: boolean; loading: boolean; list: WinInfo[] }>({
    open: false,
    loading: false,
    list: [],
  });
  const [actionReq, setActionReq] = useState<{ id: string; n: number } | null>(null);
  /** Post-capture quick analysis popover — auto-opens on every new shot. */
  const [quickOpen, setQuickOpen] = useState(false);
  /** True while we wait for the user to answer the macOS screen-recording dialog. */
  const [permWait, setPermWait] = useState(false);
  /** True when the app knows it cannot record the screen yet. */
  const [permMissing, setPermMissing] = useState(false);

  const editorRef = useRef<EditorHandle>(null);
  const { toasts, push } = useToasts();

  /* ----------------------------------------------------------------- i18n */
  const lang = (settings.lang === "en" ? "en" : "zh") as Lang;
  const t = useMemo(() => makeT(lang), [lang]);
  const i18nValue = useMemo(() => ({ lang, t }), [lang, t]);

  /** Keep the DOM in sync so the capture overlay can pick up the same language. */
  useEffect(() => {
    storeLang(lang);
    document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
  }, [lang]);

  const adoptShotFast = useCallback(
    (
      url: string,
      width: number,
      height: number,
      shotMode: string,
      opts?: { autoCopied?: boolean; historyHandled?: boolean; source?: string }
    ) => {
      const id = uid();
      setShotUndo([]);
      setShotRedo([]);
      setShot({ id, dataUrl: url, width, height, mode: shotMode });
      setQuickOpen(true);
      setView("home");
      setTool("select");
      setColor("#2f6bff");
      setStroke(2);

      // Run clipboard & history I/O asynchronously in the background so the
      // editor displays the new screenshot immediately without stalling.
      if (!opts?.autoCopied && settings.auto_copy && url.startsWith("data:")) {
        void copyImage(url).catch(() => {});
      }
      if (!opts?.historyHandled && url.startsWith("data:")) {
        void dataUrlToCanvas(url)
          .then((canvas) => {
            const thumb = makeThumb(canvas, 280);
            return saveHistory({
              dataUrl: url,
              thumb,
              width: canvas.width,
              height: canvas.height,
              mode: shotMode,
              source: opts?.source ?? "capture",
            });
          })
          .then((item) => {
            if (item) setHistory((prev) => [item, ...prev].slice(0, 200));
          })
          .catch(() => {});
      }
    },
    [settings.auto_copy]
  );

  const adoptShot = useCallback(
    async (dataUrl: string, shotMode: string, source = "capture") => {
      const canvas = await dataUrlToCanvas(dataUrl);
      adoptShotFast(dataUrl, canvas.width, canvas.height, shotMode, { source });
    },
    [adoptShotFast]
  );

  const replaceShotWithUndo = useCallback((url: string, w: number, h: number) => {
    setShot((prev) => {
      if (!prev) return prev;
      setShotUndo((u) => [...u.slice(-9), prev]);
      setShotRedo([]);
      return { ...prev, dataUrl: url, width: w, height: h };
    });
  }, []);

  const handleUndo = useCallback(() => {
    if (hist.canUndo) {
      editorRef.current?.undo();
      return;
    }
    if (shotUndo.length && shot) {
      const prev = shotUndo[shotUndo.length - 1];
      setShotUndo((u) => u.slice(0, -1));
      setShotRedo((r) => [...r, shot]);
      setShot(prev);
    }
  }, [hist.canUndo, shotUndo, shot]);

  const handleRedo = useCallback(() => {
    if (hist.canRedo) {
      editorRef.current?.redo();
      return;
    }
    if (shotRedo.length && shot) {
      const next = shotRedo[shotRedo.length - 1];
      setShotRedo((r) => r.slice(0, -1));
      setShotUndo((u) => [...u, shot]);
      setShot(next);
    }
  }, [hist.canRedo, shotRedo, shot]);

  /* ------------------------------------------------------------ bootstrap */
  useEffect(() => {
    (async () => {
      const [s, h] = await Promise.all([getSettings(), listHistory()]);
      setSettingsState(s);
      setHistory(h);
      const p = await checkPermissions().catch(() => ({ screen: true, platform: "" }));
      if (!p.screen) {
        setPermMissing(true);
        push(makeT((s.lang === "en" ? "en" : "zh") as Lang)("app.permBootMissing"), "err");
      }
      // Browser preview helpers: ?demo=1 loads a synthetic capture,
      // ?view=history|tools|settings jumps to that page.
      const q = new URLSearchParams(location.search);
      const v = q.get("view");
      if (v === "history" || v === "tools" || v === "settings") setView(v);
      if (q.has("demo") || q.has("view")) {
        const cap = await getCapture();
        if (cap) await adoptShot(cap.data_url, "region");
        if (v === "history" || v === "tools" || v === "settings") setView(v);
      }
    })();
  }, []);

  /* --------------------------------------------------- capture completion */
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let disposeFail: (() => void) | undefined;
    let disposeHist: (() => void) | undefined;
    let disposeNeed: (() => void) | undefined;
    let disposeGranted: (() => void) | undefined;
    let disposeDenied: (() => void) | undefined;
    onCaptureReady(async (meta) => {
      if (meta?.binary) {
        try {
          const buf = await takePendingCaptureBytes();
          if (!buf || !buf.byteLength) return;
          const url = URL.createObjectURL(new Blob([buf], { type: "image/png" }));
          logMsg(`capture ready (binary), bytes=${buf.byteLength}`);
          adoptShotFast(url, meta.width, meta.height, meta.mode || "region", {
            autoCopied: !!meta.auto_copied,
            historyHandled: !!meta.history_handled,
          });
          return;
        } catch (e) {
          logMsg(`capture ready binary read failed: ${String(e)}`);
        }
      }
      const data = await takePendingCapture();
      logMsg(`capture ready, bytes=${data ? data.length : 0}`);
      if (!data) return;
      await adoptShot(data, meta?.mode || "region");
    }).then((un) => (dispose = un));
    onHistoryAdded((item) => {
      if (item) setHistory((prev) => [item, ...prev.filter((x) => x.id !== item.id)].slice(0, 200));
    }).then((un) => (disposeHist = un));
    onCaptureFailed((reason) => {
      push(t("app.captureFailed", { reason }), "err");
      setBusy(false);
    }).then((un) => (disposeFail = un));

    // macOS consent flow: the system dialog is up, so explain what to do and
    // keep the spinner alive; the pending capture resumes on its own afterwards.
    onPermissionNeeded(() => {
      setPermWait(true);
      setBusy(true);
      push(t("app.permNeeded"), "info");
    }).then((un) => (disposeNeed = un));
    onPermissionGranted(() => {
      setPermWait(false);
      setPermMissing(false);
      push(t("app.permResumed"), "ok");
    }).then((un) => (disposeGranted = un));
    onPermissionDenied(() => {
      setPermWait(false);
      setBusy(false);
    }).then((un) => (disposeDenied = un));

    return () => {
      dispose?.();
      disposeFail?.();
      disposeHist?.();
      disposeNeed?.();
      disposeGranted?.();
      disposeDenied?.();
    };
  }, [adoptShot, adoptShotFast, t]);

  const handleErr = (e: any) => {
    const msg = typeof e === "string" ? e : e?.message || String(e);
    logMsg(`capture error: ${msg}`);
    setPermWait(false);
    setBusy(false);
    if (msg.includes("NEED_PERMISSION")) {
      push(t("app.permDenied"), "err");
      setView("settings");
      return;
    }
    push(msg, "err");
  };

  /* --------------------------------------------------------------- capture */
  const doCapture = async (m: string) => {
    if (m === "scroll") {
      push(t("app.scrolling"), "info");
      return;
    }
    if (m === "window") {
      setPicker({ open: true, loading: true, list: [] });
      const list = await listWindows().catch(() => []);
      if (!list.length) {
        setPicker({ open: false, loading: false, list: [] });
        push(t("app.windowEmpty"), "info");
        setMode("region");
        await doCapture("region");
        return;
      }
      setPicker({ open: true, loading: false, list });
      return;
    }
    setBusy(true);
    try {
      if (m === "screen") {
        const r = await captureDirect("screen", delay * 1000);
        if (r.blank) push(t("app.blankShot"), "err");
        await adoptShot(r.data_url, "screen");
      } else if (!isTauri) {
        // browser preview: no native overlay, use the mock capture directly
        const cap = await getCapture();
        if (cap) await adoptShot(cap.data_url, "region");
      } else {
        await startCapture("region", delay * 1000);
      }
    } catch (e) {
      handleErr(e);
    } finally {
      setBusy(false);
    }
  };

  const pickWindow = async (index: number) => {
    setPicker({ open: false, loading: false, list: [] });
    setBusy(true);
    try {
      const r = await captureDirect("window", 0, index);
      await adoptShot(r.data_url, "window");
    } catch (e) {
      handleErr(e);
    } finally {
      setBusy(false);
    }
  };

  /* ---------------------------------------------------------------- export */
  const exportCanvas = () => editorRef.current?.exportCanvas() || null;

  const doCopy = async () => {
    const c = exportCanvas();
    if (!c) return;
    try {
      await copyImage(c.toDataURL("image/png"));
      push(t("app.copied"), "ok");
    } catch (e) {
      handleErr(e);
    }
  };

  const doExport = async () => {
    const c = exportCanvas();
    if (!c) return;
    const url = c.toDataURL("image/png");
    const stamp = new Date()
      .toISOString()
      .replace(/[:T]/g, "-")
      .slice(0, 19);
    if (!isTauri) {
      const a = document.createElement("a");
      a.href = url;
      a.download = `SnapSmart-${stamp}.png`;
      a.click();
      push(t("app.downloaded"), "ok");
      return;
    }
    try {
      const path = await saveDialog({
        defaultPath: settings.save_dir
          ? `${settings.save_dir}/SnapSmart-${stamp}.png`
          : `SnapSmart-${stamp}.png`,
        filters: [{ name: t("app.pngFilter"), extensions: ["png"] }],
      });
      if (!path) return;
      await savePngFile(path, url);
      push(t("app.exported"), "ok");
    } catch (e) {
      handleErr(e);
    }
  };

  const doDone = async () => {
    const c = exportCanvas();
    if (!c) return;
    const url = c.toDataURL("image/png");
    try {
      await copyImage(url);
    } catch {
      /* clipboard may be unavailable */
    }
    const thumb = makeThumb(c, 280);
    const item = await saveHistory({
      dataUrl: url,
      thumb,
      width: c.width,
      height: c.height,
      mode: "edit",
      source: "edit",
    }).catch(() => null);
    if (item) setHistory((prev) => [item, ...prev].slice(0, 200));
    push(t("editor.doneToast"), "ok");
  };

  /* --------------------------------------------------------------- history */
  const openHistory = async (id: string) => {
    const data = await readHistory(id);
    if (!data) return;
    const canvas = await dataUrlToCanvas(data);
    setShot({ id: uid(), dataUrl: data, width: canvas.width, height: canvas.height, mode: "history" });
    setView("home");
    setTool("select");
  };

  const copyHistory = async (id: string) => {
    const data = await readHistory(id);
    if (!data) return;
    await copyImage(data);
    push(t("app.copied"), "ok");
  };

  const removeHistory = async (id: string) => {
    await deleteHistory(id);
    setHistory((prev) => prev.filter((h) => h.id !== id));
    push(t("history.deleted"), "ok");
  };

  const wipeHistory = async () => {
    await clearHistory();
    setHistory([]);
    push(t("history.cleared"), "ok");
  };

  /* -------------------------------------------------------------- settings */
  const saveSettings = async (s: Settings) => {
    await setSettings(s);
    setSettingsState(s);
  };

  /* ---------------------------------------------------------------- render */
  const runToolAction = (id: string) => {
    if (!shot) {
      push(t("tools.needShot"), "err");
      return;
    }
    setView("home");
    if (id === "smart") {
      setTool("smart");
      push(t("tools.smartHint"), "info");
      return;
    }
    setActionReq({ id, n: Date.now() });
  };

  return (
    <I18nContext.Provider value={i18nValue}>
      <div className="app">
        <Sidebar view={view} onChange={setView} />

        {permWait && (
          <div className="perm-wait" role="status">
            <span className="perm-wait-dot" />
            <div className="perm-wait-text">
              <b>{t("app.permWaitTitle")}</b>
              <p>{t("app.permWaitBody")}</p>
            </div>
          </div>
        )}

        {!permWait && permMissing && (
          <div className="perm-wait perm-missing" role="alert">
            <span className="perm-wait-dot perm-wait-dot--warn" />
            <div className="perm-wait-text">
              <b>{t("app.permMissingTitle")}</b>
              <p>{t("app.permMissingBody")}</p>
              <div className="perm-actions">
                <button
                  className="btn-primary perm-btn"
                  onClick={async () => {
                    setPermWait(true);
                    await requestPermission().catch(() => {});
                    // Give the user a moment, then re-check; the Rust side keeps
                    // polling too and will fire permission-granted on its own.
                    for (let i = 0; i < 20; i++) {
                      await new Promise((r) => setTimeout(r, 500));
                      const p = await checkPermissions().catch(() => null);
                      if (p?.screen) {
                        setPermMissing(false);
                        setPermWait(false);
                        push(t("app.permGranted"), "ok");
                        return;
                      }
                    }
                    setPermWait(false);
                  }}
                >
                  {t("app.permGrantNow")}
                </button>
                <button
                  className="btn-ghost perm-btn"
                  onClick={() => {
                    openScreenSettings().catch(() => {});
                    push(t("settings.permOpened"), "info");
                  }}
                >
                  {t("settings.permOpen")}
                </button>
                <button
                  className="btn-ghost perm-btn"
                  onClick={async () => {
                    const p = await checkPermissions().catch(() => null);
                    if (p?.screen) {
                      setPermMissing(false);
                      push(t("settings.permReady"), "ok");
                    } else {
                      push(t("app.permStillDenied"), "err");
                    }
                  }}
                >
                  {t("app.permRecheck")}
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="main">
          <TopBar
            mode={mode}
            setMode={setMode}
            delay={delay}
            setDelay={setDelay}
            onCapture={doCapture}
            tool={tool}
            setTool={setTool}
            onUndo={handleUndo}
            onRedo={handleRedo}
            canUndo={hist.canUndo || shotUndo.length > 0}
            canRedo={hist.canRedo || shotRedo.length > 0}
            onCopy={doCopy}
            onExport={doExport}
            hasShot={!!shot}
            busy={busy}
          />

          {view === "home" && (
            <div className="workspace">
              {shot ? (
                <Editor
                  key={shot.id}
                  ref={editorRef}
                  shot={shot}
                  tool={tool}
                  setTool={setTool}
                  color={color}
                  setColor={setColor}
                  stroke={stroke}
                  setStroke={setStroke}
                  smart={{
                    tolerance: settings.smart_tolerance,
                    edge: settings.smart_edge,
                    feather: settings.smart_feather,
                  }}
                  onHistory={(a, b) => setHist({ canUndo: a, canRedo: b })}
                  onShotChange={replaceShotWithUndo}
                  onUndoShot={handleUndo}
                  onRedoShot={handleRedo}
                  onToast={push}
                  onDone={doDone}
                />
              ) : (
                <EmptyStage busy={busy} onCapture={doCapture} shortcut={settings.shortcut} />
              )}

              <AIPanel
                getCanvas={() => editorRef.current?.exportCanvas() || null}
                settings={settings}
                onToast={push}
                onReplaceShot={replaceShotWithUndo}
                history={history}
                onEditHistory={openHistory}
                onCopyHistory={copyHistory}
                onDeleteHistory={removeHistory}
                onSeeAll={() => setView("history")}
                actionReq={actionReq}
                onActionConsumed={() => setActionReq(null)}
              />

              <QuickAnalysisPopover
                open={quickOpen && !!shot}
                dataUrl={shot?.dataUrl ?? ""}
                shotId={shot?.id ?? ""}
                settings={settings}
                onClose={() => setQuickOpen(false)}
                onToast={push}
              />
            </div>
          )}

          {view === "history" && (
            <HistoryView
              items={history}
              onEdit={openHistory}
              onCopy={copyHistory}
              onDelete={removeHistory}
              onClear={wipeHistory}
              onRefresh={async () => setHistory(await listHistory())}
            />
          )}

          {view === "tools" && <ToolsView onRun={runToolAction} />}

          {view === "settings" && (
            <SettingsView settings={settings} onSave={saveSettings} onToast={push} />
          )}
        </div>

        {picker.open && (
          <WindowPicker
            windows={picker.list}
            loading={picker.loading}
            onPick={pickWindow}
            onClose={() => setPicker({ open: false, loading: false, list: [] })}
          />
        )}

        <Toasts toasts={toasts} />
      </div>
    </I18nContext.Provider>
  );
}

function EmptyStage({
  busy,
  onCapture,
  shortcut,
}: {
  busy: boolean;
  onCapture: (m: string) => void;
  shortcut: string;
}) {
  const t = useT();
  const items = [
    { id: "region", icon: IcRegion, label: t("app.stageRegion"), hint: t("app.stageRegionHint") },
    { id: "window", icon: IcWindow, label: t("app.stageWindow"), hint: t("app.stageWindowHint") },
    { id: "screen", icon: IcScreen, label: t("app.stageScreen"), hint: t("app.stageScreenHint") },
  ];
  return (
    <div className="stage">
      <div className="stage-empty">
        <div className="empty-icon">
          <IcSparkles size={26} />
        </div>
        <h3>{busy ? t("app.emptyPreparing") : t("app.emptyTitle")}</h3>
        <p>{t("app.emptyHint", { combo: formatShortcut(shortcut, IS_MAC) })}</p>
        <div className="stage-actions">
          {items.map((it) => {
            const Icon = it.icon;
            return (
              <button
                key={it.id}
                className="btn-ghost stage-action"
                disabled={busy}
                onClick={() => onCapture(it.id)}
                title={it.hint}
              >
                <Icon size={19} className="stage-action-glyph" />
                <span className="stage-action-label">{it.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
