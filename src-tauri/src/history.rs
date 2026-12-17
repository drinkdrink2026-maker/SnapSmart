use base64::Engine;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct HistoryItem {
    pub id: String,
    pub created_at: String,
    pub width: u32,
    pub height: u32,
    pub mode: String,
    pub thumb: String,
    pub bytes: usize,
    #[serde(default)]
    pub source: String,
}

pub fn decode_data_url(data_url: &str) -> Result<Vec<u8>, String> {
    let payload = match data_url.find(",") {
        Some(i) => &data_url[i + 1..],
        None => data_url,
    };
    base64::engine::general_purpose::STANDARD
        .decode(payload.trim())
        .map_err(|e| format!("base64 解码失败: {e}"))
}

pub fn encode_data_url(bytes: &[u8], mime: &str) -> String {
    format!(
        "data:{};base64,{}",
        mime,
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

fn history_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用目录: {e}"))?
        .join("history");
    fs::create_dir_all(&dir).map_err(|e| format!("创建历史目录失败: {e}"))?;
    Ok(dir)
}

fn index_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(history_dir(app)?.join("index.json"))
}

pub fn list(app: &AppHandle) -> Vec<HistoryItem> {
    let path = match index_path(app) {
        Ok(p) => p,
        Err(_) => return Vec::new(),
    };
    let data = fs::read_to_string(path).unwrap_or_else(|_| "[]".into());
    serde_json::from_str::<Vec<HistoryItem>>(&data).unwrap_or_default()
}

fn write_index(app: &AppHandle, items: &[HistoryItem]) -> Result<(), String> {
    let path = index_path(app)?;
    let json = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| format!("写入历史索引失败: {e}"))
}

pub fn add(
    app: &AppHandle,
    png: &[u8],
    thumb: &str,
    width: u32,
    height: u32,
    mode: &str,
    source: &str,
) -> Result<HistoryItem, String> {
    let dir = history_dir(app)?;
    let id = format!(
        "{}-{}",
        chrono::Local::now().format("%Y%m%d%H%M%S%3f"),
        (rand_u32() % 1000)
    );
    fs::write(dir.join(format!("{id}.png")), png).map_err(|e| format!("保存截图失败: {e}"))?;

    let item = HistoryItem {
        id,
        created_at: chrono::Local::now().to_rfc3339(),
        width,
        height,
        mode: mode.to_string(),
        thumb: thumb.to_string(),
        bytes: png.len(),
        source: source.to_string(),
    };

    let mut items = list(app);
    items.insert(0, item.clone());
    if items.len() > 200 {
        for old in items.split_off(200) {
            let _ = fs::remove_file(dir.join(format!("{}.png", old.id)));
        }
    }
    write_index(app, &items)?;
    Ok(item)
}

pub fn read(app: &AppHandle, id: &str) -> Result<String, String> {
    let dir = history_dir(app)?;
    let bytes = fs::read(dir.join(format!("{id}.png"))).map_err(|e| format!("读取失败: {e}"))?;
    Ok(encode_data_url(&bytes, "image/png"))
}

pub fn remove(app: &AppHandle, id: &str) -> Result<(), String> {
    let dir = history_dir(app)?;
    let _ = fs::remove_file(dir.join(format!("{id}.png")));
    let mut items = list(app);
    items.retain(|i| i.id != id);
    write_index(app, &items)
}

pub fn clear(app: &AppHandle) -> Result<(), String> {
    let dir = history_dir(app)?;
    if let Ok(entries) = fs::read_dir(&dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().map(|x| x == "png").unwrap_or(false) {
                let _ = fs::remove_file(p);
            }
        }
    }
    write_index(app, &[])
}

fn rand_u32() -> u32 {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    nanos ^ (std::process::id().wrapping_mul(2654435761))
}
