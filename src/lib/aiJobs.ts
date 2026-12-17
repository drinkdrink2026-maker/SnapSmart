/**
 * Prompt library for the three design-facing AI jobs:
 *
 *   1. analyse  — read an image the way a designer would (subject, colour,
 *                 typography, composition, what it is trying to sell)
 *   2. style    — extract a reusable *style summary* (design tokens + a ready
 *                 prompt) that can be pasted into a generator or brief
 *   3. variants — propose concrete variant directions (not three remixes of
 *                 the same idea), each with layout, palette and copy
 *
 * Kept free of React / Tauri imports so `scripts/_smoke.ts` can exercise the
 * few pure helpers (palette extraction, section parsing) in Node.
 */

export type AiJob = "analyse" | "style" | "variants";

/** Language of the *reply* — the user reads it, so it follows the UI language. */
export type ReplyLang = "zh" | "en";

const ROLE = {
  zh: "你是一名资深电商视觉设计师兼美术指导，服务和品牌、电商运营打交道多年：看一张图能一眼说出它的卖点、受众、配色和版式手法，也能把「感觉」翻译成可执行的设计语言。",
  en: "You are a senior e-commerce visual designer and art director. Looking at one image you can name its selling point, audience, palette and layout technique — and translate a vibe into actionable design language.",
} as const;

const RULES = {
  zh: [
    "只描述图片里实际看得见的东西；尺寸、色值等不确定时宁可不写，也不要编。",
    "不要复述提示词，不要客套话（「好的」「以下是…」）。直接给结论。",
    "用简体中文回答，专业但不堆术语；必要处保留英文设计术语（如 CTA、Hero、Figma-style）。",
    "输出用 Markdown 小标题或短列表，方便直接复制进需求单。",
  ].join("\n"),
  en: [
    "Describe only what is actually visible; when unsure about a value (hex, px), omit it rather than invent it.",
    "Never restate the prompt or add pleasantries. Go straight to the answer.",
    "Reply in English, professional but not jargon-heavy.",
    "Use Markdown headings or short lists so the result can be pasted into a brief.",
  ].join("\n"),
} as const;

export interface JobSpec {
  /** Sent as the `system` message. */
  system: string;
  /** Sent as the `user` text part, before the image. */
  instruction: string;
  /** Short label used for the output card. */
  label: { zh: string; en: string };
  /** Approximate wall-clock expectation shown while thinking. */
  eta: { zh: string; en: string };
}

