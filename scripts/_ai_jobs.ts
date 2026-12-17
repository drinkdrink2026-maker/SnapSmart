import {
  AI_JOBS,
  extractPalette,
  jobSpec,
  looksStructured,
  splitSections,
} from "../src/lib/aiJobs";
import {
  extractJsonObject,
  hasPrompt,
  parseQuickAnalysis,
  quickAnalysisInstruction,
  shapeLabel,
} from "../src/lib/quickAnalyse";

let pass = 0;
let fail = 0;

function ok(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}${detail ? "  " + detail : ""}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}${detail ? "  " + detail : ""}`);
  }
}

/* ------------------------------------------------------------- job specs */
for (const job of AI_JOBS) {
  for (const lang of ["zh", "en"] as const) {
    const spec = jobSpec(job, lang);
    ok(
      `spec ${job}/${lang} has system + instruction`,
      spec.system.length > 20 && spec.instruction.length > 40
    );
    ok(`spec ${job}/${lang} leaves room for the user query`, !spec.instruction.includes("{{"));
  }
}
ok("three jobs in fixed order", AI_JOBS.join(",") === "analyse,style,variants");

/* --------------------------------------------------------------- palette */
// flat red canvas → one swatch, share 1
{
  const rgba = new Uint8ClampedArray(100 * 4);
  for (let i = 0; i < 100; i++) {
    rgba[i * 4] = 200;
    rgba[i * 4 + 1] = 30;
    rgba[i * 4 + 2] = 40;
    rgba[i * 4 + 3] = 255;
  }
  const p = extractPalette(rgba, 5);
  ok("flat colour yields one swatch", p.length === 1, JSON.stringify(p));
  ok("share is 1", Math.abs(p[0].share - 1) < 1e-6, p[0].share.toString());
  ok("hex looks like #c81c28-ish", /^#[0-9a-f]{6}$/.test(p[0].hex), p[0].hex);
}

// white background must not dominate the palette
{
  // 90% pure white, 10% vivid orange
  const n = 1000;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const white = i < 900;
    rgba[i * 4] = white ? 255 : 250;
    rgba[i * 4 + 1] = white ? 255 : 120;
    rgba[i * 4 + 2] = white ? 255 : 20;
    rgba[i * 4 + 3] = 255;
  }
  const p = extractPalette(rgba, 5);
  ok("near-white is filtered out", p.length === 1 && p[0].hex !== "#f8f8f8", JSON.stringify(p));
  // the bucket centre sits at 8..248, so vivid orange lands around #f87818
  const r = parseInt(p[0].hex.slice(1, 3), 16);
  ok("remaining colour is the orange", r > 200, p[0].hex);
}

// transparent pixels ignored
{
  const rgba = new Uint8ClampedArray(50 * 4);
  for (let i = 0; i < 50; i++) {
    rgba[i * 4] = 10;
    rgba[i * 4 + 1] = 120;
    rgba[i * 4 + 2] = 200;
    rgba[i * 4 + 3] = 0; // fully transparent
  }
  ok("fully transparent image → no swatches", extractPalette(rgba, 5).length === 0);
}

// two-tone image gives two swatches, most frequent first
{
  const n = 200;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const a = i < 150;
    rgba[i * 4] = a ? 40 : 250;
    rgba[i * 4 + 1] = a ? 80 : 200;
    rgba[i * 4 + 2] = a ? 160 : 60;
    rgba[i * 4 + 3] = 255;
  }
  const p = extractPalette(rgba, 5);
  ok("two-tone yields two swatches", p.length === 2, JSON.stringify(p));
  ok("most frequent first", p[0].share > p[1].share && Math.abs(p[0].share - 0.75) < 0.01);
}

// max respected
{
  const n = 5000;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    // spread hues across the cube so buckets are far apart
    const k = i % 50;
    rgba[i * 4] = (k * 37) % 200 + 30;
    rgba[i * 4 + 1] = (k * 71) % 200 + 30;
    rgba[i * 4 + 2] = (k * 13) % 200 + 30;
    rgba[i * 4 + 3] = 255;
  }
  ok("max caps the output", extractPalette(rgba, 3).length <= 3);
}

/* -------------------------------------------------------------- sections */
{
  const text = `intro line\n\n## 一句话结论\n它是一张电商主图。\n\n## 视觉拆解\n- 配色：蓝白\n- 版式：居中\n\n## 可改进的地方\n字号再大一点。`;
  const secs = splitSections(text);
  ok("lead + 3 sections", secs.length === 4, secs.map((s) => s.title || "lead").join(" | "));
  ok("lead keeps intro", secs[0].body === "intro line", JSON.stringify(secs[0]));
  ok("section body is trimmed", secs[1].body === "它是一张电商主图。");
  ok("list body survives newlines", secs[2].body.includes("\n- 版式"));
  ok("structured reply detected", looksStructured(text));
}

