import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";
import { csp, onnxGlue, polyfills, precacheList, releaseNotes } from "./vite.shared";

// base "./" lets the built app run from any sub-path (e.g. GitHub Pages /repo/).
export default defineConfig({
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(pkg.version), __APP_FLAVOR__: JSON.stringify("nimbus") },
  plugins: [react(), precacheList(), polyfills(), releaseNotes(), onnxGlue(), csp()],
  worker: { format: "es" },
  build: {
    chunkSizeWarningLimit: 4000,
    target: "es2020",
  },
  optimizeDeps: { exclude: ["node-unrar-js"] },
});
