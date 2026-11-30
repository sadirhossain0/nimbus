// Copies the built web app into the desktop shell and keeps the version in step with ../package.json.
//   node prepare.js      → Nimbus     (../dist     → www/)
//   node prepare.js tv   → Nimbus TV  (../dist-tv  → www-tv/)
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const TV = process.argv[2] === "tv";
const root = path.join(__dirname, "..");
const version = require(path.join(root, "package.json")).version;
const dist = path.join(root, TV ? "dist-tv" : "dist");
if (!fs.existsSync(path.join(dist, "index.html")) || process.env.NIMBUS_REBUILD !== "0") {
  execSync(TV ? "npx tsc --noEmit && npx vite build --config vite.tv.config.ts" : "npm run build", { cwd: root, stdio: "inherit" });
}
const www = path.join(__dirname, TV ? "www-tv" : "www");
fs.rmSync(www, { recursive: true, force: true });
fs.cpSync(dist, www, { recursive: true });
const pkgPath = path.join(__dirname, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
if (pkg.version !== version) {
  pkg.version = version;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
}
fs.mkdirSync(path.join(__dirname, "build"), { recursive: true });
fs.copyFileSync(path.join(root, TV ? "tv/public" : "public", "icon-512.png"), path.join(__dirname, "build", TV ? "icon-tv.png" : "icon.png"));
console.log(`Prepared ${TV ? "Nimbus TV" : "Nimbus"} ${version} desktop files`);