{
  const plain = "这是一段普通回答，没有小标题。";
  const secs = splitSections(plain);
  ok("plain reply is one body", secs.length === 1 && secs[0].title === "" && secs[0].body === plain);
  ok("plain reply not structured", !looksStructured(plain));
}

{
  // model used ### for the sub-headers, and one heading with a trailing colon
  const text = `### 方案 1：清晨\n- 构图：左重右轻\n### 方案 2：夜色\n- 构图：居中`;
  const secs = splitSections(text);
  ok("### headings are honoured", secs.length === 2 && secs[0].title.startsWith("方案 1"), JSON.stringify(secs.map((s) => s.title)));
}

/* -------------------------------------------------------- quick analysis */
{
  const zh = quickAnalysisInstruction("zh");
  const en = quickAnalysisInstruction("en");
  ok("zh instruction names every dimension", ["主体", "风格", "色彩", "光影", "构图", "质感", "分辨率", "细节", "镜头", "材质"].every((d) => zh.includes(d)), zh.slice(0, 60));
  ok("en instruction names every dimension", ["subject", "style", "colour", "light", "composition", "texture", "resolution", "detail", "lens", "material"].every((d) => en.includes(d)), en.slice(0, 60));
  ok("both prompts requested", /promptZh/.test(en) && /promptEn/.test(en) && /promptZh/.test(zh));
  ok("shape labels are localised", shapeLabel("product", "zh") === "商品图" && shapeLabel("product", "en") === "Product", shapeLabel("product", "zh"));
}

{
  const raw = '```json\n{"summary":"一张蓝白配色的电商主图","tags":["蓝白","极简","主图"],"shape":"content","subject":"白色保温杯","promptZh":"主体：白色保温杯，风格：极简商业摄影……","promptEn":"white insulated bottle, minimal commercial photography, ..."}\n```';
  const j = extractJsonObject(raw);
  ok("json fence is stripped", !!j && (j as any).summary === "一张蓝白配色的电商主图", JSON.stringify(j));
  const a = parseQuickAnalysis(raw);
  ok("analysis parsed from fenced json", !!a && a.subject === "白色保温杯", a ? a.subject : "null");
  ok("tags captured", !!a && a.tags.length === 3, a ? a.tags.join(",") : "");
  ok("shape captured", !!a && a.shape === "content");
  ok("bilingual prompts captured", !!a && a.promptZh.includes("保温杯") && a.promptEn.includes("bottle"));
  ok("hasPrompt true when both present", hasPrompt(a));
}

{
  const trailing = '{"summary":"s","tags":["a"],"subject":"b","promptZh":"中文","promptEn":"english",}';
  ok("trailing comma tolerated", !!extractJsonObject(trailing));
  const a = parseQuickAnalysis(trailing);
  ok("trailing comma parses", !!a && a.summary === "s", a ? a.summary : "null");
}

{
  const aliases = '{"summary":"s","tags":["a"],"type":"ui","subject":"b","prompt_zh":"中文提示","prompt_en":"english prompt"}';
  const a = parseQuickAnalysis(aliases);
  ok("alias fields accepted", !!a && a.promptZh === "中文提示" && a.promptEn === "english prompt", a ? `${a.promptZh}|${a.promptEn}` : "null");
  ok("alias shape accepted", !!a && a.shape === "ui", a ? a.shape : "none");
}

{
  const plain = "这是一段没有 JSON 的普通回答，模型跑偏了。";
  ok("plain text yields no json", extractJsonObject(plain) === null);
  const a = parseQuickAnalysis(plain);
  ok("plain text falls back honestly", !!a && a.promptZh === "" && a.promptEn === "" && a.summary.length > 0, a ? a.summary : "null");
  ok("hasPrompt false on fallback", !hasPrompt(a));
}

{
  const empty = parseQuickAnalysis("");
  ok("empty input returns null", empty === null);
}

/* ---------------------------------------------------------------- report */
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
