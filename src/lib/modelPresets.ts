/**
 * Curated vision-model presets.
 *
 * Every entry is a model that accepts an `image_url` content part, because the
 * three design jobs (analyse / style / variants) all send the screenshot to
 * the model — a text-only model silently answers off-topic, which is the
 * single most common way this feature "breaks".
 *
 * Only base URL + model name are filled in; the API key is always the user's
 * own. Providers change model names over time, so the model field stays a
 * plain text input and the preset is just a shortcut.
 */
export interface ModelPreset {
  id: string;
  /** Shown in the picker. */
  label: string;
  baseUrl: string;
  model: string;
  /** One-line note (pricing / signup hint). */
  note: { zh: string; en: string };
}

export const MODEL_PRESETS: ModelPreset[] = [
  {
    id: "zhipu-flash",
    label: "智谱 GLM-4V-Flash",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4v-flash",
    note: { zh: "免费、注册即可用，画质一般的最快选择", en: "Free, sign-up only — the fastest start" },
  },
  {
    id: "zhipu-plus",
    label: "智谱 GLM-4V-Plus",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4v-plus",
    note: { zh: "付费，理解更细，适合复杂电商主图", en: "Paid, deeper understanding for busy product shots" },
  },
  {
    id: "qwen-vl-max",
    label: "通义千问 Qwen-VL-Max",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-vl-max",
    note: { zh: "阿里云百炼，中文表现好", en: "Alibaba DashScope, strong Chinese understanding" },
  },
  {
    id: "qwen-vl-plus",
    label: "通义千问 Qwen-VL-Plus",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-vl-plus",
    note: { zh: "阿里云百炼，比 Max 更便宜", en: "Alibaba DashScope, cheaper than Max" },
  },
  {
    id: "gpt-4o",
    label: "OpenAI GPT-4o",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o",
    note: { zh: "综合能力最强", en: "Strongest all-round" },
  },
  {
    id: "gpt-4o-mini",
    label: "OpenAI GPT-4o-mini",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    note: { zh: "便宜很多，日常够用", en: "Much cheaper, fine for everyday use" },
  },
  {
    id: "openrouter-gemini",
    label: "Gemini 2.0 Flash (OpenRouter)",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "google/gemini-2.0-flash-001",
    note: { zh: "需 OpenRouter Key，多个模型一个入口", en: "Needs an OpenRouter key; one gateway for many models" },
  },
  {
    id: "moonshot-vl",
    label: "Moonshot Kimi-VL (月之暗面)",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "kimi-vl-plus",
    note: { zh: "国内访问稳定", en: "Stable from mainland China" },
  },
  {
    id: "custom",
    label: "自定义",
    baseUrl: "",
    model: "",
    note: { zh: "手动填写 API 地址与模型名", en: "Fill in the base URL and model yourself" },
  },
];

/** Find a preset matching the current settings, or null for a custom config. */
export function matchPreset(baseUrl: string, model: string): ModelPreset | null {
  const b = baseUrl.trim().replace(/\/+$/, "").toLowerCase();
  const m = model.trim().toLowerCase();
  return (
    MODEL_PRESETS.find(
      (p) => p.id !== "custom" && p.baseUrl.toLowerCase() === b && p.model.toLowerCase() === m
    ) ?? null
  );
}
