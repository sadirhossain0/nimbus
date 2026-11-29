// Apple Silicon Macs refuse to run apps without any signature. Without a paid Apple
// Developer ID we "ad-hoc" sign the app so it runs (first launch: right-click → Open).
const { execSync } = require("child_process");
exports.default = async function (context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = `${context.appOutDir}/${context.packager.appInfo.productFilename}.app`;
  execSync(`codesign --force --deep --sign - "${app}"`, { stdio: "inherit" });
};
