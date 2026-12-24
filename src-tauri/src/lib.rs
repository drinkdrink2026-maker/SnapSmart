mod ai;
mod capture;
mod clipboard;
mod history;
mod settings;

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, State, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

#[derive(Serialize, Clone, Debug)]
pub struct CapturePayload {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
    pub mode: String,
    pub monitor: Rect,
    pub blank: bool,
}

/// Lightweight metadata for the capture overlay — image pixels are transferred
/// separately as raw binary bytes via `get_capture_image` (no base64 / JSON).
#[derive(Serialize, Clone, Debug)]
pub struct CaptureMeta {
    pub id: u64,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
    pub mode: String,
    pub monitor: Rect,
    pub blank: bool,
    pub mime: String,
}

/// In-memory lossless capture kept only while the overlay is active.
pub struct RawFrame {
    pub meta: CaptureMeta,
    pub rgba: Vec<u8>,
    pub preview: Vec<u8>,
}

#[derive(Serialize, Clone, Debug)]
pub struct ShotResult {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub blank: bool,
}

pub struct AppState {
    capture: Mutex<Option<CapturePayload>>,
    raw_frame: Mutex<Option<Arc<RawFrame>>>,
    pending: Mutex<Option<String>>,
    pending_png: Mutex<Option<Vec<u8>>>,
    settings: Mutex<settings::Settings>,
    overlay_ready: AtomicBool,
    capture_seq: AtomicU64,
    /// Non-zero while waiting for the overlay to paint & show for this capture id.
    awaiting_show_id: AtomicU64,
    /// the combo that actually got registered, empty when none worked
    shortcut_active: Mutex<String>,
}

impl AppState {
    fn new(s: settings::Settings) -> Self {
        Self {
            capture: Mutex::new(None),
            raw_frame: Mutex::new(None),
            pending: Mutex::new(None),
            pending_png: Mutex::new(None),
            settings: Mutex::new(s),
            overlay_ready: AtomicBool::new(false),
            capture_seq: AtomicU64::new(0),
            awaiting_show_id: AtomicU64::new(0),
            shortcut_active: Mutex::new(String::new()),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct ShortcutStatus {
    /// what the user asked for
    pub requested: String,
    /// what the OS actually accepted (empty when every candidate was taken)
    pub active: String,
    pub ok: bool,
    /// "auto" | "strict"
    pub mode: String,
    /// every combo we tried, in priority order
    pub tried: Vec<String>,
}

/// Ordered candidate list. The user's own choice always comes first; the rest is
/// a spread of combos that popular screenshot tools (WeChat / QQ / DingTalk /
/// Snipaste) are unlikely to hold, so "auto" mode has somewhere to fall back to.
pub fn shortcut_candidates(primary: &str, mode: &str) -> Vec<String> {
    let mut out = vec![primary.to_string()];
    if mode == "strict" {
        return out;
    }
    for c in [
        "CommandOrControl+Alt+A",
        "CommandOrControl+Shift+X",
        "CommandOrControl+Alt+S",
        "Alt+Shift+A",
        "CommandOrControl+Shift+J",
        "F8",
    ] {
        if !out.iter().any(|x| x == c) {
            out.push(c.to_string());
        }
    }
    out
}

/// Append a diagnostic line to `<app_data>/app.log`.
pub fn logf(app: &AppHandle, msg: &str) {
    use std::io::Write;
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("app.log"))
    {
        let _ = writeln!(
            f,
            "[{}] {}",
            chrono::Local::now().format("%m-%d %H:%M:%S%.3f"),
            msg
        );
    }
}

// ---------------------------------------------------------------- capture flow

/// Open the exact System Settings pane where screen recording is toggled.
fn open_screen_recording_settings() {
    let _ = std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        .spawn();
}

/// Guarantee that screen recording is allowed before touching the framebuffer.
///
/// A missing permission used to fail instantly with `NEED_PERMISSION`, which
/// looked like "the app does nothing". Now we ask the OS to raise its dialog and
/// keep polling for a while, so the pending capture resumes by itself the moment
/// the user clicks *Allow* — no second button press required.
fn ensure_screen_permission(app: &AppHandle) -> Result<(), String> {
    if capture::has_screen_permission() {
        return Ok(());
    }

    logf(app, "perm: not granted -> raising the macOS dialog");
    let _ = app.emit("capture://permission-needed", ());

    // Returns true only when the grant already existed; the first call is what
    // makes macOS register this app in the TCC database at all.
    let already = capture::request_screen_permission();
    logf(app, &format!("perm: request returned {already}"));

    if capture::has_screen_permission() {
        logf(app, "perm: granted on request");
        let _ = app.emit("capture://permission-granted", ());
        return Ok(());
    }

    for i in 0..40u32 {
        std::thread::sleep(Duration::from_millis(500));
        if capture::has_screen_permission() {
            logf(app, &format!("perm: granted after {}ms", (i + 1) * 500));
            let _ = app.emit("capture://permission-granted", ());
            return Ok(());
        }
    }

    logf(app, "perm: still denied after 20s -> opening Settings pane");
    open_screen_recording_settings();
    let _ = app.emit("capture://permission-denied", ());
    Err("NEED_PERMISSION".into())
}

/// Create the hidden overlay webview window (used both for startup pre-warming
/// and lazy creation if the window was closed).
fn build_overlay_window(
    app: &AppHandle,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    scale: f64,
) -> Result<tauri::WebviewWindow, String> {
    let scale = if scale > 0.0 { scale } else { 1.0 };
    WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("overlay.html".into()))
        .title("SnapSmart Capture")
        .decorations(false)
        // Windows 的透明窗口(WS_EX_LAYERED)与 WebView2 组合不稳；
        // 而浮层本身已经把截图整张画在画布上，不需要窗口透明。
        .transparent(!cfg!(target_os = "windows"))
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .position(x as f64 / scale, y as f64 / scale)
        .inner_size(w as f64 / scale, h as f64 / scale)
        .build()
        .map_err(|e| format!("打开选区窗口失败: {e}"))
}

fn do_region_capture(app: &AppHandle, mode: &str, delay_ms: u64) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("主窗口未就绪")?;
    let t_start = std::time::Instant::now();
    logf(app, &format!("region: start mode={mode} delay={delay_ms}ms"));

