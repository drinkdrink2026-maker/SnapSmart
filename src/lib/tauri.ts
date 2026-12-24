import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { demoShot, demoTextShot } from "./demo";

export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in (window as any);

export interface CapturePayload {
  data_url: string;
  width: number;
  height: number;
  scale: number;
  mode: string;
  monitor: { x: number; y: number; w: number; h: number };
  blank: boolean;
}

export interface CaptureMeta {
  id: number;
  width: number;
  height: number;
  scale: number;
  mode: string;
  monitor: { x: number; y: number; w: number; h: number };
  blank: boolean;
  mime: string;
}

export interface CaptureReadyMeta {
  width: number;
  height: number;
  mode: string;
  binary?: boolean;
  auto_copied?: boolean;
  history_handled?: boolean;
}

export interface ShotResult {
  data_url: string;
  width: number;
  height: number;
  blank: boolean;
}

export interface HistoryItem {
  id: string;
  created_at: string;
  width: number;
  height: number;
  mode: string;
  thumb: string;
  bytes: number;
  source: string;
}

export interface WinInfo {
  index: number;
  title: string;
  width: number;
  height: number;
}

export interface Settings {
  llm_base_url: string;
  llm_api_key: string;
  llm_model: string;
  ocr_lang: string;
  auto_copy: boolean;
  shortcut: string;
  /** "auto" falls back to the next free combo, "strict" only uses `shortcut` */
  shortcut_mode: string;
  save_dir: string;
  smart_tolerance: number;
  /** 1..100 — how eagerly gradients count as selection edges */
  smart_edge: number;
  /** extra edge softening in pixels */
  smart_feather: number;
  /** "zh" | "en" */
  lang: string;
}

export interface ShortcutStatus {
  requested: string;
  active: string;
  ok: boolean;
  mode: string;
  tried: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  llm_base_url: "https://api.openai.com/v1",
  llm_api_key: "",
  llm_model: "gpt-4o-mini",
  ocr_lang: "chi_sim+eng",
  auto_copy: true,
  shortcut: "CommandOrControl+Shift+A",
  shortcut_mode: "auto",
  save_dir: "",
  smart_tolerance: 34,
  smart_edge: 55,
  smart_feather: 1,
  lang: "zh",
};

/* ------------------------------------------------------------------ mock layer */

/** Browser-preview affordance: ?lang=en starts the mock in English. */
function previewLang(): "zh" | "en" | null {
  try {
    const v = new URLSearchParams(location.search).get("lang");
    return v === "en" || v === "zh" ? v : null;
  } catch {
    return null;
  }
}

const mock = {
  settings: { ...DEFAULT_SETTINGS, lang: previewLang() ?? DEFAULT_SETTINGS.lang } as Settings,
  history: [] as HistoryItem[],
  pending: null as string | null,
  capture: null as CapturePayload | null,
  windowIndex: 0,
};

function mockCapture(): CapturePayload {
  const w = 1440;
  const h = 900;
  return {
    data_url: demoShot(w, h),
    width: w,
    height: h,
    scale: window.devicePixelRatio || 1,
    mode: "region",
    monitor: { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight },
    blank: false,
  };
}

