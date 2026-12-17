import { useCallback, useEffect, useState } from "react";
import {
  Settings,
  ShortcutStatus,
  appInfo,
  openScreenSettings,
  requestPermission,
  checkPermissions,
  shortcutStatus,
} from "../lib/tauri";
import { IcCheck } from "./Icons";
import { LANGUAGES, Lang, formatShortcut, shortcutFromEvent, useLang, useT } from "../lib/i18n";
import { MODEL_PRESETS, matchPreset } from "../lib/modelPresets";

export default function SettingsView({
  settings,
  onSave,
  onToast,
}: {
  settings: Settings;
  onSave: (s: Settings) => void;
  onToast: (m: string, k?: "info" | "ok" | "err") => void;
}) {
  const t = useT();
  const lang = useLang();
  const [s, setS] = useState<Settings>(settings);
  const [info, setInfo] = useState<{ version: string; platform: string; arch: string } | null>(null);
  const [perm, setPerm] = useState<boolean | null>(null);
  const [recording, setRecording] = useState(false);
  const [sc, setSc] = useState<ShortcutStatus | null>(null);

  // When a preset is picked, both the base URL and the model are written at
  // once. A key stored for a different provider would silently 401, so it is
  // kept only when the host stays the same; otherwise the field is cleared and
  // the save is blocked until a key for the new provider is entered.
  const preset = matchPreset(s.llm_base_url, s.llm_model);
  const sameHost = (a: string, b: string) => {
    try {
      return new URL(a).host === new URL(b).host;
    } catch {
      return false;
    }
  };
  const applyPreset = (id: string) => {
    const p = MODEL_PRESETS.find((x) => x.id === id);
    if (!p || p.id === "custom") return;
    const keepKey = sameHost(s.llm_base_url, p.baseUrl);
    setS({
      ...s,
      llm_base_url: p.baseUrl,
      llm_model: p.model,
      llm_api_key: keepKey ? s.llm_api_key : "",
    });
    onToast(t("settings.presetApply", { name: p.label }), "ok");
  };
  /** The provider and model are saved even when a key is missing, so the user
   *  can come back and paste it later; they just get a pointer to the field. */
  const keyMissing = !s.llm_api_key.trim() && !!s.llm_base_url.trim();

  const isMac = info?.platform === "macos" || /Mac/.test(navigator.platform);

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v });

  const refreshShortcut = useCallback(async () => {
    const st = await shortcutStatus().catch(() => null);
    if (st) setSc(st);
  }, []);

  useEffect(() => {
    refreshShortcut();
    appInfo().then(setInfo).catch(() => {});
  }, [refreshShortcut]);

  /* key capture for the shortcut field */
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecording(false);
        return;
      }
      const combo = shortcutFromEvent(e);
      if (combo) {
        set("shortcut", combo);
        setRecording(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, s]);

  const save = async () => {
    onSave(s);
    onToast(t("settings.saved"), "ok");
    // give the backend a beat to rebind before asking which combo won
    setTimeout(refreshShortcut, 120);
  };

  const activeLabel = sc?.ok ? formatShortcut(sc.active, isMac) : "";
  const conflict = sc && !sc.ok;

  return (
    <div className="view">
      <div className="view-head">
        <div className="view-head-text">
          <div className="view-title">{t("settings.title")}</div>
          <div className="view-sub">{t("settings.sub")}</div>
        </div>
        <button className="btn-primary view-head-btn" onClick={save}>
          <IcCheck size={15} /> <span>{t("common.save")}</span>
        </button>
      </div>

      <div className="view-scroll">
        {/* ------------------------------------------------------- language */}
        <div className="card">
          <h4>{t("settings.langTitle")}</h4>
          <p className="hint">{t("settings.langHint")}</p>
          <div className="field">
            <label>{t("settings.langTitle")}</label>
            <div className="seg">
              {LANGUAGES.map((l) => (
                <button
                  key={l.id}
                  className={"seg-item" + (lang === l.id ? " on" : "")}
                  onClick={() => {
                    const next: Settings = { ...s, lang: l.id as Lang };
                    setS(next);
                    onSave(next); // apply immediately, no restart
                  }}
                >
                  {l.native}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* ------------------------------------------------------- behaviour */}
        <div className="card">
          <h4>{t("settings.behaviorTitle")}</h4>

          <div className="field">
            <label>{t("settings.autoCopy")}</label>
            <button
              className={"switch" + (s.auto_copy ? " on" : "")}
              onClick={() => set("auto_copy", !s.auto_copy)}
              aria-pressed={s.auto_copy}
            >
              <i />
            </button>
          </div>

          <div className="field">
            <label>{t("settings.shortcut")}</label>
            <div className="field-control">
              <button
                className={"shortcut-input" + (recording ? " recording" : "")}
                onClick={() => setRecording((v) => !v)}
                title={t("settings.shortcutRecord")}
              >
                {recording ? (
                  <span className="shortcut-recording">{t("settings.shortcutRecording")}</span>
                ) : (
                  <kbd>{formatShortcut(s.shortcut, isMac)}</kbd>
                )}
              </button>
              {activeLabel && (
                <span className="shortcut-status ok">
                  {t("settings.shortcutActive", { combo: activeLabel })}
                </span>
              )}
              {conflict && (
                <span className="shortcut-status warn">
                  {sc && sc.tried.length > 1
                    ? t("settings.shortcutNone")
                    : t("settings.shortcutConflict")}
                </span>
              )}
            </div>
          </div>

          <div className="field">
            <label>{t("settings.shortcutMode")}</label>
            <select
              value={s.shortcut_mode}
              onChange={(e) => set("shortcut_mode", e.target.value)}
            >
              <option value="auto">{t("settings.shortcutModeAuto")}</option>
              <option value="strict">{t("settings.shortcutModeStrict")}</option>
            </select>
          </div>
          <p className="hint hint--tight">{t("settings.shortcutHint")}</p>

          <div className="field">
            <label>{t("settings.saveDir")}</label>
            <input
              type="text"
              value={s.save_dir}
              onChange={(e) => set("save_dir", e.target.value)}
              placeholder={t("settings.saveDirHint")}
            />
          </div>
        </div>

        {/* -------------------------------------------------- recognition */}
        <div className="card">
          <h4>{t("settings.recogTitle")}</h4>
          <p className="hint">{t("settings.recogHint")}</p>

          <div className="field">
            <label>{t("settings.ocrLang")}</label>
            <select value={s.ocr_lang} onChange={(e) => set("ocr_lang", e.target.value)}>
              <option value="chi_sim+eng">{t("settings.ocrBoth")}</option>
              <option value="chi_sim">{t("settings.ocrZh")}</option>
              <option value="eng">{t("settings.ocrEn")}</option>
            </select>
          </div>

          <div className="field">
            <label>{t("settings.smartTolerance")}</label>
            <div className="field-control">
              <input
                type="range"
                min={12}
                max={80}
                value={s.smart_tolerance}
                onChange={(e) => set("smart_tolerance", Number(e.target.value))}
              />
              <span className="range-value">{s.smart_tolerance}</span>
            </div>
          </div>
          <p className="hint hint--tight">{t("settings.smartToleranceHint")}</p>

          <div className="field">
            <label>{t("settings.smartEdge")}</label>
            <div className="field-control">
              <input
                type="range"
                min={1}
                max={100}
                value={s.smart_edge}
                onChange={(e) => set("smart_edge", Number(e.target.value))}
              />
              <span className="range-value">{s.smart_edge}</span>
            </div>
          </div>
          <p className="hint hint--tight">{t("settings.smartEdgeHint")}</p>

          <div className="field">
            <label>{t("settings.smartFeather")}</label>
            <div className="field-control">
              <input
                type="range"
                min={0}
                max={4}
                value={s.smart_feather}
                onChange={(e) => set("smart_feather", Number(e.target.value))}
              />
              <span className="range-value">{s.smart_feather}px</span>
            </div>
          </div>
        </div>

        {/* --------------------------------------------------------- AI */}
        <div className="card">
          <h4>{t("settings.aiTitle")}</h4>
          <p className="hint">{t("settings.aiHint")}</p>

          <div className="field">
            <label>{t("settings.preset")}</label>
            <select
              value={preset ? preset.id : "custom"}
              onChange={(e) => applyPreset(e.target.value)}
            >
              {!preset && <option value="custom">{t("settings.presetCurrent")}</option>}
              {MODEL_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <p className="hint hint--tight">{t("settings.presetHint")}</p>

          <div className="field">
            <label>{t("settings.apiUrl")}</label>
            <input
              type="text"
              value={s.llm_base_url}
              onChange={(e) => set("llm_base_url", e.target.value)}
              placeholder="https://api.openai.com/v1"
            />
          </div>
          <div className="field">
            <label>{t("settings.apiKey")}</label>
            <input
              type="password"
              value={s.llm_api_key}
              onChange={(e) => set("llm_api_key", e.target.value)}
              placeholder="sk-..."
            />
            {keyMissing && <p className="hint hint--warn">{t("settings.keyMissing")}</p>}
          </div>
          <div className="field">
            <label>{t("settings.model")}</label>
            <input
              type="text"
              value={s.llm_model}
              onChange={(e) => set("llm_model", e.target.value)}
              placeholder="gpt-4o-mini"
            />
          </div>
          <p className="hint hint--warn">{t("settings.aiVisionHint")}</p>
        </div>

        {/* ---------------------------------------------------- permission */}
        <div className="card">
          <h4>{t("settings.permTitle")}</h4>
          <p className="hint">{t("settings.permHint")}</p>
          <div className="field">
            <label>{t("settings.permTitle")}</label>
            <div className="field-control field-control--wrap">
              <button
                className="btn-ghost"
                onClick={async () => {
                  const ok = await checkPermissions();
                  setPerm(ok.screen);
                  if (!ok.screen) await requestPermission();
                  else onToast(t("settings.permReady"), "ok");
                }}
              >
                {perm === null
                  ? t("settings.permCheck")
                  : perm
                    ? `${t("settings.permOk")} ✓`
                    : t("settings.permRequest")}
              </button>
              <button
                className="btn-ghost"
                onClick={() => {
                  openScreenSettings().catch(() => {});
                  onToast(t("settings.permOpened"), "info");
                }}
              >
                {t("settings.permOpen")}
              </button>
              {info && (
                <span className="app-version">
                  v{info.version} · {info.platform}/{info.arch}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