    if let Err(e) = ensure_screen_permission(app) {
        let _ = main.show();
        let _ = main.set_focus();
        return Err(e);
    }

    let monitor = main
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("未检测到显示器")?;
    let pos = monitor.position();
    let size = monitor.size();
    let scale = monitor.scale_factor();

    let state = app.state::<AppState>();
    let cap_id = state.capture_seq.fetch_add(1, Ordering::SeqCst) + 1;

    // Make sure neither main nor a previously visible overlay leaks into the frame.
    let mut need_hide_wait = false;
    if let Some(ov) = app.get_webview_window("overlay") {
        if ov.is_visible().unwrap_or(false) {
            let _ = ov.hide();
            need_hide_wait = true;
        }
    }
    if main.is_visible().unwrap_or(true) {
        let _ = main.hide();
        need_hide_wait = true;
    }

    if delay_ms > 0 {
        std::thread::sleep(Duration::from_millis(delay_ms));
    } else if need_hide_wait {
        // Give the compositor just enough time (~75ms) to pull our window off screen.
        std::thread::sleep(Duration::from_millis(75));
    }

    let t_cap = std::time::Instant::now();
    let raw = match capture_on_worker_raw(size.width, size.height, scale) {
        Ok(s) => s,
        Err(e) => {
            logf(app, &format!("region: capture FAILED: {e}"));
            let _ = main.show();
            let _ = main.set_focus();
            return Err(e);
        }
    };
    let cap_ms = t_cap.elapsed().as_millis();

