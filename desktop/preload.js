// Small, safe bridge for the web app: which OS we're on, and opening links in the browser.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("NimbusDesktop", {
  platform: process.platform,
  arch: process.arch,
  openExternal: (url) => ipcRenderer.send("open-external", String(url)),
});
