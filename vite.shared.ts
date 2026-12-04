/** Build pieces shared by Nimbus and Nimbus TV. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

/** The app's RELEASE_NOTES.md, built in for "What's new": `import notes from "virtual:release-notes"`. */
export const releaseNotes = (): Plugin => {
  let root = process.cwd();
  const id = "\0virtual:release-notes";
  return {
    name: "nimbus-release-notes",
    configResolved(c) {
      root = c.root;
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
        /* no notes: "What's new" stays empty */
      }
      return `export default ${JSON.stringify(md)};`;
    },
  };
};