    let t_enc = std::time::Instant::now();
    let (preview, mime) = match capture::encode_overlay_preview(&raw.rgba, raw.width, raw.height) {
        Ok(v) => v,
        Err(e) => {
            logf(app, &format!("region: preview encode FAILED: {e}"));
            let _ = main.show();
            let _ = main.set_focus();
            return Err(e);
        }
    };
    let enc_ms = t_enc.elapsed().as_millis();

    logf(
        app,
        &format!(
            "region: captured {}x{} cap={}ms preview({})={}ms blank={}",
            raw.width, raw.height, cap_ms, mime, enc_ms, raw.blank
        ),
    );

    let meta = CaptureMeta {
        id: cap_id,
        width: raw.width,
        height: raw.height,
        scale,
        mode: mode.to_string(),
        monitor: Rect {
            x: pos.x,
            y: pos.y,
            w: size.width,
            h: size.height,
        },
        blank: raw.blank,
        mime: mime.to_string(),
    };

    let frame = Arc::new(RawFrame {
        meta: meta.clone(),
        rgba: raw.rgba,
        preview,
    });
    *state.raw_frame.lock().unwrap() = Some(frame);
    state.awaiting_show_id.store(cap_id, Ordering::SeqCst);

    // Reuse the pre-warmed overlay window when available; build lazily otherwise.
    let (overlay, was_warm) = match app.get_webview_window("overlay") {
        Some(w) => (w, state.overlay_ready.load(Ordering::SeqCst)),
        None => {
            state.overlay_ready.store(false, Ordering::SeqCst);
            match build_overlay_window(app, pos.x, pos.y, size.width, size.height, scale) {
                Ok(w) => (w, false),
                Err(e) => {
                    logf(app, &format!("region: overlay build FAILED: {e}"));
                    state.awaiting_show_id.store(0, Ordering::SeqCst);
                    let _ = main.show();
                    return Err(e);
                }
            }
        }
    };

    // Explicit physical geometry (unambiguous across DPI scaling).
    let _ = overlay.set_position(Position::Physical(PhysicalPosition::new(pos.x, pos.y)));
    let _ = overlay.set_size(Size::Physical(PhysicalSize::new(size.width, size.height)));

    // Push the tiny metadata event to the overlay; once it decodes the binary
    // frame and paints a frame, it calls `show_overlay(cap_id)` so there is no
    // black-screen flash.
    let _ = overlay.emit("overlay://update", &meta);

    logf(
        app,
        &format!(
            "region: dispatched id={} warm={} total={}ms",
            cap_id,
            was_warm,
            t_start.elapsed().as_millis()
        ),
    );

    // Watchdog: if the overlay never paints & shows for this capture id within
    // 3s, abort and restore the main window instead of leaving the user stuck.
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(3000));
        let st = handle.state::<AppState>();
        if st.awaiting_show_id.load(Ordering::SeqCst) != cap_id {
            return;
        }
        st.awaiting_show_id.store(0, Ordering::SeqCst);
        *st.raw_frame.lock().unwrap() = None;
        logf(
            &handle,
            &format!("region: OVERLAY NEVER SHOWN id={cap_id} -> aborting, restoring main window"),
        );
        if let Some(w) = handle.get_webview_window("overlay") {
            let _ = w.close();
        }
        st.overlay_ready.store(false, Ordering::SeqCst);
        if let Some(m) = handle.get_webview_window("main") {
            let _ = m.show();
            let _ = m.set_focus();
        }
        let _ = handle.emit("capture://failed", "overlay-not-ready");
    });
    Ok(())
}

/// 把一次原始 RGBA 截图放到独立工作线程里执行（兼容 Windows COM 初始化及 panic 隔离）。
fn capture_on_worker_raw(
    width: u32,
    height: u32,
    scale: f64,
) -> Result<capture::RawCapture, String> {
    let handle = std::thread::Builder::new()
        .name("snap-capture".into())
        .spawn(move || {
            capture::init_capture_thread();
            let r = capture::capture_monitor_raw(width, height, scale);
            capture::shutdown_capture_thread();
            r
        })
        .map_err(|e| format!("无法启动截图线程: {e}"))?;

    match handle.join() {
        Ok(r) => r,
        Err(_) => Err("截图模块异常退出（已拦截，应用未受影响）".into()),
    }
}

