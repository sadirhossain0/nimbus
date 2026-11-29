import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import pkg from "./package.json";

// base "./" lets the built app run from any sub-path (e.g. GitHub Pages /repo/).
export default defineConfig({
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [
    react(),
    // List every built file so the service worker can cache the whole app (lazy chunks and WASM too).
    {
      name: "nimbus-precache-list",
      apply: "build",
      generateBundle(_opts, bundle) {
        const files = Object.keys(bundle).filter((f) => !f.endsWith(".map"));
        this.emitFile({ type: "asset", fileName: "precache.json", source: JSON.stringify(files) });
      },
    },
    // GramJS (the Telegram client) expects a few Node built-ins.
    nodePolyfills({
      include: ["buffer", "util", "os", "events", "stream", "process", "path", "crypto", "net", "fs", "constants", "assert"],
      globals: { Buffer: true, process: true, global: true },
    }),
  ],
  build: {
    chunkSizeWarningLimit: 4000,
    target: "es2020",
  },
  optimizeDeps: { exclude: ["node-unrar-js"] },
});
