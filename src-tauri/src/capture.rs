use std::io::Cursor;

#[cfg(target_os = "macos")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// xcap 在 Windows 上走 DXGI/D3D11 与 WGC，这些 API 要求调用线程已初始化 COM。
/// 截图一律放在独立工作线程里跑，这里给该线程补上 COM 初始化。
/// 直接用 ole32 的 CoInitializeEx，避免为一行调用引入 windows crate 依赖。
#[cfg(target_os = "windows")]
#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(pv_reserved: *const std::ffi::c_void, co_init: u32) -> i32;
    fn CoUninitialize();
}

/// COINIT_MULTITHREADED
#[cfg(target_os = "windows")]
const COINIT_MULTITHREADED: u32 = 0x0;

/// 在截图工作线程开头调用；非 Windows 平台是空实现。
pub fn init_capture_thread() {
    #[cfg(target_os = "windows")]
    unsafe {
        // S_OK(0) / S_FALSE(1) 表示成功或已初始化；RPC_E_CHANGED_MODE 说明该线程
        // 已是 STA，这在全新线程上不会出现，忽略返回值即可。
        let _ = CoInitializeEx(std::ptr::null(), COINIT_MULTITHREADED);
    }
}

/// 与 `init_capture_thread` 配对；非 Windows 平台是空实现。
pub fn shutdown_capture_thread() {
    #[cfg(target_os = "windows")]
    unsafe {
        CoUninitialize();
    }
}

pub struct Shot {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub blank: bool,
}

#[derive(serde::Serialize, Clone)]
pub struct WinInfo {
    pub index: usize,
    pub title: String,
    pub width: u32,
    pub height: u32,
}

/// Whether the OS currently allows this app to record the screen.
pub fn has_screen_permission() -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { CGPreflightScreenCaptureAccess() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

/// Triggers the OS permission prompt (macOS only, no-op elsewhere).
pub fn request_screen_permission() -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { CGRequestScreenCaptureAccess() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

fn encode_png(img: image::RgbaImage) -> Result<(Vec<u8>, u32, u32, bool), String> {
    let (w, h) = (img.width(), img.height());
    // Detect an all-black / single-color frame: the usual symptom of a missing
    // screen-recording permission on macOS.
    let raw = img.as_raw();
    let first = &raw[0..4.min(raw.len())];
    let blank = raw.len() > 4 && raw.chunks_exact(4).take(4096).all(|p| p == first);

    let mut buf = Vec::new();
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut Cursor::new(&mut buf), image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok((buf, w, h, blank))
}

/// Grab the monitor whose physical size matches the Tauri monitor we intend to cover.
pub fn capture_monitor(target_w: u32, target_h: u32, scale: f64) -> Result<Shot, String> {
    let monitors = xcap::Monitor::all().map_err(|e| format!("枚举显示器失败: {e}"))?;
    if monitors.is_empty() {
        return Err("未检测到显示器".into());
    }

    let mut chosen: Option<&xcap::Monitor> = None;
    for m in &monitors {
        if m.width().ok() == Some(target_w) && m.height().ok() == Some(target_h) {
            chosen = Some(m);
            break;
        }
    }
    if chosen.is_none() {
        let lw = (target_w as f64 / scale).round() as u32;
        let lh = (target_h as f64 / scale).round() as u32;
        for m in &monitors {
            let (mw, mh) = (m.width().unwrap_or(0), m.height().unwrap_or(0));
            if (mw == lw && mh == lh) || (mw == target_w && mh == lh) || (mw == lw && mh == target_h) {
                chosen = Some(m);
                break;
            }
        }
    }
    if chosen.is_none() {
        chosen = monitors
            .iter()
            .find(|m| m.is_primary().unwrap_or(false))
            .or_else(|| monitors.first());
    }

    let monitor = chosen.ok_or("未找到匹配的显示器")?;
    let img = monitor
        .capture_image()
        .map_err(|e| format!("截图失败: {e}"))?;
    let (w, h) = (img.width(), img.height());
    let raw = img.into_raw();
    let rgba = image::RgbaImage::from_raw(w, h, raw).ok_or("图像缓冲区异常")?;
    let (png, w, h, blank) = encode_png(rgba)?;
    Ok(Shot {
        png,
        width: w,
        height: h,
        blank,
    })
}

fn collect_windows() -> Vec<xcap::Window> {
    let mut out = Vec::new();
    if let Ok(wins) = xcap::Window::all() {
        for w in wins {
            if w.is_minimized().unwrap_or(true) {
                continue;
            }
            let (width, height) = (w.width().unwrap_or(0), w.height().unwrap_or(0));
            if width < 80 || height < 60 {
                continue;
            }
            let title = w.title().unwrap_or_default();
            // Skip our own capture overlay & empty shell windows
            if title.contains("SnapSmart Overlay") {
                continue;
            }
            out.push(w);
        }
    }
    out
}

pub fn list_windows() -> Vec<WinInfo> {
    collect_windows()
        .iter()
        .enumerate()
        .map(|(i, w)| WinInfo {
            index: i,
            title: {
                let t = w.title().unwrap_or_default();
                if t.trim().is_empty() {
                    format!("窗口 {}", i + 1)
                } else {
                    t
                }
            },
            width: w.width().unwrap_or(0),
            height: w.height().unwrap_or(0),
        })
        .collect()
}

pub fn capture_window(index: usize) -> Result<Shot, String> {
    let wins = collect_windows();
    let w = wins.get(index).ok_or("目标窗口已关闭")?;
    let img = w.capture_image().map_err(|e| format!("窗口截图失败: {e}"))?;
    let (iw, ih) = (img.width(), img.height());
    let raw = img.into_raw();
    let rgba = image::RgbaImage::from_raw(iw, ih, raw).ok_or("图像缓冲区异常")?;
    let (png, width, height, blank) = encode_png(rgba)?;
    Ok(Shot {
        png,
        width,
        height,
        blank,
    })
}
