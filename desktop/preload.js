// Small, safe bridge for the web app: which OS we're on, and opening links in the browser.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("NimbusDesktop", {
  platform: process.platform,
  arch: process.arch,
  // Mac window without a title bar: the page leaves room for the window buttons.
  inset: process.argv.includes("--nimbus-inset"),
  openExternal: (url) => ipcRenderer.send("open-external", String(url)),
});