const SPEC: Record<AiJob, { zh: JobSpec; en: JobSpec }> = {
  analyse: {
    zh: {
      system: `${ROLE.zh}\n\n任务：图片分析解读。\n${RULES.zh}`,
      instruction: `请分析这张图片。按下面的小标题逐项回答，每项 1–3 句，不要展开成小作文：

## 一句话结论
它是什么、给谁看的、要达成什么目的。

## 主体与卖点
画面主体是什么；如果它是商品图，提炼 2–3 个最突出的卖点，并说明画面是靠什么（构图 / 光影 / 文案）把卖点表达出来的。

## 视觉拆解
- 配色：主色、辅色、点缀色（能判断就给近似色值，不能就描述色相与明度）
- 版式：构图方式（居中 / 三分 / 对角线 / 环绕等）、图文比例、信息层级
- 字体气质：粗细、衬线/无衬线、字号对比
- 情绪与风格标签：3–5 个

## 可改进的地方
如果这是电商主图或社媒素材，指出 1–3 个可以立刻优化的点。

## 适合的变体方向
给出 2–3 个不同方向的变体思路，每个一句话。`,
      label: { zh: "图片分析解读", en: "Image analysis" },
      eta: { zh: "约 10–30 秒", en: "~10–30s" },
    },
    en: {
      system: `${ROLE.en}\n\nTask: analyse and interpret an image.\n${RULES.en}`,
      instruction: `Analyse this image. Answer under these headings, 1–3 sentences each — do not write an essay:

## One-line verdict
What it is, who it is for, what it is trying to achieve.

## Subject and selling point
What the main subject is; if it is a product shot, pull out 2–3 strongest selling points and how the image (composition / light / copy) expresses them.

## Visual breakdown
- Palette: primary, secondary, accent (approximate hex if you can, otherwise describe hue and lightness)
- Layout: composition (centred / rule of thirds / diagonal / framed), image-text ratio, hierarchy
- Typography: weight, serif/sans, size contrast
- Mood and style tags: 3–5

## What could improve
If this is an e-commerce hero image or social asset, name 1–3 things that could be improved right now.

## Variant directions
Give 2–3 distinct variant ideas, one line each.`,
      label: { zh: "图片分析解读", en: "Image analysis" },
      eta: { zh: "约 10–30 秒", en: "~10–30s" },
    },
  },
  style: {
    zh: {
      system: `${ROLE.zh}\n\n任务：风格总结。你要把一张图拆成可复用的「风格规范」，别人只看你的总结不看原图也能复刻出同一种味道。\n${RULES.zh}`,
      instruction: `请总结这张图片的风格，写成可以直接放进设计需求单的规范：

## 风格关键词
5–8 个，用顿号分隔。

## 风格定位
一句话说清它属于哪种视觉流派（如极简棚拍 / 日系杂志 / 高饱和促销 / 复古胶片 / 科技蓝渐变…）。

## 色彩规范
- 主色、辅色、点缀色，尽量给出近似十六进制色值
- 背景色与主体的明度对比关系
- 整体饱和度倾向（高饱和 / 中 / 低）

## 版式与构图
- 主体位置与占比、留白比例
- 视觉动线：视线先落在哪、再落到哪
- 图文层级与对齐方式

## 字体与装饰
- 字体风格（粗细、衬线/无衬线、是否倾斜）
- 阴影 / 圆角 / 描边 / 光效 / 纹理等装饰手法

## 质感与光线
拍摄或渲染的质感（棚拍、自然光、3D、插画…）与光源方向、软硬。

## 可复用提示词
一段 80–150 字的中文提示词，直接描述「同样的风格、不同的内容」，可粘贴进生图工具。

## 不要做什么
2–3 条容易跑偏的做法（例如「不要用高饱和红」「不要加投影」）。`,
      label: { zh: "风格总结", en: "Style summary" },
      eta: { zh: "约 10–30 秒", en: "~10–30s" },
    },
    en: {
      system: `${ROLE.en}\n\nTask: style summary. Break an image into a reusable style spec so someone who never saw it can reproduce the same feel.\n${RULES.en}`,
      instruction: `Summarise the style of this image as a spec that could go straight into a design brief:

## Style keywords
5–8, comma-separated.

## Style position
One sentence naming the visual genre (e.g. minimal studio / Japanese magazine / high-saturation promo / retro film / tech blue gradient…).

## Colour spec
- Primary, secondary, accent — approximate hex values when possible
- Lightness contrast between background and subject
- Overall saturation tendency (high / medium / low)

## Layout and composition
- Subject position and share of the frame; whitespace ratio
- Visual path: where the eye lands first, then next
- Image-text hierarchy and alignment

## Typography and decoration
- Type style (weight, serif/sans, italic or not)
- Shadows / radii / strokes / glow / texture

## Texture and light
Photography or render quality (studio, natural, 3D, illustration…), light direction and hardness.

## Reusable prompt
An 80–150 word English prompt describing "the same style, different content" that can be pasted into an image generator.

## What to avoid
2–3 easy ways to go off-style (e.g. "no saturated red", "no drop shadow").`,
      label: { zh: "风格总结", en: "Style summary" },
      eta: { zh: "约 10–30 秒", en: "~10–30s" },
    },
  },
  variants: {
    zh: {
      system: `${ROLE.zh}\n\n任务：变体方案。你要在保持「同一活动/同一商品」的前提下，给出真正不同的方向，而不是把同一版面换颜色。\n${RULES.zh}`,
      instruction: `基于这张图片，给出 4 个可以直接落地的变体方案。要求：

- 4 个方案必须彼此不同：至少在构图、配色、文案角度、质感中有两项不一样。
- 每个方案按下面的结构写，简洁直接，不要客套：

### 方案 1：<名字>
- 一句话定位：这个变体想打动谁、想强化什么
- 画面改动：构图 / 主体 / 背景怎么改（具体到位置或比例）
- 配色：主色 + 辅色 + 点缀色（近似色值或色相）
- 文案：主标题 + 副标题（各一行，可直接用）
- 适用场景：主图 / 详情页 / 社媒 / 直播间贴片…
- 生图提示词：一段可直接使用的提示词

（方案 2–4 同样结构）

最后加一节：

## 取舍建议
说明哪一个最稳、哪一个最有记忆点，以及为什么。`,
      label: { zh: "变体方案", en: "Variant directions" },
      eta: { zh: "约 15–40 秒", en: "~15–40s" },
    },
    en: {
      system: `${ROLE.en}\n\nTask: variant directions. Keep the same campaign / product but give genuinely different directions — not the same layout recoloured.\n${RULES.en}`,
      instruction: `Based on this image, give 4 actionable variant directions. Requirements:

- The 4 directions must differ from each other in at least two of: composition, palette, copy angle, texture.
- Follow this structure for each, concise and direct, no pleasantries:

### Variant 1: <name>
- Positioning: who this variant speaks to, what it amplifies
- Visual changes: composition / subject / background (be specific about position or ratio)
- Palette: primary + secondary + accent (hex or hue)
- Copy: headline + subline (one line each, ready to use)
- Best for: hero image / detail page / social / livestream…
- Image prompt: a ready-to-use prompt

(repeat for variants 2–4)

Finish with:

## Trade-offs
Say which is safest, which is most memorable, and why.`,
      label: { zh: "变体方案", en: "Variant directions" },
      eta: { zh: "约 15–40 秒", en: "~15–40s" },
    },
  },
};