/// 把一次截图放到独立工作线程里执行。
///
/// 两个原因：
/// 1. Windows 上 xcap 需要在已初始化 COM 的线程里调用 DXGI/WGC；
/// 2. xcap 内部有 `unwrap()`，某些显卡/多屏/高 DPI 组合下会 panic。
///    独立线程 + `join()` 能把 panic 变成一条可上报的错误，
///    而不是把整个进程带走（这正是「点区域截图就闪退」的根因）。
fn capture_on_worker(
    width: u32,
    height: u32,
    scale: f64,
    window_index: Option<usize>,
) -> Result<capture::Shot, String> {
    let handle = std::thread::Builder::new()
        .name("snap-capture".into())
        .spawn(move || {
            capture::init_capture_thread();
            let r = match window_index {
                Some(idx) => capture::capture_window(idx),
                None => capture::capture_monitor(width, height, scale),
            };
            capture::shutdown_capture_thread();
            r
        })
        .map_err(|e| format!("无法启动截图线程: {e}"))?;

    match handle.join() {
        Ok(r) => r,
        Err(_) => Err("截图模块异常退出（已拦截，应用未受影响）".into()),
    }
}

fn do_direct_capture(
    app: &AppHandle,
    mode: &str,
    delay_ms: u64,
    window_index: Option<usize>,
) -> Result<ShotResult, String> {
    let main = app.get_webview_window("main").ok_or("主窗口未就绪")?;

    ensure_screen_permission(app)?;

    let monitor = main.current_monitor().map_err(|e| e.to_string())?;
    let was_visible = main.is_visible().unwrap_or(true);
    if was_visible {
        let _ = main.hide();
    }
    if delay_ms > 0 {
        std::thread::sleep(Duration::from_millis(delay_ms));
    } else if was_visible {
        std::thread::sleep(Duration::from_millis(75));
    }

    let (w, h, s) = monitor
        .map(|m| (m.size().width, m.size().height, m.scale_factor()))
        .unwrap_or((1920, 1080, 1.0));
    let result = capture_on_worker(w, h, s, window_index);

    let _ = main.show();
    let _ = main.set_focus();

    let shot = result?;
    let _ = mode;
    Ok(ShotResult {
        data_url: history::encode_data_url(&shot.png, "image/png"),
        width: shot.width,
        height: shot.height,
        blank: shot.blank,
    })
}

fn hide_overlay_for_reuse(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.hide();
        let _ = w.emit("overlay://clear", ());
    }
}

#[tauri::command]
async fn start_capture(app: AppHandle, mode: String, delay_ms: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || do_region_capture(&app, &mode, delay_ms))
        .await
        .map_err(|e| format!("截图任务异常: {e}"))?
}

#[tauri::command]
async fn capture_direct(
    app: AppHandle,
    mode: String,
    delay_ms: u64,
    window_index: Option<usize>,
) -> Result<ShotResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        do_direct_capture(&app, &mode, delay_ms, window_index)
    })
    .await
    .map_err(|e| format!("截图任务异常: {e}"))?
}

#[tauri::command]
fn get_capture(state: State<AppState>) -> Option<CapturePayload> {
    if let Some(p) = state.capture.lock().unwrap().clone() {
        return Some(p);
    }
    // Compatibility fallback if anything still asks for a data_url payload.
    let frame = state.raw_frame.lock().unwrap().clone()?;
    Some(CapturePayload {
        data_url: history::encode_data_url(&frame.preview, &frame.meta.mime),
        width: frame.meta.width,
        height: frame.meta.height,
        scale: frame.meta.scale,
        mode: frame.meta.mode.clone(),
        monitor: frame.meta.monitor.clone(),
        blank: frame.meta.blank,
    })
}

