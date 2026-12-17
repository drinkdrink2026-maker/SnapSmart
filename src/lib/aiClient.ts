import { ChatMessage, Settings, llmChat } from "./tauri";
import { ctx2d, makeCanvas } from "./image";

/**
 * Shared vision plumbing for the two AI surfaces (the side panel and the
 * post-capture popover). Kept in one place so the downscale rule and the
 * "model cannot take images" translation cannot drift apart.
 */

/** Downscale a canvas to a JPEG data URL small enough for a vision request. */
export function toVisionDataUrl(c: HTMLCanvasElement, max = 1568): string {
  const long = Math.max(c.width, c.height);
  const s = long > max ? max / long : 1;
  const w = Math.max(1, Math.round(c.width * s));
  const h = Math.max(1, Math.round(c.height * s));
  const out = makeCanvas(w, h);
  const octx = ctx2d(out);
  octx.imageSmoothingQuality = "high";
  octx.fillStyle = "#ffffff";
  octx.fillRect(0, 0, w, h);
  octx.drawImage(c, 0, 0, w, h);
  return out.toDataURL("image/jpeg", 0.9);
}

/** A text-only model answers without looking at the picture. Turn the raw
 *  provider error into something a designer can act on. */
export function humaniseVisionError(e: unknown, needVisionText: string): Error {
  const msg = String((e as any)?.message || e || "");
  if (/image|vision|multimodal|content.*type|unsupported/i.test(msg)) {
    return new Error(needVisionText);
  }
  return e instanceof Error ? e : new Error(msg);
}

/** Send one user turn that carries the screenshot plus an instruction. */
export async function visionChat(args: {
  canvas: HTMLCanvasElement;
  system: string;
  instruction: string;
  extraText?: string;
  settings: Settings;
  needVisionText: string;
}): Promise<string> {
  const { canvas, system, instruction, extraText, settings, needVisionText } = args;
  const dataUrl = toVisionDataUrl(canvas);
  const parts: ChatMessage["content"] = [
    { type: "text", text: extraText ? `${instruction}\n\n${extraText}` : instruction },
    { type: "image_url", image_url: { url: dataUrl } },
  ];
  try {
    return await llmChat([
      { role: "system", content: system },
      { role: "user", content: parts },
    ]);
  } catch (e) {
    throw humaniseVisionError(e, needVisionText);
  }
}

/** True when the AI service is configured enough to attempt a call. */
export function hasLlm(settings: Settings): boolean {
  return !!settings.llm_api_key.trim() && !!settings.llm_base_url.trim() && !!settings.llm_model.trim();
}
