/** Build pieces shared by Nimbus and Nimbus TV. */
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
    const files = Object.keys(bundle).filter((f) => !f.endsWith(".map"));
    this.emitFile({ type: "asset", fileName: "precache.json", source: JSON.stringify(files) });
  },
});