async function mockCall<T>(cmd: string, args: any): Promise<T> {
  await new Promise((r) => setTimeout(r, 40));
  switch (cmd) {
    case "get_capture":
      mock.capture = mock.capture || mockCapture();
      return mock.capture as unknown as T;
    case "start_capture":
      mock.capture = mockCapture();
      return undefined as unknown as T;
    case "capture_direct":
      return {
        data_url: demoShot(1280, 760),
        width: 1280,
        height: 760,
        blank: false,
      } as unknown as T;
    case "list_windows":
      return [
        { index: 0, title: "SnapSmart 设计稿.sketch", width: 1440, height: 900 },
        { index: 1, title: "Visual Studio Code — snapsmart", width: 1600, height: 1000 },
        { index: 2, title: "Figma — SnapSmart MVP", width: 1440, height: 900 },
      ] as unknown as T;
    case "get_settings":
      return mock.settings as unknown as T;
    case "set_settings":
      mock.settings = args.value;
      return undefined as unknown as T;
    case "list_history":
      return mock.history as unknown as T;
    case "save_history": {
      // the command args are camelCase; `data_url` here is a historical typo
      const url = (args.dataUrl ?? args.data_url ?? "") as string;
      const item: HistoryItem = {
        id: String(Date.now()),
        created_at: new Date().toISOString(),
        width: args.width,
        height: args.height,
        mode: args.mode,
        thumb: args.thumb,
        bytes: Math.round(url.length * 0.75),
        source: args.source,
      };
      mock.history = [item, ...mock.history].slice(0, 60);
      return item as unknown as T;
    }
    case "read_history": {
      const found = mock.history.find((h) => h.id === args.id);
      return (found?.thumb || demoShot(800, 500)) as unknown as T;
    }
    case "delete_history":
      mock.history = mock.history.filter((h) => h.id !== args.id);
      return undefined as unknown as T;
    case "clear_history":
      mock.history = [];
      return undefined as unknown as T;
    case "copy_image":
    case "save_png_file":
    case "cancel_capture":
    case "complete_capture":
    case "take_pending_capture":
      return undefined as unknown as T;
    case "check_permissions":
      return { screen: true, platform: "browser" } as unknown as T;
    case "request_permission":
      return true as unknown as T;
    case "shortcut_status":
    case "reapply_shortcut":
      return {
        requested: mock.settings.shortcut,
        active: mock.settings.shortcut,
        ok: true,
        mode: mock.settings.shortcut_mode,
        tried: [mock.settings.shortcut],
      } as unknown as T;
    case "app_info":
      return { version: "0.1.0", platform: "browser", arch: "wasm" } as unknown as T;
    case "llm_chat":
      return "（浏览器预览模式）已收到请求，桌面版会调用你在设置中配置的 AI 服务。" as unknown as T;
    default:
      return undefined as unknown as T;
  }
}

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri) return mockCall<T>(cmd, args || {});
  return invoke<T>(cmd, args);
}

/* ------------------------------------------------------------------ public API */

export const startCapture = (mode: string, delayMs = 0) =>
  call<void>("start_capture", { mode, delayMs });

export const captureDirect = (mode: string, delayMs = 0, windowIndex?: number) =>
  call<ShotResult>("capture_direct", { mode, delayMs, windowIndex });

export const getCapture = () => call<CapturePayload | null>("get_capture");

export const getCaptureMeta = () => call<CaptureMeta | null>("get_capture_meta");

export const getCaptureImage = (): Promise<ArrayBuffer> => {
  if (!isTauri) return Promise.resolve(new ArrayBuffer(0));
  return invoke<ArrayBuffer>("get_capture_image");
};

export const showOverlay = (id: number) => call<void>("show_overlay", { id }).catch(() => {});

export const completeRectCapture = (
  x: number,
  y: number,
  w: number,
  h: number,
  mode: string
) => call<void>("complete_rect_capture", { x, y, w, h, mode });

export const completeCapture = (dataUrl: string, width: number, height: number, mode: string) =>
  call<void>("complete_capture", { dataUrl, width, height, mode });

export const takePendingCapture = () => call<string | null>("take_pending_capture");

export const takePendingCaptureBytes = (): Promise<ArrayBuffer> => {
  if (!isTauri) return Promise.resolve(new ArrayBuffer(0));
  return invoke<ArrayBuffer>("take_pending_capture_bytes");
};

export const cancelCapture = () => call<void>("cancel_capture");

export const copyImage = (dataUrl: string) => call<void>("copy_image", { dataUrl });

export const savePngFile = (path: string, dataUrl: string) =>
  call<void>("save_png_file", { path, dataUrl });

export const checkPermissions = () =>
  call<{ screen: boolean; platform: string }>("check_permissions");

export const requestPermission = () => call<boolean>("request_permission");

/** Opens the macOS "Screen Recording" privacy pane. */
export const openScreenSettings = () => call<void>("open_screen_settings");

/** Which capture shortcut the OS actually accepted. */
export const shortcutStatus = () => call<ShortcutStatus>("shortcut_status");

/** Re-bind the global shortcut after the user edits it. */
export const reapplyShortcut = () => call<ShortcutStatus>("reapply_shortcut");

export const listWindows = () => call<WinInfo[]>("list_windows");

