// Copies the built web app (../dist) into www/ and keeps the version in step with ../package.json.
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const root = path.join(__dirname, "..");
const version = require(path.join(root, "package.json")).version;
if (!fs.existsSync(path.join(root, "dist", "index.html")) || process.env.NIMBUS_REBUILD !== "0") {
  execSync("npm run build", { cwd: root, stdio: "inherit" });
}
fs.rmSync(path.join(__dirname, "www"), { recursive: true, force: true });
fs.cpSync(path.join(root, "dist"), path.join(__dirname, "www"), { recursive: true });
// Photo search, people in photos and reading text come inside the app (about 200 MB).
execSync(`node "${path.join(root, "scripts", "engines.cjs")}" "${path.join(__dirname, "www")}"`, { stdio: "inherit" });
const pkgPath = path.join(__dirname, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
if (pkg.version !== version) {
  pkg.version = version;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
}
fs.mkdirSync(path.join(__dirname, "build"), { recursive: true });
fs.copyFileSync(path.join(root, "public", "icon-512.png"), path.join(__dirname, "build", "icon.png"));
console.log(`Prepared Nimbus ${version} desktop files`);
