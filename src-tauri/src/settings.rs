use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    pub llm_base_url: String,
    pub llm_api_key: String,
    pub llm_model: String,
    pub ocr_lang: String,
    pub auto_copy: bool,
    pub shortcut: String,
    /// "auto"   — if the preferred combo is taken, walk the fallback list
    /// "strict" — only ever use `shortcut`, report a conflict instead
    pub shortcut_mode: String,
    pub save_dir: String,
    pub smart_tolerance: u32,
    /// 1..100 — how eagerly gradients are treated as selection edges
    pub smart_edge: u32,
    /// extra edge softening in pixels
    pub smart_feather: u32,
    /// "zh" | "en"
    pub lang: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            llm_base_url: "https://api.openai.com/v1".into(),
            llm_api_key: String::new(),
            llm_model: "gpt-4o-mini".into(),
            ocr_lang: "chi_sim+eng".into(),
            auto_copy: true,
            shortcut: "CommandOrControl+Shift+A".into(),
            shortcut_mode: "auto".into(),
            save_dir: String::new(),
            smart_tolerance: 34,
            smart_edge: 55,
            smart_feather: 1,
            lang: "zh".into(),
        }
    }
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用目录: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建应用目录失败: {e}"))?;
    Ok(dir.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    match settings_path(app) {
        Ok(p) => fs::read_to_string(p)
            .ok()
            .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
            .unwrap_or_default(),
        Err(_) => Settings::default(),
    }
}

pub fn save(app: &AppHandle, s: &Settings) -> Result<(), String> {
    let p = settings_path(app)?;
    let json = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    fs::write(p, json).map_err(|e| format!("保存设置失败: {e}"))
}
