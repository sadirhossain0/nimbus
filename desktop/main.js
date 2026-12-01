// Nimbus desktop (Windows / Mac / Linux): the same web app in its own window.
// The same shell also runs Nimbus TV (movies & shows): the packaged package.json says which
// ("nimbusFlavor": "tv"), or NIMBUS_FLAVOR=tv when running from source.
//
// The app is served from nimbus://app/ — a private, "secure" scheme with service-worker
// support — so it keeps one stable origin (your login and library survive restarts)
// and video streaming works exactly like in the browser.
const { app, BrowserWindow, protocol, shell, ipcMain, Menu, dialog } = require("electron");
const fs = require("fs");
const path = require("path");

const FLAVOR = process.env.NIMBUS_FLAVOR || require("./package.json").nimbusFlavor || "nimbus";
const TV = FLAVOR === "tv";
const WWW = path.join(__dirname, TV ? "www-tv" : "www");
const TITLE = TV ? "Nimbus TV" : "Nimbus";
// Nimbus on a Mac: the window buttons sit inside the sidebar, like Finder (the page leaves room for them).
const MAC_INSET = process.platform === "darwin" && !TV;
// Lets the player list and switch the audio tracks of MKV/MP4 files (languages, commentary).
if (TV) app.commandLine.appendSwitch("enable-blink-features", "AudioVideoTracks");
// Running from source: keep Nimbus TV's login and library apart from Nimbus's.
if (TV && process.env.NIMBUS_FLAVOR) app.setPath("userData", path.join(app.getPath("appData"), "Nimbus TV"));
const ORIGIN = "nimbus://app";
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".wasm": "application/wasm", ".woff2": "font/woff2", ".ico": "image/x-icon",
};

protocol.registerSchemesAsPrivileged([
  { scheme: "nimbus", privileges: { standard: true, secure: true, supportFetchAPI: true, allowServiceWorkers: true, stream: true, corsEnabled: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    // The Mac window always shows the computer layout, which has room for the window buttons.
    minWidth: MAC_INSET ? 1000 : 380,
    minHeight: 600,
    ...(MAC_INSET ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 17 } } : {}),
    backgroundColor: TV ? "#0b0a10" : "#0f1318",
    title: TITLE,
    autoHideMenuBar: true,
    icon: path.join(WWW, "icon-512.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true,
      additionalArguments: [...(MAC_INSET ? ["--nimbus-inset"] : []), ...(TV ? [] : ["--nimbus-backup"])],
    },
  });
  win.loadURL(`${ORIGIN}/index.html`);
  // Links to other sites (my.telegram.org, GitHub) open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(ORIGIN)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(ORIGIN)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });
}

// ---- folder backup (Nimbus only) ---------------------------------------------------
// One-way: files in the chosen folders are uploaded by the app (new files, and changed files as new
// versions). Nothing on this computer is ever changed or deleted. Only files inside the chosen
// folders can be read, and only while they're on the list.

const BACKUPS = () => path.join(app.getPath("userData"), "backups.json");
const SKIP = /^(\.|~\$)|^(thumbs\.db|desktop\.ini|icon\r)$|\.(tmp|temp|part|partial|crdownload|download|swp|lock)$/i;
const readJson = async (f, fallback) => { try { return JSON.parse(await fs.promises.readFile(f, "utf8")); } catch { return fallback; } };
const writeJson = (f, v) => fs.promises.writeFile(f, JSON.stringify(v));
const watchers = new Map();
let backupList = null;

async function backups() {
  if (!backupList) backupList = (await readJson(BACKUPS(), { list: [] })).list;
  return backupList;
}
async function saveBackups() {
  await writeJson(BACKUPS(), { list: backupList });
}
const indexFile = (id, account) => path.join(app.getPath("userData"), `backup-index-${id}-${String(account).replace(/[^\w.-]/g, "_")}.json`);

/** Resolve a path inside a backed-up folder; refuses anything outside it (symlinks included). */
async function inside(id, rel) {
  const b = (await backups()).find((x) => x.id === id);
  if (!b) throw new Error("Not a backed-up folder");
  const full = await fs.promises.realpath(path.join(b.dir, rel));
  if (full !== b.dir && !full.startsWith(b.dir + path.sep)) throw new Error("Outside the backed-up folder");
  return full;
}

async function walk(dir, base, out, depth = 0) {
  if (depth > 40 || out.length > 200000) return;
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (SKIP.test(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, base, out, depth + 1);
    else if (e.isFile()) {
      try {
        const st = await fs.promises.stat(full);
        out.push({ rel: path.relative(base, full).split(path.sep).join("/"), size: st.size, mtime: Math.floor(st.mtimeMs) });
      } catch {
        /* gone meanwhile */
      }
    }
  }
}

function watch(b) {
  if (watchers.has(b.id) || b.paused) return;
  try {
    let timer = null;
    const w = fs.watch(b.dir, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(() => win && !win.isDestroyed() && win.webContents.send("backup-changed", b.id), 4000);
    });
    w.on("error", () => {});
    watchers.set(b.id, w);
  } catch {
    /* the periodic rescan still finds changes */
  }
}

