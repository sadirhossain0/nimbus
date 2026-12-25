// Small, safe bridge for the web app: which OS we're on, and opening links in the browser.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("NimbusDesktop", {
  platform: process.platform,
  arch: process.arch,
  // Mac window without a title bar: the page leaves room for the window buttons.
  inset: process.argv.includes("--nimbus-inset"),
  // Linux: running as an AppImage (updates come as an AppImage), else installed from the .deb.
  appImage: process.argv.includes("--nimbus-appimage"),
  // What an update has to run on: the Mac's version, or the C library's on Linux.
  system: () => ipcRenderer.invoke("system"),
  // Nimbus TV's player: the window stays over the others (where the system lets an app do that).
  onTop: process.argv.includes("--nimbus-ontop") ? { set: (on) => ipcRenderer.send("on-top", !!on) } : undefined,
  openExternal: (url) => ipcRenderer.send("open-external", String(url)),
  // The Telegram login, encrypted by the system's key store (main.js: secureIpc). Synchronous.
  secure: {
    available: () => ipcRenderer.sendSync("secure:available") === true,
    get: (name) => { const v = ipcRenderer.sendSync("secure:get", String(name)); return typeof v === "string" ? v : null; },
    set: (name, value) => ipcRenderer.sendSync("secure:set", String(name), String(value)) === true,
    remove: (name) => { ipcRenderer.sendSync("secure:remove", String(name)); },
  },
  // Windows, Mac and the Linux AppImage: download, check and install the newest version (the main process
  // picks the file and checks it; the page only starts it and hears how far along it is).
  update: {
    can: () => ipcRenderer.invoke("update:can"),
    install: () => ipcRenderer.invoke("update:install"),
    onProgress: (cb) => ipcRenderer.on("update-progress", (_e, p) => cb(Number(p) || 0)),
    restart: () => ipcRenderer.invoke("update:restart"),
  },
  // New versions of the screens, over the air: fetched in the background, used from the next start.
  // Again the main process picks and checks the file; the page only says "go" and "I started fine".
  ota: {
    state: () => ipcRenderer.invoke("ota:state"),
    fetch: () => ipcRenderer.invoke("ota:fetch"),
    booted: () => ipcRenderer.send("ota:booted"),
    onProgress: (cb) => ipcRenderer.on("ota-progress", (_e, p) => cb(Number(p) || 0)),
  },
  // The built-in video engine: plays what this computer's own player can't, converted on the fly.
  // The page answers ffmpeg's reads of the file (it has the Telegram connection).
  engine: {
    available: () => ipcRenderer.invoke("engine:available"),
    probe: (key, size) => ipcRenderer.invoke("engine:probe", String(key), Number(size) || 0),
    offset: (play) => ipcRenderer.invoke("engine:offset", String(play)),
    stop: (play) => ipcRenderer.invoke("engine:stop", String(play)),
    forget: (token) => ipcRenderer.invoke("engine:forget", String(token)),
    onRead: (cb) => ipcRenderer.on("engine-range", async (_e, id, key, start, end) => {
      try {
        const data = await cb(String(key), Number(start), Number(end));
        ipcRenderer.send("engine:bytes", id, true, data);
      } catch {
        ipcRenderer.send("engine:bytes", id, false, null);
      }
    }),
  },
  // Folder backup (Nimbus only): pick folders, find new/changed files, read them for upload.
  backup: process.argv.includes("--nimbus-backup")
    ? {
        list: () => ipcRenderer.invoke("backup:list"),
        add: (cloud) => ipcRenderer.invoke("backup:add", cloud),
        update: (id, patch) => ipcRenderer.invoke("backup:update", id, patch),
        remove: (id) => ipcRenderer.invoke("backup:remove", id),
        scan: (id, account) => ipcRenderer.invoke("backup:scan", id, account),
        read: (id, rel, start, end) => ipcRenderer.invoke("backup:read", id, rel, start, end),
        ack: (id, account, rel, size, mtime) => ipcRenderer.invoke("backup:ack", id, account, rel, size, mtime),
        onChanged: (cb) => ipcRenderer.on("backup-changed", (_e, id) => cb(id)),
      }
    : undefined,
  // Copy of your library in a folder or on a drive (Nimbus only, mirror.js).
  mirror: process.argv.includes("--nimbus-backup")
    ? Object.fromEntries(["get", "pick", "start", "pause", "stop", "load", "save", "begin", "write", "finish", "leave", "move", "show"].map((op) => [op, (...a) => ipcRenderer.invoke(`mirror:${op}`, ...a)]))
    : undefined,
  // Staying in the tray, and starting at login (Nimbus only, tray.js).
  tray: process.argv.includes("--nimbus-backup")
    ? {
        get: () => ipcRenderer.invoke("tray:get"),
        set: (patch) => ipcRenderer.invoke("tray:set", patch),
        status: (text) => ipcRenderer.send("tray:status", String(text)),
        onHidden: (cb) => ipcRenderer.on("tray-hidden", () => cb()),
      }
    : undefined,
  // Nimbus as a drive (Nimbus only): a read-only WebDAV server on this computer, answered by the app.
  drive: process.argv.includes("--nimbus-backup")
    ? {
        start: (token, port) => ipcRenderer.invoke("dav:start", String(token), Number(port) || 0),
        stop: () => ipcRenderer.invoke("dav:stop"),
        onAsk: (cb) => ipcRenderer.on("dav-ask", (_e, id, op, args) => cb(id, op, args)),
        answer: (id, ok, value) => ipcRenderer.send("dav:answer", id, !!ok, value),
      }
    : undefined,
  // Phone remote (Nimbus TV only): serve the remote page on the local network, pass its commands in.
  remote: process.argv.includes("--nimbus-remote")
    ? {
        start: (token, port) => ipcRenderer.invoke("remote:start", String(token), Number(port) || 0),
        stop: () => ipcRenderer.invoke("remote:stop"),
        state: (json) => ipcRenderer.send("remote:state", String(json)),
        onCommand: (cb) => ipcRenderer.on("remote-cmd", (_e, json) => cb(String(json))),
        onClients: (cb) => ipcRenderer.on("remote-clients", (_e, n) => cb(Number(n) || 0)),
      }
    : undefined,
});