export function jobSpec(job: AiJob, lang: ReplyLang): JobSpec {
  return SPEC[job][lang];
}

/** All jobs in the order they should appear in the panel. */
export const AI_JOBS: AiJob[] = ["analyse", "style", "variants"];

/* ------------------------------------------------------------------ parsing */

/**
 * Split a Markdown-ish reply into `## ` sections.
 *
 * Models are inconsistent about heading levels (`## ` vs `### ` vs bold), but
 * in practice the `##` form is what our prompts ask for. Anything before the
 * first heading becomes a section with an empty title ("lead").
 */
export function splitSections(text: string): { title: string; body: string }[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: { title: string; body: string[] }[] = [{ title: "", body: [] }];
  for (const line of lines) {
    const m = /^#{2,3}\s+(.*)$/.exec(line.trim());
    if (m) {
      out.push({ title: m[1].trim(), body: [] });
    } else {
      out[out.length - 1].body.push(line);
    }
  }
  return out
    .map((s) => ({ title: s.title, body: s.body.join("\n").trim() }))
    .filter((s) => s.title || s.body);
}

/** True when the reply is worth showing as structured cards rather than raw text. */
export function looksStructured(text: string): boolean {
  return splitSections(text).filter((s) => s.title).length >= 2;
}

/* ----------------------------------------------------------------- palette */

export interface Swatch {
  hex: string;
  /** share of sampled pixels, 0..1 */
  share: number;
}

/**
 * Extract the dominant colours from an RGBA buffer, for the "colour spec" card.
 *
 * Buckets pixels in a 4-bit-per-channel cube (4096 buckets, cheap and stable),
 * ignores near-white / near-black pixels (they dominate product shots and
 * would bury the actual palette), then merges adjacent buckets so a shade gets
 * reported once. Output is at most `max` swatches, most frequent first.
 *
 * Pure on purpose — no canvas — so it can be unit-tested in Node.
 */
export function extractPalette(rgba: Uint8ClampedArray | Uint8Array, max = 5): Swatch[] {
  const B = 16; // 4 bits per channel
  const counts = new Uint32Array(B * B * B);
  let total = 0;

  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a < 128) continue;
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    // skip near-white and near-black — they are background/ink, not palette
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mn > 238 || mx < 24) continue;
    // skip near-grey text pixels? no — greys are legitimate in a brand palette
    const key = ((r >> 4) * B + (g >> 4)) * B + (b >> 4);
    counts[key]++;
    total++;
  }
  if (!total) return [];

  const items: { key: number; n: number }[] = [];
  for (let k = 0; k < counts.length; k++) if (counts[k]) items.push({ key: k, n: counts[k] });
  items.sort((a, b) => b.n - a.n);

  // greedy merge: a bucket that is a neighbour of an already-accepted one
  // (any channel within 1 step) is folded into it
  const accepted: { key: number; n: number }[] = [];
  for (const it of items) {
    const r = Math.floor(it.key / (B * B)), g = Math.floor((it.key / B) % B), b = it.key % B;
    let merged = false;
    for (const acc of accepted) {
      const ar = Math.floor(acc.key / (B * B)), ag = Math.floor((acc.key / B) % B), ab = acc.key % B;
      if (Math.abs(ar - r) <= 1 && Math.abs(ag - g) <= 1 && Math.abs(ab - b) <= 1) {
        acc.n += it.n;
        merged = true;
        break;
      }
    }
    if (!merged) accepted.push({ key: it.key, n: it.n });
    if (accepted.length >= max && !merged) break;
  }

  accepted.sort((a, b) => b.n - a.n);
  return accepted.slice(0, max).map((acc) => {
    const r = Math.floor(acc.key / (B * B)), g = Math.floor((acc.key / B) % B), b = acc.key % B;
    // use the bucket centre, slightly offset so the hex is not stuck on 0x00/0xF0
    const cr = r * 16 + 8, cg = g * 16 + 8, cb = b * 16 + 8;
    const hex = "#" + [cr, cg, cb].map((v) => v.toString(16).padStart(2, "0")).join("");
    return { hex, share: acc.n / total };
  });
}