async function serveLocal(req, rel) {
  try {
    const [, , id, ...rest] = rel.split("/");
    const full = await inside(id, rest.join("/"));
    const size = (await fs.promises.stat(full)).size;
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") || "");
    const start = m && m[1] ? +m[1] : 0;
    const end = m && m[2] ? Math.min(size - 1, +m[2]) : size - 1;
    const body = require("stream").Readable.toWeb(fs.createReadStream(full, { start, end }));
    const headers = { "Content-Length": String(end - start + 1), "Accept-Ranges": "bytes", "Content-Type": MIME[path.extname(full).toLowerCase()] || "application/octet-stream" };
    if (m) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    return new Response(body, { status: m ? 206 : 200, headers });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

function backupIpc() {
  ipcMain.handle("backup:list", async () => (await backups()).map((b) => ({ ...b })));
  ipcMain.handle("backup:add", async (_e, cloud) => {
    let dir = process.env.NIMBUS_TEST_PICK_DIR;
    if (!dir) {
      const r = await dialog.showOpenDialog(win, { title: "Choose a folder to back up", properties: ["openDirectory"] });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    dir = await fs.promises.realpath(dir);
    const list = await backups();
    if (list.some((b) => b.dir === dir)) return list.find((b) => b.dir === dir);
    const b = { id: Math.random().toString(36).slice(2, 10), dir, name: path.basename(dir), cloud: cloud || `/Backups/${path.basename(dir)}`, added: Date.now() };
    list.push(b);
    await saveBackups();
    watch(b);
    return b;
  });
  ipcMain.handle("backup:update", async (_e, id, patch) => {
    const b = (await backups()).find((x) => x.id === id);
    if (!b) return null;
    if (typeof patch.paused === "boolean") b.paused = patch.paused;
    if (typeof patch.cloud === "string") b.cloud = patch.cloud;
    await saveBackups();
    if (b.paused) {
      watchers.get(id)?.close();
      watchers.delete(id);
    } else watch(b);
    return { ...b };
  });
  ipcMain.handle("backup:remove", async (_e, id) => {
    backupList = (await backups()).filter((b) => b.id !== id);
    watchers.get(id)?.close();
    watchers.delete(id);
    await saveBackups();
  });
  /** Files that are new or changed since they were last uploaded (and not still being written). */
  ipcMain.handle("backup:scan", async (_e, id, account) => {
    const b = (await backups()).find((x) => x.id === id);
    if (!b) return { error: "gone" };
    try {
      await fs.promises.access(b.dir);
    } catch {
      return { error: "The folder isn't there any more (moved, renamed, or a drive that's not connected)." };
    }
    const all = [];
    await walk(b.dir, b.dir, all);
    const index = await readJson(indexFile(id, account), {});
    const now = Date.now();
    const todo = all.filter((f) => {
      const done = index[f.rel];
      return (!done || done.size !== f.size || done.mtime !== f.mtime) && now - f.mtime > 3000;
    });
    return { total: all.length, todo };
  });
  ipcMain.handle("backup:read", async (_e, id, rel, start, end) => {
    const full = await inside(id, rel);
    const fh = await fs.promises.open(full, "r");
    try {
      const buf = Buffer.alloc(Math.max(0, end - start));
      const { bytesRead } = await fh.read(buf, 0, buf.length, start);
      return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
    } finally {
      await fh.close();
    }
  });
  ipcMain.handle("backup:ack", async (_e, id, account, rel, size, mtime) => {
    const f = indexFile(id, account);
    const index = await readJson(f, {});
    index[rel] = { size, mtime, at: Date.now() };
    await writeJson(f, index);
  });
}

app.whenReady().then(() => {
  // Downloads normally show the usual "Save as" dialog; tests can save them automatically.
  if (process.env.NIMBUS_DOWNLOAD_DIR) {
    require("electron").session.defaultSession.on("will-download", (_e, item) => {
      item.setSavePath(path.join(process.env.NIMBUS_DOWNLOAD_DIR, item.getFilename()));
    });
  }
  protocol.handle("nimbus", async (req) => {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/" || rel === "") rel = "/index.html";
    // /__stream/ is answered by the service worker; reaching here means it isn't ready yet.
    if (rel.startsWith("/__stream/")) return new Response("Not ready", { status: 503 });
    // Folder backup: a file in a backed-up folder (for video thumbnails), with byte ranges.
    if (rel.startsWith("/__local/") && !TV) return serveLocal(req, rel);
    const file = path.normalize(path.join(WWW, rel));
    if (!file.startsWith(WWW)) return new Response("Forbidden", { status: 403 });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, { headers: { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-cache" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });

  if (!TV) {
    backupIpc();
    backups().then((l) => l.forEach(watch));
  }
  ipcMain.on("open-external", (_e, url) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
  });

  if (process.platform === "darwin") {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]));
  } else {
    Menu.setApplicationMenu(null);
  }
  createWindow();
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on("second-instance", () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
