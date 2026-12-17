/**
 * Tiny i18n layer.
 *
 * `zh` is the source of truth: its shape is the key union, and `en` is typed as
 * `typeof zh`, so forgetting a translation is a compile error rather than a
 * blank label in the UI.
 */

import { createContext, useContext } from "react";

export type Lang = "zh" | "en";

export const LANGUAGES: { id: Lang; label: string; native: string }[] = [
  { id: "zh", label: "中文", native: "简体中文" },
  { id: "en", label: "English", native: "English" },
];

const zh = {
  /* ---------------------------------------------------------------- common */
  "common.save": "保存",
  "common.cancel": "取消",
  "common.confirm": "确认",
  "common.copy": "复制",
  "common.edit": "编辑",
  "common.delete": "删除",
  "common.clear": "清除",
  "common.refresh": "刷新",
  "common.reset": "重置",
  "common.close": "关闭",
  "common.loading": "正在载入…",
  "common.none": "无",

  /* --------------------------------------------------------------- sidebar */
  "nav.home": "首页",
  "nav.history": "历史",
  "nav.tools": "AI 工具",
  "nav.settings": "设置",
  "sidebar.role": "设计师",
  "sidebar.plan": "专业版",

  /* ---------------------------------------------------------------- topbar */
  "mode.region": "区域",
  "mode.window": "窗口",
  "mode.screen": "全屏",
  "mode.scrolling": "滚动",
  "mode.scrollingSoon": "滚动截图将在后续版本提供",
  "topbar.timer": "延时",
  "topbar.delayOff": "关闭延时",
  "topbar.delaySec": "{n} 秒后截图",
  "tool.select": "选择 / 移动选区",
  "tool.rect": "矩形",
  "tool.arrow": "箭头",
  "tool.text": "文字",
  "tool.pen": "画笔",
  "tool.ellipse": "椭圆",
  "tool.highlight": "高亮",
  "tool.smart": "智能选区：点击画面中的主体",
  "topbar.undo": "撤销",
  "topbar.redo": "重做",
  "topbar.export": "导出透明 PNG",
  "topbar.copy": "复制",

  /* ---------------------------------------------------------------- editor */
  "editor.loading": "正在载入截图…",
  "editor.analyzing": "正在分析主体…",
  "editor.noSubject": "没有识别到明显主体，试试点击物体中心",
  "editor.selected": "已选中主体（覆盖 {n}% 画面）",
  "editor.done": "完成",
  "editor.doneToast": "已完成并复制到剪贴板",

  /* -------------------------------------------------------------- ai panel */
  "ai.title": "AI 助手",
  "ai.collapse": "收起",
  "ai.prompt": "你想做什么？",
  "ai.summarize": "总结这张图",
  "ai.extract": "提取文字",
  "ai.style": "生成相似风格",
  "ai.removeBg": "移除背景",
  "ai.translate": "翻译成英文",
  "ai.ask": "输入任何问题…",
  "ai.copyText": "复制文本",
  "ai.history": "历史记录",
  "ai.seeAll": "查看全部",
  "ai.noHistory": "还没有截图记录",
  "ai.needShot": "请先截图，或从历史记录中打开一张",
  "ai.ocrRunning": "正在识别文字…",
  "ai.ocrDone": "文字识别完成",
  "ai.ocrEmpty": "没有识别到文字",
  "ai.ocrEmptyBody": "未识别到文字。",
  "ai.bgRunning": "正在抠图…",
  "ai.bgDone": "背景已移除，可直接导出透明 PNG",
  "ai.bgLowContrast": "背景与主体区分度不足，建议改用「智能选区」点击主体",
  "ai.thinking": "AI 正在思考…",
  "ai.summarizing": "正在总结…",
  "ai.translating": "正在翻译…",
  "ai.analyzingStyle": "正在分析风格…",
  "ai.needKey": "请先在「设置」中填写 AI 服务的 API Key",
  "ai.needVisionModel": "当前模型不支持图片输入。请在「设置」里换成视觉模型，例如 gpt-4o、qwen-vl-max、gemini-2.0-flash。",
  "ai.noTranslatable": "未识别到可翻译的文字",
  "ai.copyDone": "已复制到剪贴板",
  "ai.analyse": "图片分析解读",
  "ai.analyseRunning": "正在分析图片…",
  "ai.styleSummary": "风格总结",
  "ai.styleRunning": "正在总结风格…",
  "ai.variants": "变体方案",
  "ai.variantsRunning": "正在构思变体…",
  "ai.palette": "画面主色",
  "ai.paletteHint": "从当前画面采样，供风格总结与变体方案参考",
  "ai.structured": "分段查看",
  "ai.rawText": "原始文本",
  "ai.copySection": "复制本段",
  "ai.eta": "预计 {eta}",
  "ai.openInGenerator": "复制提示词",

  /* ------------------------------------------------------ quick analysis */
  "quick.title": "AI 速览",
  "quick.reading": "正在看图并反推提示词…",
  "quick.content": "画面内容",
  "quick.copyPrompt": "复制提示词",
  "quick.copyAll": "复制全部",
  "quick.rerun": "重新分析",
  "quick.retry": "重试",
  "quick.needConfig": "还没配置 AI：到「设置 → AI 服务」填好 API Key，这里就会自动分析。",
  "quick.parseFail": "模型返回的格式无法解析，可以点重试。",
  "quick.toggle": "AI 速览",

  /* ---------------------------------------------------------- history view */
  "history.title": "截图历史",
  "history.sub": "共 {n} 张截图 · 自动保存在本地，最多保留 200 张",
  "history.empty": "还没有截图",
  "history.emptyHint": "回到首页，点击区域 / 窗口 / 全屏开始你的第一次截图。",
  "history.cleared": "历史记录已清空",
  "history.deleted": "已删除",

  /* ------------------------------------------------------------ tools view */
  "tools.title": "AI 工具",
  "tools.sub": "选区 / 抠图 / OCR 在本机完成；图片分析、风格总结与变体方案由你在设置里配置的视觉模型完成",
  "tools.ocrTitle": "OCR 文字识别",
  "tools.ocrDesc": "本地离线识别中英文，结果可直接复制或交给 AI 翻译。",
  "tools.ocrAction": "识别文字",
  "tools.bgTitle": "一键去背景",
  "tools.bgDesc": "自动估计背景色并从边缘向内生长，把主体留在透明画布上。",
  "tools.bgAction": "去背景",
  "tools.smartTitle": "智能选区",
  "tools.smartDesc": "在画面上点一下主体，自动沿边缘生成精确选区与透明蒙版。",
  "tools.smartAction": "开始选区",
  "tools.translateTitle": "翻译截图文字",
  "tools.translateDesc": "先 OCR 再交给 AI 翻译成英文，保留原有段落结构。",
  "tools.translateAction": "翻译",
  "tools.selectionTitle": "选区能力",
  "tools.selectionHint": "截图浮层里支持矩形、自由套索、多边形与智能选区四种方式。",
  "tools.lassoTitle": "自由套索",
  "tools.lassoDesc": "按住鼠标随手勾出任意形状，松开即成选区。",
  "tools.polygonTitle": "多边形",
  "tools.polygonDesc": "逐点单击勾勒折线轮廓，双击闭合成选区。",
  "tools.alphaTitle": "透明导出",
  "tools.alphaDesc": "任意非矩形选区都能导出带 Alpha 通道的 PNG。",
  "tools.needShot": "请先截一张图",
  "tools.smartHint": "在画面中点击主体即可生成选区",
  "tools.analyseTitle": "图片分析解读",
  "tools.analyseDesc": "看清这张图在卖什么：主体与卖点、配色版式、字体气质，再给出可改进点与变体方向。",
  "tools.analyseAction": "开始分析",
  "tools.styleTitle": "风格总结",
  "tools.styleDesc": "把一张图拆成可复用的风格规范：色值、版式、质感，外加一段可直接粘贴的提示词。",
  "tools.styleAction": "总结风格",
  "tools.variantsTitle": "变体方案",
  "tools.variantsDesc": "基于原图给出 4 个真正不同的方向：构图、配色、文案与生图提示词，逐一列出。",
  "tools.variantsAction": "生成方案",

  /* --------------------------------------------------------- settings view */
  "settings.title": "设置",
  "settings.sub": "AI 服务、选区、快捷键、语言与存储",
  "settings.saved": "设置已保存",
  "settings.aiTitle": "AI 服务",
  "settings.aiHint":
    "用于「图片分析解读 / 风格总结 / 变体方案 / 翻译 / 自由提问」。任何兼容 OpenAI Chat Completions 的服务都可以，例如智谱 BigModel、OpenAI、通义千问、Moonshot。密钥只保存在本机。",
  "settings.aiVisionHint":
    "⚠️ 模型必须支持图片输入（视觉模型），否则截图不会被读取，回答就会答非所问。可用：gpt-4o / gpt-4o-mini、qwen-vl-max、glm-4v、gemini-2.0-flash。",
  "settings.apiUrl": "API 地址",
  "settings.apiKey": "API Key",
  "settings.model": "模型",
  "settings.preset": "服务商 / 模型预设",
  "settings.presetHint": "点选后自动填好 API 地址与模型名，只需再填自己的 API Key。列出的都是支持图片输入的视觉模型。",
  "settings.presetCurrent": "当前模型（自定义）",
  "settings.presetApply": "已切换到 {name}，请确认 API Key 属于该服务商",
  "settings.keyMissing": "还没填 API Key —— 没填的话 AI 速览和三个 AI 工具都不会跑。",
  "settings.recogTitle": "识别与选区",
  "settings.recogHint": "OCR 完全在本地离线运行，不会上传你的截图。",
  "settings.ocrLang": "OCR 语言",
  "settings.ocrBoth": "简体中文 + 英文",
  "settings.ocrZh": "仅简体中文",
  "settings.ocrEn": "仅英文",
  "settings.smartTolerance": "选区容差",
  "settings.smartToleranceHint": "越大纳入的颜色范围越广，主体色彩复杂时调高。",
  "settings.smartEdge": "边缘敏感度",
  "settings.smartEdgeHint": "越高越容易把渐变判定为边界，适合主体与背景颜色接近的画面。",
  "settings.smartFeather": "边缘羽化",
  "settings.behaviorTitle": "行为",
  "settings.autoCopy": "截图后自动复制",
  "settings.shortcut": "截图快捷键",
  "settings.shortcutRecord": "点击后按下组合键",
  "settings.shortcutRecording": "请按下组合键…",
  "settings.shortcutMode": "冲突处理",
  "settings.shortcutModeAuto": "自动避让（依次尝试备选组合）",
  "settings.shortcutModeStrict": "只使用该组合（冲突时提示）",
  "settings.shortcutActive": "当前生效：{combo}",
  "settings.shortcutConflict": "该组合已被其他软件占用，建议更换或改用自动避让",
  "settings.shortcutNone": "所有候选组合都被占用，请手动指定一个",
  "settings.shortcutHint":
    "微信 / QQ / 钉钉 / Snipaste 常占用 ⌘⇧A 一类的组合。若按下没反应，说明被其他软件抢先注册了。",
  "settings.saveDir": "导出目录",
  "settings.saveDirHint": "留空则每次导出时询问",
  "settings.permTitle": "系统权限",
  "settings.permHint":
    "macOS 需要「屏幕录制」权限才能截取其他窗口。若开关已打开却仍无法截图，通常是应用更新后系统把它当成了新应用——点「打开系统设置」重新勾选一次即可。",
  "settings.permCheck": "检查权限",
  "settings.permOk": "已授权",
  "settings.permRequest": "申请授权",
  "settings.permOpen": "打开系统设置",
  "settings.permReady": "屏幕录制权限已就绪",
  "settings.permOpened": "已打开「屏幕录制」设置，请勾选 SnapSmart",
  "settings.appInfo": "应用信息",
  "settings.langTitle": "界面语言",
  "settings.langHint": "切换后立即生效，无需重启。",

  /* -------------------------------------------------------------- app shell */
  "app.emptyTitle": "开始你的第一次截图",
  "app.emptyPreparing": "正在准备截图…",
  "app.emptyHint": "选择一种方式开始，或直接按下 {combo} 唤起截图浮层。",
  "app.stageRegion": "区域截图",
  "app.stageRegionHint": "拖拽 / 套索 / 多边形 / 智能选区",
  "app.stageWindow": "窗口截图",
  "app.stageWindowHint": "从窗口列表中选择",
  "app.stageScreen": "全屏截图",
  "app.stageScreenHint": "截取当前显示器",
  "app.permWaitTitle": "等待屏幕录制授权",
  "app.permWaitBody": "系统弹窗已经弹出，请点击「允许」。授权完成后会自动继续截图，无需再点一次。",
  "app.permMissingTitle": "还没有屏幕录制权限",
  "app.permMissingBody":
    "macOS 必须授权后才能截取画面。点「立即授权」会弹出系统对话框；若没有反应，点「打开系统设置」，在「屏幕录制」里勾选 SnapSmart 后回来点「重新检测」。",
  "app.permGrantNow": "立即授权",
  "app.permRecheck": "重新检测",
  "app.permGranted": "屏幕录制权限已开启，可以开始截图了",
  "app.permStillDenied": "系统仍显示未授权，请确认设置里 SnapSmart 的开关是打开的",
  "app.permBootMissing": "尚未获得屏幕录制权限，点顶部提示条即可完成授权",
  "app.permNeeded": "首次使用需要授权：请在系统弹窗中点「允许」录制屏幕",
  "app.permResumed": "屏幕录制权限已开启，正在继续截图…",
  "app.captureFailed": "截图浮层未能显示（{reason}），已返回编辑器",
  "app.permDenied": "屏幕录制权限未开启。已在「设置 → 系统权限」中打开授权入口，开启后重试即可",
  "app.blankShot": "截图内容是纯色，可能缺少屏幕录制权限",
  "app.windowEmpty": "当前系统未返回可截取的窗口，已切换为区域截图",
  "app.scrolling": "滚动截图将在后续版本提供",
  "app.copied": "已复制到剪贴板",
  "app.exported": "已导出透明 PNG",
  "app.downloaded": "已下载 PNG",
  "app.pngFilter": "PNG 图片",

  /* ---------------------------------------------------------- window picker */
  "picker.title": "选择要截取的窗口",
  "picker.loading": "正在枚举窗口…",
  "picker.empty": "没有找到可截取的窗口",

  /* --------------------------------------------------------------- overlay */
  "ov.reading": "正在读取屏幕…",
  "ov.rect": "矩形",
  "ov.lasso": "套索",
  "ov.polygon": "多边形",
  "ov.smart": "智能选区",
  "ov.cancel": "取消",
  "ov.confirm": "确认",
  "ov.hintRect": "拖动框选，松开即进入编辑（无需二次选区）",
  "ov.hintLasso": "按住鼠标勾勒轮廓，松开即进入编辑",
  "ov.hintPolygon": "逐点单击，第二点落下即自动闭合进入编辑",
  "ov.hintSmart": "点击主体或背景，自动贴合边缘并抠出产品",
  "ov.building": "正在生成选区…",
  "ov.detecting": "正在识别主体…",
  "ov.noSubject": "未识别到主体，换个位置再试",
} as const;

