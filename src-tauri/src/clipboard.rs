use std::borrow::Cow;

/// Put raw RGBA8 pixels directly onto the system clipboard (no PNG decode round-trip).
pub fn copy_rgba(width: usize, height: usize, rgba: Vec<u8>) -> Result<(), String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| format!("剪贴板不可用: {e}"))?;
    cb.set_image(arboard::ImageData {
        width,
        height,
        bytes: Cow::Owned(rgba),
    })
    .map_err(|e| format!("写入剪贴板失败: {e}"))?;
    Ok(())
}

/// Put a PNG onto the system clipboard as an image.
pub fn copy_png(png: &[u8]) -> Result<(), String> {
    let img = image::load_from_memory(png)
        .map_err(|e| format!("解码图像失败: {e}"))?
        .to_rgba8();
    let (w, h) = (img.width() as usize, img.height() as usize);
    copy_rgba(w, h, img.into_raw())
}
