// Apple Silicon Macs refuse to run apps without any signature. Without a paid Apple Developer ID
// the app is signed with your own free signing key when the release build has one
// (MAC_SIGN_IDENTITY, set from the MAC_CERT_P12 secret), otherwise "ad-hoc" (first launch:
// right-click → Open either way).
// The same key on every build lets macOS see an update as the same app, so it keeps its access to
// the login saved in the Keychain instead of asking for the Mac's password after each update.
const { execSync, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * The icon with a light and a dark version (the native app's own, native/mac/AppIcon.icon). macOS 26 and newer
 * draw it themselves, also when the app is closed; older ones keep the plain icon. Needs Xcode 26.
 */
function icon(app) {
  const source = path.join(__dirname, "..", "native", "mac", "AppIcon.icon");
  const apps = "/Applications";
  const xcode = fs.readdirSync(apps).filter((n) => /^Xcode(_26.*)?\.app$/.test(n)).sort().reverse().map((n) => path.join(apps, n, "Contents", "Developer"))
    .find((dir) => {
      try {
        const v = execFileSync("xcrun", ["actool", "--version"], { env: { ...process.env, DEVELOPER_DIR: dir }, encoding: "utf8" });
        return Number(/short-bundle-version[^\d]*(\d+)/.exec(v)?.[1]) >= 26;
      } catch {
        return false;
      }
    });
  if (!xcode || !fs.existsSync(source)) return console.log("  • no Xcode 26 here: the Mac app keeps the plain icon");
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "icon-"));
  execFileSync("xcrun", ["actool", source, "--compile", out, "--app-icon", "AppIcon", "--include-all-app-icons", "--output-partial-info-plist", path.join(out, "icon.plist"),
    "--notices", "--warnings", "--errors", "--enable-on-demand-resources", "NO", "--development-region", "en", "--target-device", "mac", "--platform", "macosx", "--minimum-deployment-target", "26.0"],
    { env: { ...process.env, DEVELOPER_DIR: xcode }, stdio: "inherit" });
  fs.copyFileSync(path.join(out, "Assets.car"), path.join(app, "Contents", "Resources", "Assets.car"));
  execFileSync("plutil", ["-replace", "CFBundleIconName", "-string", "AppIcon", path.join(app, "Contents", "Info.plist")]);
  console.log("  • the Mac app's icon follows light and dark");
}

exports.default = async function (context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = `${context.appOutDir}/${context.packager.appInfo.productFilename}.app`;
  icon(app); // before signing, which covers it
  const id = process.env.MAC_SIGN_IDENTITY;
  const key = id && /^[0-9A-F]{40}$/i.test(id) ? id : "-";
  console.log(key === "-" ? "  • signing the Mac app ad-hoc (no signing key)" : "  • signing the Mac app with the signing key");
  // The video engine (ffmpeg) sits in Resources, where --deep doesn't look: sign it on its own first.
  const ffmpeg = `${app}/Contents/Resources/engine/ffmpeg`;
  if (fs.existsSync(ffmpeg)) execSync(`codesign --force --sign ${key} "${ffmpeg}"`, { stdio: "inherit" });
  execSync(`codesign --force --deep --sign ${key} "${app}"`, { stdio: "inherit" });
};
