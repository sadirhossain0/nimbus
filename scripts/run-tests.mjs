// Bundles each tests/*.test.ts with esbuild and runs it in Node. Usage: npm test
import { build } from "esbuild";
import { readdirSync, mkdtempSync, readFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { spawnSync } from "child_process";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const out = mkdtempSync(join(tmpdir(), "nimbus-tests-"));
// Browser storage the app modules touch at import time; tests don't use it.
const banner = `globalThis.indexedDB ??= { open: () => ({}) };`;
let bad = 0;
for (const f of readdirSync("tests").filter((f) => f.endsWith(".test.ts"))) {
  const file = join(out, f.replace(/\.ts$/, ".mjs"));
  await build({
    entryPoints: [join("tests", f)], outfile: file, bundle: true, platform: "node", format: "esm", logLevel: "warning",
    banner: { js: banner },
    define: { __APP_VERSION__: JSON.stringify(pkg.version), __APP_FLAVOR__: JSON.stringify("nimbus"), "import.meta.url": JSON.stringify("file://" + join(process.cwd(), "tests", f)) },
  });
  console.log(`\n# ${f}`);
  if (spawnSync(process.execPath, [file], { stdio: "inherit" }).status !== 0) bad++;
}
process.exit(bad ? 1 : 0);
