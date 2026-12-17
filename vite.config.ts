import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed port and no clearing of the screen
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: "safari15",
    minify: "esbuild",
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
    // `dist/tesseract` and `dist/tessdata` are dropped in by
    // scripts/prepare-ocr.mjs, so a full emptyOutDir would delete the OCR
    // engine. The stale hashed bundles are cleared by the `clean:assets`
    // npm script instead — otherwise every build leaves the previous
    // main-<hash>.js behind and Tauri embeds all of them.
    emptyOutDir: false,
    rollupOptions: {
      input: {
        main: "index.html",
        overlay: "overlay.html",
      },
    },
  },
});