#[tauri::command]
fn get_capture_meta(state: State<AppState>) -> Option<CaptureMeta> {
    state
        .raw_frame
        .lock()
        .unwrap()
        .as_ref()
        .map(|f| f.meta.clone())
}

#[tauri::command]
fn get_capture_image(state: State<AppState>) -> Result<tauri::ipc::Response, String> {
    let frame = state
        .raw_frame
        .lock()
        .unwrap()
        .clone()
        .ok_or("当前没有待显示的截图")?;
    Ok(tauri::ipc::Response::new(frame.preview.clone()))
}

#[tauri::command]
fn show_overlay(app: AppHandle, state: State<AppState>, id: u64) {
    let awaiting = state.awaiting_show_id.load(Ordering::SeqCst);
    if awaiting != id && awaiting != 0 {
        return;
    }
    state.awaiting_show_id.store(0, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.show();
        let _ = w.set_focus();
        logf(&app, &format!("region: overlay shown (painted) id={id}"));
    }
}

/// Fast path for rectangular selections: crop directly from the lossless
/// in-memory RGBA buffer in Rust, skipping JS canvas PNG encoding & base64.
#[tauri::command]
async fn complete_rect_capture(
    app: AppHandle,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    mode: String,
) -> Result<(), String> {
    let t0 = std::time::Instant::now();
    {
        let st = app.state::<AppState>();
        st.awaiting_show_id.store(0, Ordering::SeqCst);
    }
    // Hide overlay and surface editor immediately for instant perceived response.
    hide_overlay_for_reuse(&app);
    if let Some(m) = app.get_webview_window("main") {
        let _ = m.show();
        let _ = m.set_focus();
    }

    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let st = app_for_task.state::<AppState>();
        let frame = st
            .raw_frame
            .lock()
            .unwrap()
            .take()
            .ok_or("截图缓冲已失效")?;
        let auto_copy = st.settings.lock().unwrap().auto_copy;

        let (cropped_rgba, cw, ch) =
            capture::crop_rgba(&frame.rgba, frame.meta.width, frame.meta.height, x, y, w, h)?;

        if auto_copy {
            let rgba_for_cb = cropped_rgba.clone();
            std::thread::spawn(move || {
                let _ = clipboard::copy_rgba(cw as usize, ch as usize, rgba_for_cb);
            });
        }

        let png = capture::encode_png_fast(&cropped_rgba, cw, ch)?;
        *st.pending_png.lock().unwrap() = Some(png.clone());

        logf(
            &app_for_task,
            &format!(
                "complete_rect_capture {}x{} mode={} in {}ms png={}B",
                cw,
                ch,
                mode,
                t0.elapsed().as_millis(),
                png.len()
            ),
        );

        let meta = serde_json::json!({
            "width": cw,
            "height": ch,
            "mode": mode,
            "binary": true,
            "auto_copied": auto_copy,
            "history_handled": true,
        });
        let _ = app_for_task.emit("capture://ready", meta);

        // Save history & thumbnail on a detached background thread so the editor
        // never waits for disk I/O.
        let app_hist = app_for_task.clone();
        let mode_hist = mode.clone();
        std::thread::spawn(move || {
            let thumb_url = capture::make_thumb_png(&cropped_rgba, cw, ch, 280)
                .map(|b| history::encode_data_url(&b, "image/png"))
                .unwrap_or_default();
            if let Ok(item) =
                history::add(&app_hist, &png, &thumb_url, cw, ch, &mode_hist, "capture")
            {
                let _ = app_hist.emit("history://added", &item);
            }
        });
        Ok(())
    })
    .await
    .map_err(|e| format!("裁剪任务异常: {e}"))?
}