export type DictKey = keyof typeof zh;

const en: Record<DictKey, string> = {
  "common.save": "Save",
  "common.cancel": "Cancel",
  "common.confirm": "Confirm",
  "common.copy": "Copy",
  "common.edit": "Edit",
  "common.delete": "Delete",
  "common.clear": "Clear",
  "common.refresh": "Refresh",
  "common.reset": "Reset",
  "common.close": "Close",
  "common.loading": "Loading…",
  "common.none": "None",

  "nav.home": "Home",
  "nav.history": "History",
  "nav.tools": "AI Tools",
  "nav.settings": "Settings",
  "sidebar.role": "Designer",
  "sidebar.plan": "Pro plan",

  "mode.region": "Region",
  "mode.window": "Window",
  "mode.screen": "Screen",
  "mode.scrolling": "Scrolling",
  "mode.scrollingSoon": "Scrolling capture is coming in a later release",
  "topbar.timer": "Timer",
  "topbar.delayOff": "No delay",
  "topbar.delaySec": "Capture in {n}s",
  "tool.select": "Select / move the crop frame",
  "tool.rect": "Rectangle",
  "tool.arrow": "Arrow",
  "tool.text": "Text",
  "tool.pen": "Pen",
  "tool.ellipse": "Ellipse",
  "tool.highlight": "Highlight",
  "tool.smart": "Smart select: click the subject",
  "topbar.undo": "Undo",
  "topbar.redo": "Redo",
  "topbar.export": "Export transparent PNG",
  "topbar.copy": "Copy",

  "editor.loading": "Loading screenshot…",
  "editor.analyzing": "Analysing the subject…",
  "editor.noSubject": "No clear subject found — try clicking nearer the centre",
  "editor.selected": "Subject selected ({n}% of the frame)",
  "editor.done": "Done",
  "editor.doneToast": "Saved and copied to the clipboard",

  "ai.title": "AI Assistant",
  "ai.collapse": "Collapse",
  "ai.prompt": "What would you like to do?",
  "ai.summarize": "Summarise this image",
  "ai.extract": "Extract text",
  "ai.style": "Generate a similar style",
  "ai.removeBg": "Remove background",
  "ai.translate": "Translate to English",
  "ai.ask": "Ask anything…",
  "ai.copyText": "Copy text",
  "ai.history": "History",
  "ai.seeAll": "See all",
  "ai.noHistory": "No screenshots yet",
  "ai.needShot": "Take a screenshot first, or open one from History",
  "ai.ocrRunning": "Reading text…",
  "ai.ocrDone": "Text extracted",
  "ai.ocrEmpty": "No text found",
  "ai.ocrEmptyBody": "No text was recognised.",
  "ai.bgRunning": "Removing background…",
  "ai.bgDone": "Background removed — export a transparent PNG",
  "ai.bgLowContrast": "Subject and background are too similar — try Smart select instead",
  "ai.thinking": "Thinking…",
  "ai.summarizing": "Summarising…",
  "ai.translating": "Translating…",
  "ai.analyzingStyle": "Analysing the style…",
  "ai.needKey": "Add an API key under Settings first",
  "ai.needVisionModel": "This model cannot take images. Switch to a vision model in Settings, e.g. gpt-4o, qwen-vl-max or gemini-2.0-flash.",
  "ai.noTranslatable": "No translatable text found",
  "ai.copyDone": "Copied to the clipboard",
  "ai.analyse": "Image analysis",
  "ai.analyseRunning": "Analysing the image…",
  "ai.styleSummary": "Style summary",
  "ai.styleRunning": "Summarising the style…",
  "ai.variants": "Variant directions",
  "ai.variantsRunning": "Sketching variants…",
  "ai.palette": "Palette",
  "ai.paletteHint": "Sampled from the current shot; feeds style summary and variants",
  "ai.structured": "Sections",
  "ai.rawText": "Raw text",
  "ai.copySection": "Copy section",
  "ai.eta": "about {eta}",
  "ai.openInGenerator": "Copy prompt",

  "quick.title": "AI quick read",
  "quick.reading": "Reading the shot and rewriting it as a prompt…",
  "quick.content": "What is in the shot",
  "quick.copyPrompt": "Copy prompt",
  "quick.copyAll": "Copy both",
  "quick.rerun": "Re-run",
  "quick.retry": "Retry",
  "quick.needConfig": "AI is not configured yet — add an API key in Settings → AI service and this runs automatically.",
  "quick.parseFail": "The model reply could not be parsed — try again.",
  "quick.toggle": "AI quick read",

  "history.title": "History",
  "history.sub": "{n} screenshots · stored locally, up to 200 kept",
  "history.empty": "No screenshots yet",
  "history.emptyHint": "Go back to Home and pick Region, Window or Screen to take your first one.",
  "history.cleared": "History cleared",
  "history.deleted": "Deleted",

  "tools.title": "AI Tools",
  "tools.sub": "Selection, background removal and OCR run on this machine; image analysis, style summary and variants use the vision model configured in Settings",
  "tools.ocrTitle": "OCR text recognition",
  "tools.ocrDesc": "Offline recognition for Chinese and English, ready to copy or translate.",
  "tools.ocrAction": "Extract text",
  "tools.bgTitle": "Remove background",
  "tools.bgDesc": "Estimates the background colour and grows inwards, leaving the subject on transparency.",
  "tools.bgAction": "Remove",
  "tools.smartTitle": "Smart select",
  "tools.smartDesc": "Click the subject and get a precise edge-following selection and alpha mask.",
  "tools.smartAction": "Start selecting",
  "tools.translateTitle": "Translate text",
  "tools.translateDesc": "OCR first, then AI translation to English, keeping the original structure.",
  "tools.translateAction": "Translate",
  "tools.selectionTitle": "Selection modes",
  "tools.selectionHint": "The capture overlay offers rectangle, freehand lasso, polygon and smart select.",
  "tools.lassoTitle": "Freehand lasso",
  "tools.lassoDesc": "Drag any outline by hand and release to close the selection.",
  "tools.polygonTitle": "Polygon",
  "tools.polygonDesc": "Click point by point, then double-click to close the shape.",
  "tools.alphaTitle": "Transparent export",
  "tools.alphaDesc": "Any non-rectangular selection exports as a PNG with a real alpha channel.",
  "tools.needShot": "Take a screenshot first",
  "tools.smartHint": "Click the subject in the canvas to build a selection",
  "tools.analyseTitle": "Image analysis",
  "tools.analyseDesc": "Read what the shot sells: subject and selling point, palette, layout, typography — plus improvements and variant directions.",
  "tools.analyseAction": "Analyse",
  "tools.styleTitle": "Style summary",
  "tools.styleDesc": "Break an image into a reusable style spec — colours, layout, texture and a paste-ready prompt.",
  "tools.styleAction": "Summarise",
  "tools.variantsTitle": "Variant directions",
  "tools.variantsDesc": "Four genuinely different directions from the original: composition, palette, copy and image prompts.",
  "tools.variantsAction": "Generate",

  "settings.title": "Settings",
  "settings.sub": "AI service, selection, shortcut, language and storage",
  "settings.saved": "Settings saved",
  "settings.aiTitle": "AI service",
  "settings.aiHint":
    "Powers image analysis, style summary, variant directions, translation and free-form questions. Any OpenAI-compatible Chat Completions endpoint works — Zhipu BigModel, OpenAI, Qwen, Moonshot. The key stays on this machine.",
  "settings.aiVisionHint":
    "⚠️ The model must accept images (a vision model). A text-only model never sees the screenshot and answers off-topic. Try gpt-4o / gpt-4o-mini, qwen-vl-max, glm-4v or gemini-2.0-flash.",
  "settings.apiUrl": "API base URL",
  "settings.apiKey": "API key",
  "settings.model": "Model",
  "settings.preset": "Provider / model preset",
  "settings.presetHint": "Pick one to fill in the API base URL and model name — you only add your own API key. Every entry accepts images (vision).",
  "settings.presetCurrent": "Custom (current)",
  "settings.presetApply": "Switched to {name} — make sure the API key belongs to that provider",
  "settings.keyMissing": "No API key yet — without one the quick read and the three AI tools stay idle.",
  "settings.recogTitle": "Recognition & selection",
  "settings.recogHint": "OCR runs fully offline and never uploads your screenshot.",
  "settings.ocrLang": "OCR language",
  "settings.ocrBoth": "Simplified Chinese + English",
  "settings.ocrZh": "Simplified Chinese only",
  "settings.ocrEn": "English only",
  "settings.smartTolerance": "Selection tolerance",
  "settings.smartToleranceHint": "Higher pulls in a wider colour range — raise it for busy subjects.",
  "settings.smartEdge": "Edge sensitivity",
  "settings.smartEdgeHint": "Higher treats more gradients as boundaries — useful when subject and background are close in colour.",
  "settings.smartFeather": "Edge feather",
  "settings.behaviorTitle": "Behaviour",
  "settings.autoCopy": "Copy after capture",
  "settings.shortcut": "Capture shortcut",
  "settings.shortcutRecord": "Click, then press a key combination",
  "settings.shortcutRecording": "Press a key combination…",
  "settings.shortcutMode": "On conflict",
  "settings.shortcutModeAuto": "Fall back to the next free combo",
  "settings.shortcutModeStrict": "Use this combo only (warn on conflict)",
  "settings.shortcutActive": "Active: {combo}",
  "settings.shortcutConflict": "Another app already owns this combo — pick another or switch to auto",
  "settings.shortcutNone": "Every candidate combo is taken — set one manually",
  "settings.shortcutHint":
    "WeChat, QQ, DingTalk and Snipaste commonly grab ⌘⇧A-style combos. If pressing it does nothing, another app registered it first.",
  "settings.saveDir": "Export folder",
  "settings.saveDirHint": "Leave empty to ask on every export",
  "settings.permTitle": "System permission",
  "settings.permHint":
    "macOS needs Screen Recording permission to capture other windows. If the switch is already on but capture still fails, the system likely treats the updated build as a new app — click Open System Settings and tick SnapSmart again.",
  "settings.permCheck": "Check permission",
  "settings.permOk": "Granted",
  "settings.permRequest": "Request access",
  "settings.permOpen": "Open System Settings",
  "settings.permReady": "Screen Recording is ready",
  "settings.permOpened": "Opened Screen Recording settings — tick SnapSmart",
  "settings.appInfo": "App info",
  "settings.langTitle": "Interface language",
  "settings.langHint": "Applies immediately, no restart needed.",

  "app.emptyTitle": "Take your first screenshot",
  "app.emptyPreparing": "Getting ready…",
  "app.emptyHint": "Pick a mode below, or press {combo} to bring up the capture overlay.",
  "app.stageRegion": "Region",
  "app.stageRegionHint": "Rectangle / lasso / polygon / smart select",
  "app.stageWindow": "Window",
  "app.stageWindowHint": "Choose from the window list",
  "app.stageScreen": "Full screen",
  "app.stageScreenHint": "Capture the current display",
  "app.permWaitTitle": "Waiting for Screen Recording access",
  "app.permWaitBody": "The system dialog is open — click Allow. The capture resumes automatically, no second click needed.",
  "app.permMissingTitle": "Screen Recording permission is missing",
  "app.permMissingBody":
    "macOS must grant this before anything can be captured. Request access raises the system dialog; if nothing appears, open System Settings, tick SnapSmart under Screen Recording, then come back and re-check.",
  "app.permGrantNow": "Request access",
  "app.permRecheck": "Check again",
  "app.permGranted": "Screen Recording is on — you can capture now",
  "app.permStillDenied": "Still unauthorised — make sure the SnapSmart switch is on in Settings",
  "app.permBootMissing": "Screen Recording is not granted yet — use the banner at the top",
  "app.permNeeded": "First run needs permission: click Allow in the system dialog",
  "app.permResumed": "Screen Recording granted — continuing the capture…",
  "app.captureFailed": "The capture overlay failed to appear ({reason}); back to the editor",
  "app.permDenied": "Screen Recording is off. The authorisation entry is open under Settings → System permission",
  "app.blankShot": "The capture is a flat colour — screen recording permission may be missing",
  "app.windowEmpty": "The system returned no capturable windows — switched to region capture",
  "app.scrolling": "Scrolling capture is coming in a later release",
  "app.copied": "Copied to the clipboard",
  "app.exported": "Transparent PNG exported",
  "app.downloaded": "PNG downloaded",
  "app.pngFilter": "PNG image",

  "picker.title": "Choose a window to capture",
  "picker.loading": "Listing windows…",
  "picker.empty": "No capturable window found",

  "ov.reading": "Reading the screen…",
  "ov.rect": "Rectangle",
  "ov.lasso": "Lasso",
  "ov.polygon": "Polygon",
  "ov.smart": "Smart select",
  "ov.cancel": "Cancel",
  "ov.confirm": "Confirm",
  "ov.hintRect": "Drag to select — release goes straight to the editor",
  "ov.hintLasso": "Trace the outline — release goes straight to the editor",
  "ov.hintPolygon": "Click point by point — the second point closes and opens the editor",
  "ov.hintSmart": "Click the subject or the backdrop — the product is cut out automatically",
  "ov.building": "Building the selection…",
  "ov.detecting": "Detecting the subject…",
  "ov.noSubject": "No subject found — try another spot",
};

