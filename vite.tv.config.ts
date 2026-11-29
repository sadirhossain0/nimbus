// Nimbus TV: the movies & shows app. Shares Nimbus's Telegram storage engine (src/core).
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import pkg from "./package.json";
import { polyfills, precacheList } from "./vite.shared";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: r("./tv"),
  base: "./",
  publicDir: r("./tv/public"),
  define: { __APP_VERSION__: JSON.stringify(pkg.version), __APP_FLAVOR__: JSON.stringify("tv") },
  resolve: { alias: { "@core": r("./src/core"), "@config": r("./src/config.ts") } },
  plugins: [
    react(),
    precacheList(),
    polyfills(),
    // Same service worker as Nimbus (streaming, offline); it names its caches per app.
    { name: "copy-sw", apply: "build", writeBundle: () => copyFileSync(r("./public/sw.js"), r("./dist-tv/sw.js")) },
  ],
  server: { port: 5174 },
  build: { outDir: r("./dist-tv"), emptyOutDir: true, chunkSizeWarningLimit: 4000, target: "es2020" },
  optimizeDeps: { exclude: ["node-unrar-js"] },
});