#[tauri::command]
async fn complete_capture(
    app: AppHandle,
    data_url: String,
    width: u32,
    height: u32,
    mode: String,
) -> Result<(), String> {
    {
        let st = app.state::<AppState>();
        st.awaiting_show_id.store(0, Ordering::SeqCst);
        *st.raw_frame.lock().unwrap() = None;
        *st.pending.lock().unwrap() = Some(data_url);
    }
    logf(&app, &format!("complete_capture {}x{} mode={mode}", width, height));
    let meta = serde_json::json!({ "width": width, "height": height, "mode": mode });
    let _ = app.emit("capture://ready", meta);
    hide_overlay_for_reuse(&app);
    if let Some(m) = app.get_webview_window("main") {
        let _ = m.show();
        let _ = m.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn take_pending_capture(state: State<AppState>) -> Option<String> {
    state.pending.lock().unwrap().take()
}

#[tauri::command]
fn take_pending_capture_bytes(state: State<AppState>) -> Result<tauri::ipc::Response, String> {
    let bytes = state
        .pending_png
        .lock()
        .unwrap()
        .take()
        .ok_or("没有待读取的截图数据")?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn cancel_capture(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    logf(&app, "cancel_capture");
    state.awaiting_show_id.store(0, Ordering::SeqCst);
    *state.raw_frame.lock().unwrap() = None;
    hide_overlay_for_reuse(&app);
    if let Some(m) = app.get_webview_window("main") {
        let _ = m.show();
        let _ = m.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn log_msg(app: AppHandle, msg: String) {
    logf(&app, &format!("[ui] {msg}"));
}

#[tauri::command]
fn overlay_ready(state: State<AppState>) {
    state.overlay_ready.store(true, Ordering::SeqCst);
}

#[tauri::command]
fn screen_permission() -> bool {
    capture::has_screen_permission()
}

// ---------------------------------------------------------------- misc actions

#[tauri::command]
async fn copy_image(data_url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = history::decode_data_url(&data_url)?;
        clipboard::copy_png(&bytes)
    })
    .await
    .map_err(|e| format!("复制任务异常: {e}"))?
}

#[tauri::command]
async fn save_png_file(path: String, data_url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = history::decode_data_url(&data_url)?;
        if let Some(parent) = std::path::Path::new(&path).parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        std::fs::write(&path, bytes).map_err(|e| format!("写入文件失败: {e}"))
    })
    .await
    .map_err(|e| format!("保存任务异常: {e}"))?
}

#[tauri::command]
fn check_permissions() -> serde_json::Value {
    serde_json::json!({
        "screen": capture::has_screen_permission(),
        "platform": std::env::consts::OS,
    })
}

#[tauri::command]
fn request_permission() -> bool {
    capture::request_screen_permission()
}

/// Jump straight to the Screen Recording pane so the user can flip the switch.
#[tauri::command]
fn open_screen_settings() {
    open_screen_recording_settings();
}

#[tauri::command]
async fn list_windows() -> Vec<capture::WinInfo> {
    tauri::async_runtime::spawn_blocking(capture::list_windows)
        .await
        .unwrap_or_default()
}

// ------------------------------------------------------------------- history

#[tauri::command]
async fn save_history(
    app: AppHandle,
    data_url: String,
    thumb: String,
    width: u32,
    height: u32,
    mode: String,
    source: String,
) -> Result<history::HistoryItem, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = history::decode_data_url(&data_url)?;
        history::add(&app, &bytes, &thumb, width, height, &mode, &source)
    })
    .await
    .map_err(|e| format!("历史保存异常: {e}"))?
}

#[tauri::command]
fn list_history(app: AppHandle) -> Vec<history::HistoryItem> {
    history::list(&app)
}

#[tauri::command]
async fn read_history(app: AppHandle, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || history::read(&app, &id))
        .await
        .map_err(|e| format!("历史读取异常: {e}"))?
}

#[tauri::command]
fn delete_history(app: AppHandle, id: String) -> Result<(), String> {
    history::remove(&app, &id)
}

#[tauri::command]
fn clear_history(app: AppHandle) -> Result<(), String> {
    history::clear(&app)
}

// ------------------------------------------------------------------ settings

