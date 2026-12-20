// Apple Silicon Macs refuse to run apps without any signature. Without a paid Apple Developer ID
// the app is signed with your own free signing key when the release build has one
// (MAC_SIGN_IDENTITY, set from the MAC_CERT_P12 secret), otherwise "ad-hoc" (first launch:
// right-click → Open either way).
// The same key on every build lets macOS see an update as the same app, so it keeps its access to
// the login saved in the Keychain instead of asking for the Mac's password after each update.
const { execSync } = require("child_process");
exports.default = async function (context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = `${context.appOutDir}/${context.packager.appInfo.productFilename}.app`;
  const id = process.env.MAC_SIGN_IDENTITY;
  const key = id && /^[0-9A-F]{40}$/i.test(id) ? id : "-";
  console.log(key === "-" ? "  • signing the Mac app ad-hoc (no signing key)" : "  • signing the Mac app with the signing key");
  // The video engine (ffmpeg) sits in Resources, where --deep doesn't look: sign it on its own first.
  const ffmpeg = `${app}/Contents/Resources/engine/ffmpeg`;
  if (require("fs").existsSync(ffmpeg)) execSync(`codesign --force --sign ${key} "${ffmpeg}"`, { stdio: "inherit" });
  execSync(`codesign --force --deep --sign ${key} "${app}"`, { stdio: "inherit" });
};
