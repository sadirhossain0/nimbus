// Apple Silicon Macs refuse to run apps without any signature. Without a paid Apple
// Developer ID we "ad-hoc" sign the app so it runs (first launch: right-click → Open).
const { execSync } = require("child_process");
exports.default = async function (context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = `${context.appOutDir}/${context.packager.appInfo.productFilename}.app`;
  // The video engine (ffmpeg) sits in Resources, where --deep doesn't look: sign it on its own first.
  const ffmpeg = `${app}/Contents/Resources/engine/ffmpeg`;
  if (require("fs").existsSync(ffmpeg)) execSync(`codesign --force --sign - "${ffmpeg}"`, { stdio: "inherit" });
  execSync(`codesign --force --deep --sign - "${app}"`, { stdio: "inherit" });
};
