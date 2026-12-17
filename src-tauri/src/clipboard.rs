use std::borrow::Cow;

/// Put a PNG onto the system clipboard as an image.
pub fn copy_png(png: &[u8]) -> Result<(), String> {
    let img = image::load_from_memory(png)
        .map_err(|e| format!("解码图像失败: {e}"))?
        .to_rgba8();
    let (w, h) = (img.width() as usize, img.height() as usize);
    let mut cb = arboard::Clipboard::new().map_err(|e| format!("剪贴板不可用: {e}"))?;
    cb.set_image(arboard::ImageData {
        width: w,
        height: h,
        bytes: Cow::Owned(img.into_raw()),
    })
    .map_err(|e| format!("写入剪贴板失败: {e}"))?;
    Ok(())
}
