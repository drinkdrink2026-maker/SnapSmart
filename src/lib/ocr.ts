import { createWorker, type Worker } from "tesseract.js";

let worker: Worker | null = null;
let workerLang = "";

const LANG_LABEL: Record<string, string> = {
  "chi_sim+eng": "简体中文 + 英文",
  eng: "英文",
  "chi_sim": "简体中文",
};

export function langLabel(lang: string) {
  return LANG_LABEL[lang] || lang;
}

async function getWorker(lang: string, onProgress?: (p: number) => void): Promise<Worker> {
  if (worker && workerLang === lang) return worker;
  if (worker) {
    await worker.terminate().catch(() => {});
    worker = null;
  }
  const w = await createWorker(lang, 1, {
    workerPath: "/tesseract/worker.min.js",
    corePath: "/tesseract",
    langPath: "/tessdata",
    gzip: true,
    workerBlobURL: true,
    logger: (m: any) => {
      if (m.status === "recognizing text" && typeof m.progress === "number") {
        onProgress?.(m.progress);
      }
    },
  });
  worker = w;
  workerLang = lang;
  return w;
}

export async function runOcr(
  canvas: HTMLCanvasElement,
  lang: string,
  onProgress?: (p: number) => void
): Promise<string> {
  const w = await getWorker(lang, onProgress);
  const { data } = await w.recognize(canvas);
  return (data.text || "").trim();
}

export async function disposeOcr() {
  if (worker) {
    await worker.terminate().catch(() => {});
    worker = null;
    workerLang = "";
  }
}