#[tauri::command]
fn get_settings(state: State<AppState>) -> settings::Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn set_settings(app: AppHandle, state: State<AppState>, value: settings::Settings) -> Result<(), String> {
    // Only touch the global shortcut when it actually changed. Switching the
    // interface language saves settings too, and unregister/re-register churn
    // on every language flip would be pointless (and briefly leaves the app
    // without a hotkey).
    let rebind = {
        let cur = state.settings.lock().unwrap();
        cur.shortcut != value.shortcut || cur.shortcut_mode != value.shortcut_mode
    };

    settings::save(&app, &value)?;
    *state.settings.lock().unwrap() = value;

    if rebind {
        let _ = apply_shortcut(&app);
    }
    Ok(())
}

#[tauri::command]
async fn llm_chat(
    state: State<'_, AppState>,
    messages: Vec<ai::ChatMessage>,
) -> Result<String, String> {
    let s = state.settings.lock().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || {
        ai::chat(&s.llm_base_url, &s.llm_api_key, &s.llm_model, messages)
    })
    .await
    .map_err(|e| format!("AI 请求异常: {e}"))?
}

#[tauri::command]
fn app_info() -> serde_json::Value {
    serde_json::json!({
        "version": env!("CARGO_PKG_VERSION"),
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
    })
}

// --------------------------------------------------------------- shortcuts

/// Try the candidate combos in priority order and keep the first one the OS
/// accepts. Returns the status so the UI can tell the user which combo is live
/// instead of leaving them guessing why the hotkey "does nothing".
pub fn apply_shortcut(app: &AppHandle) -> ShortcutStatus {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

    let s = app.state::<AppState>().settings.lock().unwrap().clone();
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let candidates = shortcut_candidates(&s.shortcut, &s.shortcut_mode);
    let mut tried: Vec<String> = Vec::new();

    for combo in &candidates {
        tried.push(combo.clone());
        let h = app.clone();
        let label = combo.clone();
        let result = gs.on_shortcut(combo.as_str(), move |_app, _sc, event| {
            if event.state() == ShortcutState::Pressed {
                logf(&h, &format!("hotkey {label} pressed"));
                let hh = h.clone();
                std::thread::spawn(move || {
                    let _ = do_region_capture(&hh, "region", 0);
                });
            }
        });

        match result {
            Ok(_) => {
                logf(app, &format!("shortcut: registered {combo}"));
                *app.state::<AppState>().shortcut_active.lock().unwrap() = combo.clone();
                return ShortcutStatus {
                    requested: s.shortcut.clone(),
                    active: combo.clone(),
                    ok: true,
                    mode: s.shortcut_mode.clone(),
                    tried,
                };
            }
            Err(e) => {
                logf(app, &format!("shortcut: {combo} unavailable: {e}"));
            }
        }
    }

    logf(app, "shortcut: every candidate was rejected by the system");
    *app.state::<AppState>().shortcut_active.lock().unwrap() = String::new();
    ShortcutStatus {
        requested: s.shortcut.clone(),
        active: String::new(),
        ok: false,
        mode: s.shortcut_mode.clone(),
        tried,
    }
}

#[tauri::command]
fn shortcut_status(app: AppHandle) -> ShortcutStatus {
    let s = app.state::<AppState>().settings.lock().unwrap().clone();
    let active = app.state::<AppState>().shortcut_active.lock().unwrap().clone();
    ShortcutStatus {
        requested: s.shortcut.clone(),
        ok: !active.is_empty(),
        active,
        mode: s.shortcut_mode.clone(),
        tried: shortcut_candidates(&s.shortcut, &s.shortcut_mode),
    }
}

