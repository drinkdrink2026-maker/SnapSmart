use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ExtendedColorType, ImageEncoder};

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

/// Raw lossless RGBA capture kept in Rust memory for zero-copy cropping and
/// instant preview encoding.
pub struct RawCapture {
    pub rgba: Vec<u8>,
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

fn is_blank_rgba(raw: &[u8]) -> bool {
    // Detect an all-black / single-color frame: the usual symptom of a missing
    // screen-recording permission on macOS.
    let first = &raw[0..4.min(raw.len())];
    raw.len() > 4 && raw.chunks_exact(4).take(4096).all(|p| p == first)
}

/// Fast lossless PNG encoding (CompressionType::Fast + Sub filter).
/// Typically 5x-10x faster than default zlib level 6 + Adaptive filter on 4K frames.
pub fn encode_png_fast(rgba: &[u8], w: u32, h: u32) -> Result<Vec<u8>, String> {
    let mut buf = Vec::with_capacity(((w as usize) * (h as usize)).min(4 * 1024 * 1024));
    let encoder = PngEncoder::new_with_quality(&mut buf, CompressionType::Fast, FilterType::Sub);
    encoder
        .write_image(rgba, w, h, ExtendedColorType::Rgba8)
        .map_err(|e| e.to_string())?;
    Ok(buf)
}

/// Encode an uncompressed 24-bit BGR BMP directly from RGBA pixels.
/// Zero compression CPU overhead (~4-8ms for a 4K screen) and natively decoded
/// by WKWebView & WebView2 in ~10ms.
pub fn encode_bmp_24(rgba: &[u8], w: u32, h: u32) -> Vec<u8> {
    let w_usize = w as usize;
    let h_usize = h as usize;
    let row_stride = (w_usize * 3 + 3) & !3;
    let pixel_bytes = row_stride * h_usize;
    let file_size = 54 + pixel_bytes;

    let mut out = vec![0u8; file_size];
    // BITMAPFILEHEADER (14 bytes)
    out[0] = b'B';
    out[1] = b'M';
    out[2..6].copy_from_slice(&(file_size as u32).to_le_bytes());
    out[10..14].copy_from_slice(&54u32.to_le_bytes());

    // BITMAPINFOHEADER (40 bytes)
    out[14..18].copy_from_slice(&40u32.to_le_bytes());
    out[18..22].copy_from_slice(&(w as i32).to_le_bytes());
    out[22..26].copy_from_slice(&(h as i32).to_le_bytes());
    out[26..28].copy_from_slice(&1u16.to_le_bytes());
    out[28..30].copy_from_slice(&24u16.to_le_bytes());
    out[34..38].copy_from_slice(&(pixel_bytes as u32).to_le_bytes());
    out[38..42].copy_from_slice(&2835i32.to_le_bytes());
    out[42..46].copy_from_slice(&2835i32.to_le_bytes());

    // Bottom-up BGR scanlines
    let src_row_bytes = w_usize * 4;
    for y in 0..h_usize {
        let src_row = &rgba[(h_usize - 1 - y) * src_row_bytes..(h_usize - y) * src_row_bytes];
        let dst_row = &mut out[54 + y * row_stride..54 + y * row_stride + w_usize * 3];
        let mut s = 0;
        let mut d = 0;
        while s < src_row_bytes {
            dst_row[d] = src_row[s + 2];     // B
            dst_row[d + 1] = src_row[s + 1]; // G
            dst_row[d + 2] = src_row[s];     // R
            s += 4;
            d += 3;
        }
    }
    out
}

/// Encode overlay preview bytes: uncompressed 24-bit BMP up to 4K (~9M pixels)
/// for near-zero latency, falling back to fast PNG on ultra-high-res 5K/6K displays.
pub fn encode_overlay_preview(rgba: &[u8], w: u32, h: u32) -> Result<(Vec<u8>, &'static str), String> {
    if (w as u64) * (h as u64) <= 9_000_000 {
        Ok((encode_bmp_24(rgba, w, h), "image/bmp"))
    } else {
        let mut buf = Vec::with_capacity(((w as usize) * (h as usize)) / 4);
        let encoder =
            PngEncoder::new_with_quality(&mut buf, CompressionType::Fast, FilterType::NoFilter);
        encoder
            .write_image(rgba, w, h, ExtendedColorType::Rgba8)
            .map_err(|e| e.to_string())?;
        Ok((buf, "image/png"))
    }
}

/// Fast row-wise crop from an RGBA buffer.
pub fn crop_rgba(
    rgba: &[u8],
    src_w: u32,
    src_h: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
) -> Result<(Vec<u8>, u32, u32), String> {
    if src_w == 0 || src_h == 0 {
        return Err("无效的源画面尺寸".into());
    }
    let cx = x.min(src_w - 1);
    let cy = y.min(src_h - 1);
    let cw = w.max(1).min(src_w - cx);
    let ch = h.max(1).min(src_h - cy);

    let mut out = vec![0u8; (cw as usize) * (ch as usize) * 4];
    let src_stride = (src_w as usize) * 4;
    let dst_stride = (cw as usize) * 4;
    let x_off = (cx as usize) * 4;
    for row in 0..(ch as usize) {
        let src_start = (cy as usize + row) * src_stride + x_off;
        let dst_start = row * dst_stride;
        out[dst_start..dst_start + dst_stride]
            .copy_from_slice(&rgba[src_start..src_start + dst_stride]);
    }
    Ok((out, cw, ch))
}

/// Build a small PNG thumbnail data URL in Rust (avoids main-thread JS canvas work).
pub fn make_thumb_png(rgba: &[u8], w: u32, h: u32, max_dim: u32) -> Result<Vec<u8>, String> {
    let img = image::RgbaImage::from_raw(w, h, rgba.to_vec()).ok_or("缩略图缓冲区异常")?;
    let long = w.max(h).max(1);
    let (tw, th) = if long > max_dim {
        let scale = max_dim as f64 / long as f64;
        (
            ((w as f64 * scale).round() as u32).max(1),
            ((h as f64 * scale).round() as u32).max(1),
        )
    } else {
        (w, h)
    };
    let resized = if tw == w && th == h {
        img
    } else {
        image::imageops::resize(&img, tw, th, image::imageops::FilterType::Triangle)
    };
    encode_png_fast(resized.as_raw(), tw, th)
}

/// Grab the raw RGBA framebuffer for the monitor matching the Tauri monitor.
pub fn capture_monitor_raw(target_w: u32, target_h: u32, scale: f64) -> Result<RawCapture, String> {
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
    if raw.len() != (w as usize) * (h as usize) * 4 {
        return Err("图像缓冲区异常".into());
    }
    let blank = is_blank_rgba(&raw);
    Ok(RawCapture {
        rgba: raw,
        width: w,
        height: h,
        blank,
    })
}

/// Grab the monitor and return a fast-encoded PNG shot.
pub fn capture_monitor(target_w: u32, target_h: u32, scale: f64) -> Result<Shot, String> {
    let raw = capture_monitor_raw(target_w, target_h, scale)?;
    let png = encode_png_fast(&raw.rgba, raw.width, raw.height)?;
    Ok(Shot {
        png,
        width: raw.width,
        height: raw.height,
        blank: raw.blank,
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
    if raw.len() != (iw as usize) * (ih as usize) * 4 {
        return Err("图像缓冲区异常".into());
    }
    let blank = is_blank_rgba(&raw);
    let png = encode_png_fast(&raw, iw, ih)?;
    Ok(Shot {
        png,
        width: iw,
        height: ih,
        blank,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bmp_and_crop_roundtrip() {
        let (w, h) = (5u32, 3u32); // odd width exercises 4-byte row padding
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let i = ((y * w + x) * 4) as usize;
                rgba[i] = (x * 40) as u8;
                rgba[i + 1] = (y * 80) as u8;
                rgba[i + 2] = 123;
                rgba[i + 3] = 255;
            }
        }
        let bmp = encode_bmp_24(&rgba, w, h);
        // 5px * 3B = 15B -> padded to 16B stride; 54 + 16 * 3 = 102 bytes
        assert_eq!(&bmp[0..2], b"BM");
        assert_eq!(bmp.len(), 102);
        assert_eq!(u32::from_le_bytes(bmp[2..6].try_into().unwrap()), 102);
        assert_eq!(i32::from_le_bytes(bmp[18..22].try_into().unwrap()), 5);
        assert_eq!(i32::from_le_bytes(bmp[22..26].try_into().unwrap()), 3);
        // Bottom-up row 0 in BMP corresponds to y=2 (x=0 -> R=0, G=160, B=123 -> BGR=[123,160,0])
        assert_eq!(&bmp[54..57], &[123, 160, 0]);
        // Top row (y=0) is at row index 2 -> offset 54 + 2*16 = 86 (x=1 -> R=40, G=0, B=123)
        assert_eq!(&bmp[86 + 3..86 + 6], &[123, 0, 40]);

        let (cropped, cw, ch) = crop_rgba(&rgba, w, h, 1, 1, 3, 2).expect("crop");
        assert_eq!((cw, ch), (3, 2));
        // top-left of crop corresponds to (1,1) -> R=40, G=80, B=123
        assert_eq!(&cropped[0..4], &[40, 80, 123, 255]);

        let png = encode_png_fast(&cropped, cw, ch).expect("fast png");
        let png_dec = image::load_from_memory(&png).expect("valid png").to_rgba8();
        assert_eq!(png_dec.dimensions(), (3, 2));
        assert_eq!(png_dec.as_raw(), &cropped);
    }

    #[test]
    fn thumb_downscales_preserving_aspect() {
        let (w, h) = (800u32, 400u32);
        let rgba = vec![128u8; (w * h * 4) as usize];
        let thumb = make_thumb_png(&rgba, w, h, 200).expect("thumb");
        let dec = image::load_from_memory(&thumb).expect("valid thumb png");
        assert_eq!(dec.width(), 200);
        assert_eq!(dec.height(), 100);
    }
}
