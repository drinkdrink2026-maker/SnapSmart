mod ai;
mod capture;
mod clipboard;
mod history;
mod settings;

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, State, WebviewUrl,
    WebviewWindowBuilder,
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

#[derive(Serialize, Clone, Debug)]
pub struct ShotResult {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub blank: bool,
}

pub struct AppState {
    capture: Mutex<Option<CapturePayload>>,
    pending: Mutex<Option<String>>,
    settings: Mutex<settings::Settings>,
    overlay_ready: Mutex<bool>,
    /// the combo that actually got registered, empty when none worked
    shortcut_active: Mutex<String>,
}

impl AppState {
    fn new(s: settings::Settings) -> Self {
        Self {
            capture: Mutex::new(None),
            pending: Mutex::new(None),
            settings: Mutex::new(s),
            overlay_ready: Mutex::new(false),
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

fn do_region_capture(app: &AppHandle, mode: &str, delay_ms: u64) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("主窗口未就绪")?;
    logf(app, &format!("region: start mode={mode} delay={delay_ms}ms"));

    if let Err(e) = ensure_screen_permission(app) {
        let _ = main.show();
        let _ = main.set_focus();
        return Err(e);
    }
    logf(app, "region: permission ok");

    let monitor = main
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("未检测到显示器")?;
    let pos = monitor.position();
    let size = monitor.size();
    let scale = monitor.scale_factor();
    logf(
        app,
        &format!(
            "region: monitor pos=({},{}) size={}x{} scale={}",
            pos.x, pos.y, size.width, size.height, scale
        ),
    );

    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.close();
    }

    let _ = main.hide();

    if delay_ms > 0 {
        std::thread::sleep(Duration::from_millis(delay_ms));
    }
    // Give the compositor a moment to actually remove our window from the frame.
    std::thread::sleep(Duration::from_millis(170));

    let t0 = std::time::Instant::now();
    let shot = match capture_on_worker(size.width, size.height, scale, None) {
        Ok(s) => s,
        Err(e) => {
            logf(app, &format!("region: capture FAILED: {e}"));
            let _ = main.show();
            let _ = main.set_focus();
            return Err(e);
        }
    };
    logf(
        app,
        &format!(
            "region: captured {}x{} in {}ms blank={}",
            shot.width,
            shot.height,
            t0.elapsed().as_millis(),
            shot.blank
        ),
    );

    let payload = CapturePayload {
        data_url: history::encode_data_url(&shot.png, "image/png"),
        width: shot.width,
        height: shot.height,
        scale,
        mode: mode.to_string(),
        monitor: Rect {
            x: pos.x,
            y: pos.y,
            w: size.width,
            h: size.height,
        },
        blank: shot.blank,
    };
    *app.state::<AppState>().capture.lock().unwrap() = Some(payload);
    *app.state::<AppState>().overlay_ready.lock().unwrap() = false;

    let overlay = match WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("overlay.html".into()))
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
        .position(pos.x as f64 / scale, pos.y as f64 / scale)
        .inner_size(size.width as f64 / scale, size.height as f64 / scale)
        .build()
    {
        Ok(w) => w,
        Err(e) => {
            logf(app, &format!("region: overlay build FAILED: {e}"));
            let _ = main.show();
            return Err(format!("打开选区窗口失败: {e}"));
        }
    };
    logf(app, "region: overlay window created");

    // Explicit physical geometry (unambiguous across DPI scaling).
    let _ = overlay.set_position(Position::Physical(PhysicalPosition::new(pos.x, pos.y)));
    let _ = overlay.set_size(Size::Physical(PhysicalSize::new(size.width, size.height)));
    let _ = overlay.show();
    let _ = overlay.set_focus();
    logf(app, "region: overlay shown");

    // Watchdog: if the overlay webview never reports in, do not leave the user
    // staring at a frozen (invisible) window — bail out and restore the editor.
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(3000));
        let ready = *handle.state::<AppState>().overlay_ready.lock().unwrap();
        if ready {
            logf(&handle, "region: overlay webview ready");
            return;
        }
        logf(&handle, "region: OVERLAY NEVER READY -> aborting, restoring main window");
        if let Some(w) = handle.get_webview_window("overlay") {
            let _ = w.close();
        }
        if let Some(m) = handle.get_webview_window("main") {
            let _ = m.show();
            let _ = m.set_focus();
        }
        let _ = handle.emit("capture://failed", "overlay-not-ready");
    });
    Ok(())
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
    let _ = main.hide();
    if delay_ms > 0 {
        std::thread::sleep(Duration::from_millis(delay_ms));
    }
    std::thread::sleep(Duration::from_millis(170));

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

#[tauri::command]
fn start_capture(app: AppHandle, mode: String, delay_ms: u64) -> Result<(), String> {
    do_region_capture(&app, &mode, delay_ms)
}

#[tauri::command]
fn capture_direct(
    app: AppHandle,
    mode: String,
    delay_ms: u64,
    window_index: Option<usize>,
) -> Result<ShotResult, String> {
    do_direct_capture(&app, &mode, delay_ms, window_index)
}

#[tauri::command]
fn get_capture(state: State<AppState>) -> Option<CapturePayload> {
    state.capture.lock().unwrap().clone()
}

#[tauri::command]
fn complete_capture(
    app: AppHandle,
    state: State<AppState>,
    data_url: String,
    width: u32,
    height: u32,
    mode: String,
) -> Result<(), String> {
    *state.pending.lock().unwrap() = Some(data_url);
    logf(&app, &format!("complete_capture {}x{} mode={mode}", width, height));
    let meta = serde_json::json!({ "width": width, "height": height, "mode": mode });
    let _ = app.emit("capture://ready", meta);
    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.close();
    }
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
fn cancel_capture(app: AppHandle) -> Result<(), String> {
    logf(&app, "cancel_capture");
    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.close();
    }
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
    *state.overlay_ready.lock().unwrap() = true;
}

#[tauri::command]
fn screen_permission() -> bool {
    capture::has_screen_permission()
}

// ---------------------------------------------------------------- misc actions

#[tauri::command]
fn copy_image(data_url: String) -> Result<(), String> {
    let bytes = history::decode_data_url(&data_url)?;
    clipboard::copy_png(&bytes)
}

#[tauri::command]
fn save_png_file(path: String, data_url: String) -> Result<(), String> {
    let bytes = history::decode_data_url(&data_url)?;
    if let Some(parent) = std::path::Path::new(&path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&path, bytes).map_err(|e| format!("写入文件失败: {e}"))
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
fn list_windows() -> Vec<capture::WinInfo> {
    capture::list_windows()
}

// ------------------------------------------------------------------- history

#[tauri::command]
fn save_history(
    app: AppHandle,
    data_url: String,
    thumb: String,
    width: u32,
    height: u32,
    mode: String,
    source: String,
) -> Result<history::HistoryItem, String> {
    let bytes = history::decode_data_url(&data_url)?;
    history::add(&app, &bytes, &thumb, width, height, &mode, &source)
}

#[tauri::command]
fn list_history(app: AppHandle) -> Vec<history::HistoryItem> {
    history::list(&app)
}

#[tauri::command]
fn read_history(app: AppHandle, id: String) -> Result<String, String> {
    history::read(&app, &id)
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
fn llm_chat(state: State<AppState>, messages: Vec<ai::ChatMessage>) -> Result<String, String> {
    let s = state.settings.lock().unwrap().clone();
    ai::chat(&s.llm_base_url, &s.llm_api_key, &s.llm_model, messages)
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
            complete_capture,
            take_pending_capture,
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