export const saveHistory = (args: {
  dataUrl: string;
  thumb: string;
  width: number;
  height: number;
  mode: string;
  source: string;
}) => call<HistoryItem>("save_history", args);

export const listHistory = () => call<HistoryItem[]>("list_history");

export const readHistory = (id: string) => call<string>("read_history", { id });

export const deleteHistory = (id: string) => call<void>("delete_history", { id });

export const clearHistory = () => call<void>("clear_history");

/** Merge into DEFAULT_SETTINGS so a settings.json written by an older build
 *  (before `lang` / `shortcut_mode` / `smart_edge` existed) can never hand the
 *  UI an `undefined` field. */
const normalizeSettings = (raw: Partial<Settings> | null | undefined): Settings => {
  const merged: Settings = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  // A shortcut recorded from a bare keypress can come back as a single
  // character ("A"), which then registers as Cmd+A and hijacks select-all in
  // every app. Such a value can only be damage — fall back to the default.
  if (!merged.shortcut || !/[+]/.test(merged.shortcut)) {
    merged.shortcut = DEFAULT_SETTINGS.shortcut;
  }
  return merged;
};

export const getSettings = async () =>
  normalizeSettings(await call<Partial<Settings>>("get_settings"));

export const setSettings = (value: Settings) => call<void>("set_settings", { value });

export const appInfo = () =>
  call<{ version: string; platform: string; arch: string }>("app_info");

/** A single content part inside a multimodal chat message. */
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: string;
  /** Plain text, or content parts for vision models. */
  content: string | ContentPart[];
}

export const llmChat = (messages: ChatMessage[]) => call<string>("llm_chat", { messages });

/** Convenience: one user turn that carries a screenshot plus an instruction. */
export const visionMessage = (instruction: string, dataUrl: string): ChatMessage => ({
  role: "user",
  content: [
    { type: "text", text: instruction },
    { type: "image_url", image_url: { url: dataUrl } },
  ],
});

/** Diagnostics: append a line to the native app.log. */
export const logMsg = (msg: string) => call<void>("log_msg", { msg }).catch(() => {});

export const overlayReady = () => call<void>("overlay_ready").catch(() => {});

export const screenPermission = () => call<boolean>("screen_permission").catch(() => false);

export function onCaptureFailed(cb: (reason: string) => void): Promise<UnlistenFn> {
  if (!isTauri) return Promise.resolve(() => {});
  return listen("capture://failed", (e) => cb(String(e.payload)));
}

/** Fired when macOS is about to show its screen-recording consent dialog. */
export function onPermissionNeeded(cb: () => void): Promise<UnlistenFn> {
  if (!isTauri) return Promise.resolve(() => {});
  return listen("capture://permission-needed", () => cb());
}

/** Fired once the user has granted screen recording; the capture then resumes. */
export function onPermissionGranted(cb: () => void): Promise<UnlistenFn> {
  if (!isTauri) return Promise.resolve(() => {});
  return listen("capture://permission-granted", () => cb());
}

/** Fired when the grant never arrived and the Settings pane was opened instead. */
export function onPermissionDenied(cb: () => void): Promise<UnlistenFn> {
  if (!isTauri) return Promise.resolve(() => {});
  return listen("capture://permission-denied", () => cb());
}

export function onCaptureReady(cb: (meta: CaptureReadyMeta) => void): Promise<UnlistenFn> {
  if (!isTauri) return Promise.resolve(() => {});
  return listen<CaptureReadyMeta>("capture://ready", (e) => cb(e.payload));
}

export function onOverlayUpdate(cb: (meta: CaptureMeta) => void): Promise<UnlistenFn> {
  if (!isTauri) return Promise.resolve(() => {});
  return listen<CaptureMeta>("overlay://update", (e) => cb(e.payload));
}

export function onOverlayClear(cb: () => void): Promise<UnlistenFn> {
  if (!isTauri) return Promise.resolve(() => {});
  return listen("overlay://clear", () => cb());
}

export function onHistoryAdded(cb: (item: HistoryItem) => void): Promise<UnlistenFn> {
  if (!isTauri) return Promise.resolve(() => {});
  return listen<HistoryItem>("history://added", (e) => cb(e.payload));
}

/** Fallback text OCR demo image for browser mode. */
export const demoText = demoTextShot;
