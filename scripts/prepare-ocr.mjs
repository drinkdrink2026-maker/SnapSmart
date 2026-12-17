// Copies the OCR runtime into public/ so OCR works fully offline.
import { copyFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pub = root + "public";

mkdirSync(pub + "/tesseract", { recursive: true });
mkdirSync(pub + "/tessdata", { recursive: true });

const coreFiles = [
  "tesseract-core-simd-lstm.wasm.js",
  "tesseract-core-lstm.wasm.js",
  "tesseract-core-simd.wasm.js",
  "tesseract-core.wasm.js",
];

copyFileSync(root + "node_modules/tesseract.js/dist/worker.min.js", pub + "/tesseract/worker.min.js");
for (const f of coreFiles) {
  const src = root + "node_modules/tesseract.js-core/" + f;
  if (existsSync(src)) copyFileSync(src, pub + "/tesseract/" + f);
}

const langs = ["eng", "chi_sim"];
for (const l of langs) {
  const dest = `${pub}/tessdata/${l}.traineddata.gz`;
  if (existsSync(dest) && statSync(dest).size > 100000) {
    console.log("skip", l);
    continue;
  }
  const url = `https://tessdata.projectnaptha.com/4.0.0_fast/${l}.traineddata.gz`;
  console.log("downloading", url);
  execFileSync("curl", ["-sSL", "--max-time", "180", "-o", dest, url], { stdio: "inherit" });
  console.log(l, statSync(dest).size, "bytes");
}
console.log("OCR assets ready");
