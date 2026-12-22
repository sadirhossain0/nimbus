import { readFileSync } from "node:fs";

// Every file the desktop shell loads must be packed into the app, or that part fails only once it's installed.
const read = (f: string) => readFileSync(`desktop/${f}`, "utf8");
const packed: string[] = JSON.parse(read("package.json")).build.files;
const seen = new Set<string>();
const visit = (f: string) => {
  if (seen.has(f)) return;
  seen.add(f);
  for (const m of read(f).matchAll(/require\("\.\/([\w-]+)(?:\.js)?"\)/g)) visit(`${m[1]}.js`);
};
["main.js", "preload.js"].forEach(visit);
const missing = [...seen].filter((f) => !packed.includes(f));
console.log(missing.length || seen.size < 5 ? `FAIL not packed into the desktop app: ${missing.join(", ")} (${seen.size} found)` : `ok   all ${seen.size} files of the desktop shell are packed`);
process.exit(missing.length || seen.size < 5 ? 1 : 0);