/// Re-register after the user edits the shortcut in Settings.
#[tauri::command]
fn reapply_shortcut(app: AppHandle) -> ShortcutStatus {
    apply_shortcut(&app)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed = event {
                    if let Some(ov) = window.app_handle().get_webview_window("overlay") {
                        let _ = ov.destroy();
                    }
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let s = settings::load(&handle);
            app.manage(AppState::new(s));

            logf(&handle, &format!("=== SnapSmart {} booting ===", env!("CARGO_PKG_VERSION")));
            logf(
                &handle,
                &format!(
                    "screen permission preflight = {}",
                    capture::has_screen_permission()
                ),
            );

            if let Some(w) = app.get_webview_window("main") {
                println!(
                    "[snapsmart] main window pos={:?} size={:?} visible={:?} scale={:?}",
                    w.outer_position(),
                    w.outer_size(),
                    w.is_visible(),
                    w.scale_factor()
                );
                if let Ok(Some(m)) = w.current_monitor() {
                    println!(
                        "[snapsmart] monitor pos={:?} size={:?} scale={}",
                        m.position(),
                        m.size(),
                        m.scale_factor()
                    );
                    logf(
                        &handle,
                        &format!(
                            "monitor pos={:?} size={:?} scale={}",
                            m.position(),
                            m.size(),
                            m.scale_factor()
                        ),
                    );
                }
            }

            // Pre-warm a hidden overlay WebView shortly after boot so the first
            // region capture does not pay the cold WebView creation cost.
            {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(600));
                    if h.get_webview_window("overlay").is_some() {
                        return;
                    }
                    let (x, y, w, hh, scale) = h
                        .get_webview_window("main")
                        .and_then(|m| m.current_monitor().ok().flatten())
                        .map(|m| {
                            (
                                m.position().x,
                                m.position().y,
                                m.size().width,
                                m.size().height,
                                m.scale_factor(),
                            )
                        })
                        .unwrap_or((0, 0, 1920, 1080, 1.0));
                    match build_overlay_window(&h, x, y, w, hh, scale) {
                        Ok(_) => logf(&h, "overlay: pre-warmed hidden webview"),
                        Err(e) => logf(&h, &format!("overlay: pre-warm skipped: {e}")),
                    }
                });
            }

            // Diagnostic self-test: create the flag file, restart the app, and the
            // full region-capture path runs once automatically, logging every step.
            let flag = handle
                .path()
                .app_data_dir()
                .map(|d| d.join("selftest.flag"))
                .ok();
            // Only a file containing exactly "1" enables the self-test, so it can
            // be switched off by writing "0" instead of deleting the file.
            let selftest_on = flag
                .as_ref()
                .and_then(|p| std::fs::read_to_string(p).ok())
                .map(|s| s.trim() == "1")
                .unwrap_or(false);
            if selftest_on {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(1500));
                    logf(&h, "SELFTEST: begin");
                    match do_region_capture(&h, "region", 0) {
                        Ok(_) => logf(&h, "SELFTEST: do_region_capture returned Ok"),
                        Err(e) => logf(&h, &format!("SELFTEST: do_region_capture Err={e}")),
                    }
                    std::thread::sleep(Duration::from_millis(3500));
                    match h.get_webview_window("overlay") {
                        Some(w) => logf(
                            &h,
                            &format!(
                                "SELFTEST: overlay pos={:?} size={:?} visible={:?} url={:?}",
                                w.outer_position(),
                                w.outer_size(),
                                w.is_visible(),
                                w.url().map(|u| u.to_string())
                            ),
                        ),
                        None => logf(&h, "SELFTEST: overlay window missing"),
                    }
                    logf(&h, "SELFTEST: end");
                });
            }

            // Global shortcut -> start region capture. Registration is deferred
            // to `apply_shortcut` so the same code path also runs when the user
            // changes the combo in Settings.
            let _ = apply_shortcut(&handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start_capture,
            capture_direct,
            get_capture,
            get_capture_meta,
            get_capture_image,
            show_overlay,
            complete_rect_capture,
            complete_capture,
            take_pending_capture,
            take_pending_capture_bytes,
            cancel_capture,
            log_msg,
            overlay_ready,
            screen_permission,
            copy_image,
            save_png_file,
            check_permissions,
            request_permission,
            open_screen_settings,
            shortcut_status,
            reapply_shortcut,
            list_windows,
            save_history,
            list_history,
            read_history,
            delete_history,
            clear_history,
            get_settings,
            set_settings,
            llm_chat,
            app_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SnapSmart");
}