const dicts: Record<Lang, Record<DictKey, string>> = { zh, en };

export type T = (key: DictKey, vars?: Record<string, string | number>) => string;

export function makeT(lang: Lang): T {
  const table = dicts[lang] ?? zh;
  return (key, vars) => {
    let s = table[key] ?? zh[key] ?? key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        s = s.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
      }
    }
    return s;
  };
}

export const I18nContext = createContext<{ lang: Lang; t: T }>({
  lang: "zh",
  t: makeT("zh"),
});

export function useT(): T {
  return useContext(I18nContext).t;
}

export function useLang(): Lang {
  return useContext(I18nContext).lang;
}

/* ------------------------------------------------------------------ storage */

const LS_KEY = "snapsmart.lang";

export function readStoredLang(): Lang {
  try {
    const v = localStorage.getItem(LS_KEY);
    return v === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
}

export function storeLang(lang: Lang) {
  try {
    localStorage.setItem(LS_KEY, lang);
  } catch {
    /* private mode */
  }
}

/* ------------------------------------------------------------- formatting */

/** True on macOS — used to decide between ⌘⇧A and Ctrl+Shift+A rendering. */
export const IS_MAC: boolean =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** "CommandOrControl+Shift+A" -> "⌘⇧A" on macOS, "Ctrl+Shift+A" elsewhere. */
export function formatShortcut(combo: string, mac = true): string {
  if (!combo) return "—";
  const parts = combo.split("+");
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  // Tauri normalises accelerators, so the same combo can come back as
  // "CommandOrControl+Shift+A", "CmdOrCtrl+Shift+A" or "Cmd+Shift+A"
  // depending on where it was read from. All three must render the same.
  const map: Record<string, string> = mac
    ? {
        CommandOrControl: "⌘",
        CmdOrCtrl: "⌘",
        Command: "⌘",
        Cmd: "⌘",
        Control: "⌃",
        Ctrl: "⌃",
        Alt: "⌥",
        Option: "⌥",
        Shift: "⇧",
        Super: "⌘",
      }
    : {
        CommandOrControl: "Ctrl",
        CmdOrCtrl: "Ctrl",
        Command: "Ctrl",
        Cmd: "Ctrl",
        Control: "Ctrl",
        Ctrl: "Ctrl",
        Alt: "Alt",
        Option: "Alt",
        Shift: "Shift",
        Super: "Win",
      };
  const out = mods.map((m) => map[m] ?? m);
  const sep = mac ? "" : "+";
  return [...out, key].join(sep);
}

/** Build a Tauri shortcut string from a keydown event. */
export function shortcutFromEvent(e: KeyboardEvent): string | null {
  const mods: string[] = [];
  if (e.metaKey || e.ctrlKey) mods.push("CommandOrControl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");

  const k = e.key;
  if (["Meta", "Control", "Alt", "Shift", "CapsLock"].includes(k)) return null;
  if (!mods.length) return null; // a bare letter would swallow normal typing

  let key = "";
  if (k.length === 1) key = k.toUpperCase();
  else if (/^F\d{1,2}$/.test(k)) key = k;
  else {
    const named: Record<string, string> = {
      " ": "Space",
      ArrowUp: "Up",
      ArrowDown: "Down",
      ArrowLeft: "Left",
      ArrowRight: "Right",
      Escape: "Escape",
      Enter: "Enter",
      Tab: "Tab",
      Backspace: "Backspace",
      Delete: "Delete",
      Home: "Home",
      End: "End",
      PageUp: "PageUp",
      PageDown: "PageDown",
    };
    key = named[k] ?? "";
  }
  if (!key) return null;
  return [...mods, key].join("+");
}
