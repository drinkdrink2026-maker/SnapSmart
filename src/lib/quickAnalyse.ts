/**
 * Post-capture quick analysis: after a screenshot lands, a small popover on
 * the right shows
 *
 *   1. a short *content read* — what the shot is and what it is doing
 *   2. a *reverse-engineered prompt* — the full brief for text-to-image
 *      models, in both Chinese and English, broken down into subject / style /
 *      colour / light / composition / texture / resolution / detail / lens /
 *      material keywords
 *
 * The prompt is one call: the model returns a small JSON object, which is far
 * more reliable to render as two copyable blocks than three free-form prose
 * sections. If the model insists on prose (some gateways strip JSON mode),
 * `parseQuickAnalysis` falls back to splitting on the labels we ask for.
 */

export type QuickShape = "content" | "style" | "product" | "ui" | "photo" | "other";

export interface QuickAnalysis {
  /** One-sentence content read (zh). */
  summary: string;
  /** 3–6 short tags, zh. */
  tags: string[];
  /** What is in the shot, briefly. */
  subject: string;
  /** Chinese prompt — the full reverse-engineered brief. */
  promptZh: string;
  /** English prompt — same content, written for English text-to-image models. */
  promptEn: string;
  /** Best-effort classification. */
  shape?: QuickShape;
}

/** The prompt that produced the JSON object. Kept separate so the contract
 *  between the UI and the model is easy to change in one place. */
export function quickAnalysisInstruction(lang: "zh" | "en"): string {
  const isZh = lang === "zh";
  return isZh
    ? `你是一名资深电商视觉设计师 + AI 绘图提示词工程师。先仔细看图，再输出一个小 JSON 对象，键名固定，不要输出任何 Markdown 代码块或解释文字。

JSON 结构：
{
  "summary": "一句话说清这张图是什么、给谁看、想达成什么，不超过 45 个字",
  "tags": ["3 到 6 个风格/情绪标签"],
  "shape": "content | style | product | ui | photo | other 之一，按画面类型选",
  "subject": "主体是什么，20 字以内",
  "promptZh": "中文反向提示词，150 到 260 字。必须依次覆盖并分句写清：主体、风格、色彩、光影、构图、质感、分辨率、细节、镜头、材质。面向生图模型，要具体、可执行，不要出现「这张图」「画面中」之类的指代词，直接描述目标画面",
  "promptEn": "英文反向提示词，与 promptZh 内容对应，100 到 180 个英文单词，包含同样的十个维度，按 AI 绘图提示词习惯写，关键词之间用逗号分隔，末尾追加 --ar <宽:高>"
}

要求：
- summary 与 tags 用简体中文；promptZh 用中文；promptEn 用英文。
- 只写你从图上真的看到的东西，不要编造看不到的细节。
- promptZh / promptEn 要可以直接粘贴到 AI 绘图工具里出图，不要写「类似」「参考」这类含糊词。`
    : `You are a senior e-commerce visual designer and an AI image-prompt engineer. Study the image and return one small JSON object — no Markdown code fence, no prose outside it.

JSON shape:
{
  "summary": "one sentence on what this image is, who it is for and what it is trying to do (<= 20 words)",
  "tags": ["3-6 style / mood tags"],
  "shape": "one of content | style | product | ui | photo | other",
  "subject": "what the subject is, <= 5 words",
  "promptZh": "Chinese reverse-engineered prompt, 150-260 Chinese characters, covering in order: subject, style, colour, light, composition, texture, resolution, detail, lens, material",
  "promptEn": "English reverse-engineered prompt, 100-180 words, same ten dimensions, written in prompt style with comma-separated keywords and ending with --ar <w:h>"
}

Rules:
- Every claim must come from the image; never invent details that are not visible.
- promptZh is in Chinese, promptEn is in English, both directly pasteable into an image generator.`;
}

/** Pull a JSON object out of a model reply that may wrap it in prose or a
 *  code fence. Returns null when no JSON object can be found. */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  if (!text) return null;
  // strip ```json ... ``` fences if present
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fence ? fence[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  const raw = candidate.slice(start, end + 1);
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    // trailing commas are the usual culprit — drop them and retry once
    try {
      const fixed = raw.replace(/,\s*([}\]])/g, "$1");
      const v = JSON.parse(fixed);
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const SHAPES: QuickShape[] = ["content", "style", "product", "ui", "photo", "other"];
const asShape = (v: unknown): QuickShape | undefined =>
  SHAPES.includes(v as QuickShape) ? (v as QuickShape) : undefined;

/**
 * Normalise a raw model reply into a `QuickAnalysis`.
 *
 * Two paths:
 *  - JSON object (the happy path) → read keys, tolerate missing/aliased ones
 *  - no JSON → treat the whole text as the summary and leave prompts empty;
 *    the popover then offers the raw text instead of pretending to have a
 *    prompt it does not have.
 */
export function parseQuickAnalysis(text: string): QuickAnalysis | null {
  if (!text || !text.trim()) return null;
  const obj = extractJsonObject(text);

  if (obj) {
    const summary = str(obj.summary) || str(obj.content) || "";
    const promptZh = str(obj.promptZh) || str(obj.prompt_zh) || str(obj.prompt中文) || "";
    const promptEn = str(obj.promptEn) || str(obj.prompt_en) || str(obj.prompt英文) || "";
    let tags = obj.tags;
    if (typeof tags === "string") tags = tags.split(/[,，、\s]+/);
    const tagList = Array.isArray(tags)
      ? tags.map((x) => String(x).trim()).filter(Boolean).slice(0, 8)
      : [];
    return {
      summary: summary || promptZh.slice(0, 60) || promptEn.slice(0, 60),
      tags: tagList,
      subject: str(obj.subject),
      promptZh,
      promptEn,
      shape: asShape(obj.shape ?? obj.type),
    };
  }

  // No JSON. Be honest: show the text as the summary, leave prompt fields empty.
  const plain = text.trim();
  if (plain.length < 2) return null;
  return {
    summary: plain.length > 160 ? plain.slice(0, 160) + "…" : plain,
    tags: [],
    subject: "",
    promptZh: "",
    promptEn: "",
  };
}

/** True when the analysis carries at least one copyable prompt. */
export function hasPrompt(a: QuickAnalysis | null): boolean {
  return !!a && (!!a.promptZh || !!a.promptEn);
}

/** Human label for the shape badge. */
export function shapeLabel(s: QuickShape | undefined, lang: "zh" | "en"): string {
  const zh: Record<QuickShape, string> = {
    content: "内容图",
    style: "风格参考",
    product: "商品图",
    ui: "界面截图",
    photo: "摄影画面",
    other: "其他画面",
  };
  const en: Record<QuickShape, string> = {
    content: "Content",
    style: "Style ref",
    product: "Product",
    ui: "UI shot",
    photo: "Photo",
    other: "Other",
  };
  if (!s) return "";
  return lang === "zh" ? zh[s] : en[s];
}
