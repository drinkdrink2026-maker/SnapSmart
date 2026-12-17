// Diagnostic helper: lists monitors/windows and saves monitor captures.
// Usage: cargo run --example probe -- <outDir> [cropX,cropY,cropW,cropH]
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let out = args.get(1).cloned().unwrap_or_else(|| ".".to_string());
    let crop: Option<(u32, u32, u32, u32)> = args.get(2).and_then(|s| {
        let p: Vec<u32> = s.split(',').filter_map(|x| x.parse().ok()).collect();
        if p.len() == 4 {
            Some((p[0], p[1], p[2], p[3]))
        } else {
            None
        }
    });

    if let Ok(monitors) = xcap::Monitor::all() {
        for (i, m) in monitors.iter().enumerate() {
            println!(
                "MONITOR {i}: name={:?} x={:?} y={:?} w={:?} h={:?} scale={:?}",
                m.name().unwrap_or_default(),
                m.x(),
                m.y(),
                m.width(),
                m.height(),
                m.scale_factor()
            );
            if let Ok(img) = m.capture_image() {
                let (w, h) = (img.width(), img.height());
                println!("  capture ok {w}x{h}");
                let mut out_img = image::DynamicImage::ImageRgba8(img);
                if let Some((cx, cy, cw, ch)) = crop {
                    out_img = out_img.crop_imm(cx, cy, cw.min(w), ch.min(h));
                }
                let target_w = 1400u32;
                if out_img.width() > target_w {
                    let ratio = target_w as f32 / out_img.width() as f32;
                    out_img = out_img.resize(
                        target_w,
                        (out_img.height() as f32 * ratio) as u32,
                        image::imageops::FilterType::Lanczos3,
                    );
                }
                let p = format!("{out}/probe-mon{i}.jpg");
                let _ = out_img.to_rgb8().save(&p);
                println!("  saved {p}");
            }
        }
    }

    if let Ok(wins) = xcap::Window::all() {
        for (i, w) in wins.iter().enumerate().take(60) {
            println!(
                "WIN {i}: '{}' {}x{} @({},{})",
                w.title().unwrap_or_default(),
                w.width().unwrap_or(0),
                w.height().unwrap_or(0),
                w.x().unwrap_or(0),
                w.y().unwrap_or(0)
            );
        }
    }
}
