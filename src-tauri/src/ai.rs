use serde::{Deserialize, Serialize};
use std::time::Duration;

/// One message in an OpenAI-compatible chat request.
///
/// `content` is either a plain string or an array of content parts
/// (`{ "type": "text", ... }` / `{ "type": "image_url", ... }`). Vision models
/// require the array form, so the field is a `serde_json::Value` rather than a
/// `String` — a plain string is still accepted and forwarded verbatim.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ChatMessage {
    pub role: String,
    pub content: serde_json::Value,
}

// Both constructors are exercised by the unit tests below; the production path
// builds `content` inline because it has to attach an image to an existing
// prompt string, so keep them around rather than deleting useful test helpers.
#[allow(dead_code)]
impl ChatMessage {
    /// Text-only message.
    pub fn text(role: &str, text: impl Into<String>) -> Self {
        Self {
            role: role.to_string(),
            content: serde_json::Value::String(text.into()),
        }
    }

    /// Message carrying one image plus an optional caption.
    ///
    /// `data_url` must be a `data:image/...;base64,...` string — every
    /// OpenAI-compatible vision endpoint accepts inline base64 images.
    pub fn with_image(role: &str, text: &str, data_url: &str) -> Self {
        let mut parts = Vec::new();
        if !text.is_empty() {
            parts.push(serde_json::json!({ "type": "text", "text": text }));
        }
        parts.push(serde_json::json!({
            "type": "image_url",
            "image_url": { "url": data_url }
        }));
        Self {
            role: role.to_string(),
            content: serde_json::Value::Array(parts),
        }
    }
}

/// Minimal OpenAI-compatible chat completion call.
///
/// `max_tokens` is deliberately not sent: several providers (DeepSeek, Qwen)
/// reject it on their reasoning models, and leaving it out is universally safe.
pub fn chat(
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: Vec<ChatMessage>,
) -> Result<String, String> {
    if api_key.trim().is_empty() {
        return Err("尚未配置 AI 服务密钥，请到「设置」中填写 API Key。".into());
    }
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let body = serde_json::json!({
        "model": model,
        "messages": messages,
        "temperature": 0.4,
        "stream": false,
    });

    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(120))
        .build();

    let resp = agent
        .post(&url)
        .set("Content-Type", "application/json")
        .set("Authorization", &format!("Bearer {}", api_key.trim()))
        .send_json(body);

    match resp {
        Ok(r) => {
            let v: serde_json::Value = r.into_json().map_err(|e| format!("解析响应失败: {e}"))?;
            extract_content(&v).ok_or_else(|| describe_empty(&v))
        }
        Err(ureq::Error::Status(code, r)) => {
            let text = r.into_string().unwrap_or_default();
            Err(format!("AI 服务返回 {code}: {}", truncate(&text, 300)))
        }
        Err(e) => Err(format!("请求 AI 服务失败: {e}")),
    }
}

/// Pull the assistant text out of a completion response.
///
/// Handles the two shapes in the wild:
///   * `choices[0].message.content` as a plain string (OpenAI, DeepSeek, Qwen)
///   * `choices[0].message.content` as an array of `{type:"text",text:...}`
///     parts (some gateways, and Anthropic-style compat layers)
/// Also falls back to `choices[0].text` for legacy completions endpoints.
fn extract_content(v: &serde_json::Value) -> Option<String> {
    let choice = &v["choices"][0];

    if let Some(s) = choice["message"]["content"].as_str() {
        let t = s.trim();
        if !t.is_empty() {
            return Some(t.to_string());
        }
    }

    if let Some(parts) = choice["message"]["content"].as_array() {
        let mut out = String::new();
        for p in parts {
            if let Some(t) = p["text"].as_str() {
                out.push_str(t);
            }
        }
        let t = out.trim();
        if !t.is_empty() {
            return Some(t.to_string());
        }
    }

    choice["text"]
        .as_str()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Turn a structurally-valid-but-empty response into something the user can act
/// on. A model that only emits `reasoning_content` (DeepSeek-R1 style) or gets
/// cut off by a content filter is the common case here.
fn describe_empty(v: &serde_json::Value) -> String {
    let choice = &v["choices"][0];
    let finish = choice["finish_reason"].as_str().unwrap_or("");

    if let Some(reason) = choice["message"]["reasoning_content"].as_str() {
        if !reason.trim().is_empty() {
            return format!(
                "模型只返回了思考过程，没有给出结论（finish_reason={finish}）。\
                 请换用支持图像输入的模型，例如 gpt-4o / qwen-vl-max / gemini-2.0-flash。"
            );
        }
    }
    if finish == "content_filter" {
        return "内容被服务商的安全策略拦截，请更换提问方式或换用其他模型。".into();
    }
    if finish == "length" {
        return "回答被长度限制截断且内容为空，请重试或换用其他模型。".into();
    }
    format!(
        "AI 返回内容为空（finish_reason={finish}）。请确认所选模型支持图像输入。原始响应: {}",
        truncate(&v.to_string(), 300)
    )
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        s.chars().take(n).collect::<String>() + "…"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_string_content() {
        let v = serde_json::json!({
            "choices": [{ "message": { "content": "  你好  " } }]
        });
        assert_eq!(extract_content(&v).as_deref(), Some("你好"));
    }

    #[test]
    fn array_content_parts() {
        let v = serde_json::json!({
            "choices": [{ "message": { "content": [
                { "type": "text", "text": "第一段" },
                { "type": "text", "text": "第二段" }
            ] } }]
        });
        assert_eq!(extract_content(&v).as_deref(), Some("第一段第二段"));
    }

    #[test]
    fn legacy_text_field() {
        let v = serde_json::json!({ "choices": [{ "text": "legacy" }] });
        assert_eq!(extract_content(&v).as_deref(), Some("legacy"));
    }

    #[test]
    fn reasoning_only_is_explained() {
        let v = serde_json::json!({
            "choices": [{
                "message": { "content": "", "reasoning_content": "思考中…" },
                "finish_reason": "stop"
            }]
        });
        let msg = describe_empty(&v);
        assert!(msg.contains("思考过程"), "{msg}");
    }

    #[test]
    fn image_message_shape() {
        let m = ChatMessage::with_image("user", "看图", "data:image/png;base64,AAA");
        let v = serde_json::to_value(&m).unwrap();
        assert_eq!(v["content"][0]["type"], "text");
        assert_eq!(v["content"][1]["type"], "image_url");
        assert_eq!(v["content"][1]["image_url"]["url"], "data:image/png;base64,AAA");
    }

    #[test]
    fn image_message_without_caption() {
        let m = ChatMessage::with_image("user", "", "data:image/png;base64,AAA");
        let v = serde_json::to_value(&m).unwrap();
        assert_eq!(v["content"].as_array().unwrap().len(), 1);
        assert_eq!(v["content"][0]["type"], "image_url");
    }
}
