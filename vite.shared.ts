/** Build pieces shared by Nimbus and Nimbus TV. */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

/** GramJS (the Telegram client) expects a few Node built-ins. */
export const polyfills = () =>
  nodePolyfills({
    include: ["buffer", "util", "os", "events", "stream", "process", "path", "crypto", "net", "fs", "constants", "assert"],
    globals: { Buffer: true, process: true, global: true },
  });

/** List every built file so the service worker can cache the whole app (lazy chunks and WASM too). */
export const precacheList = (): Plugin => ({
  name: "nimbus-precache-list",
  apply: "build",
  generateBundle(_opts, bundle) {
    // Photo search's and people in photos' engines are only fetched by those who turn them on.
    const files = Object.keys(bundle).filter((f) => !f.endsWith(".map") && !/photoAI\.worker|people\.worker|ort-wasm/.test(f));
    this.emitFile({ type: "asset", fileName: "precache.json", source: JSON.stringify(files) });
  },
});

/** The app's RELEASE_NOTES.md, built in for "What's new": `import notes from "virtual:release-notes"`. */
export const releaseNotes = (): Plugin => {
  let root = process.cwd();
  let build = false;
  const id = "\0virtual:release-notes";
  return {
    name: "nimbus-release-notes",
    configResolved(c) {
      // Next to the app's vite.config.ts, wherever the build is started from.
      root = c.configFile ? dirname(c.configFile) : c.root;
      build = c.command === "build";
    },
    resolveId: (s) => (s === "virtual:release-notes" ? id : undefined),
    load(s) {
      if (s !== id) return;
      const file = resolve(root, "RELEASE_NOTES.md");
      this.addWatchFile(file);
      let md = "";
      try {
        md = readFileSync(file, "utf8");
      } catch {
        // A release without notes would show an empty "What's new": stop the build instead.
        if (build) this.error(`RELEASE_NOTES.md not found at ${file}`);
      }
      return `export default ${JSON.stringify(md)};`;
    },
  };
};

/** The small ONNX runtime loader that photo search's worker imports by URL (its WebAssembly is downloaded only when turned on). */
export const onnxGlue = (): Plugin => {
  const name = "ort/ort-wasm-simd-threaded.jsep.mjs";
  const file = () => readFileSync(resolve(process.cwd(), "node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs"));
  return {
    name: "nimbus-onnx-glue",
    buildStart() {
      if (this.meta.watchMode) return;
      this.emitFile({ type: "asset", fileName: name, source: file() });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.split("?")[0].endsWith("/" + name)) return next();
        res.setHeader("Content-Type", "text/javascript");
        res.end(file());
      });
    },
  };
};
