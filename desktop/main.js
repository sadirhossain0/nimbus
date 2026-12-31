// Nimbus desktop (Windows / Mac / Linux): the same web app in its own window.
// The same shell also runs Nimbus TV (movies & shows): the packaged package.json says which
// ("nimbusFlavor": "tv"), or NIMBUS_FLAVOR=tv when running from source.
//
// The app is served from nimbus://app/ — a private, "secure" scheme with service-worker
// support — so it keeps one stable origin (your login and library survive restarts)
// and video streaming works exactly like in the browser.
const { app, BrowserWindow, protocol, shell, ipcMain, Menu, dialog, net, safeStorage, nativeTheme } = require("electron");
const crypto = require("crypto");
const fs = require("fs");
const { spawn } = require("child_process");
const { createEngine } = require("./engine");
const { createOta } = require("./ota");
const mac = require("./mac-update");
const path = require("path");

const FLAVOR = process.env.NIMBUS_FLAVOR || require("./package.json").nimbusFlavor || "nimbus";
const TV = FLAVOR === "tv";
const { mirrorIpc, isCopy, inCopy } = TV ? {} : require("./mirror");
const WWW = path.join(__dirname, TV ? "www-tv" : "www");
const TITLE = TV ? "Nimbus TV" : "Nimbus";
// Nimbus on a Mac: the window buttons sit inside the sidebar, like Finder (the page leaves room for them).
const MAC_INSET = process.platform === "darwin" && !TV;
// Lets the player list and switch the audio tracks of MKV/MP4 files (languages, commentary).
if (TV) app.commandLine.appendSwitch("enable-blink-features", "AudioVideoTracks");
// Running from source: keep Nimbus TV's login and library apart from Nimbus's.
if (TV && process.env.NIMBUS_FLAVOR) app.setPath("userData", path.join(app.getPath("appData"), "Nimbus TV"));
const ORIGIN = "nimbus://app";
// What this shell offers the page (IPC, protocols, bundled engines). Raise it, and "nativeLevel" in
// package.json with it, for ANY change to this shell (main.js, preload.js, engine.js, the engines)
// that people must get: after an update over the air the page reports the new version, so a shell
// change that keeps the same level never reaches them. A release whose level is above what an
// installed app has comes as a full update instead. Keep it in step with NATIVE_LEVEL in MainActivity.java.
const NATIVE_LEVEL = 5;
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".wasm": "application/wasm", ".woff2": "font/woff2", ".ico": "image/x-icon",
};

protocol.registerSchemesAsPrivileged([
  { scheme: "nimbus", privileges: { standard: true, secure: true, supportFetchAPI: true, allowServiceWorkers: true, stream: true, corsEnabled: true } },
]);

// In the tray the window is hidden: its timers must keep their pace, or uploads slow to a crawl.
// (The page still knows it's hidden, so the vault locks and nothing is drawn.)
if (!TV) app.commandLine.appendSwitch("disable-background-timer-throttling");

if (!app.requestSingleInstanceLock()) app.quit();

let win;
/** Light or dark like the system. A page from before there were two only has the one. */
function logo() {
  const mine = path.join(WWW, `icon-${nativeTheme.shouldUseDarkColors ? "dark" : "light"}.png`);
  return fs.existsSync(mine) ? mine : path.join(WWW, "icon-512.png");
}
let tray = null; // staying in the tray (tray.js), Nimbus only

// Small enough for half of any Mac's screen (macOS won't put a window there that can't be that narrow),
// wide enough for the computer layout, which Nimbus always has on a Mac (DESK_QUERY in the app).
const MIN_SIZE = [MAC_INSET ? 600 : 380, 500];
// With Wayland only the person can do that, from the window's own menu.
const CAN_STAY_ON_TOP = process.platform !== "linux" || (process.env.XDG_SESSION_TYPE !== "wayland" && !process.env.WAYLAND_DISPLAY);
/** Nimbus TV's player: over the other windows, and it may be made smaller meanwhile. */
function stayOnTop(on) {
  if (!win || win.isDestroyed() || win.isAlwaysOnTop() === on) return;
  win.setAlwaysOnTop(on);
  if (on) return win.setMinimumSize(380, 260);
  win.setMinimumSize(...MIN_SIZE);
  const [w, h] = win.getSize();
  if (!win.isFullScreen() && (w < MIN_SIZE[0] || h < MIN_SIZE[1])) win.setSize(Math.max(w, MIN_SIZE[0]), Math.max(h, MIN_SIZE[1]));
}

function createWindow(show = true) {
  win = new BrowserWindow({
    show,
    width: 1280,
    height: 860,
    // The Mac window always shows the computer layout, which has room for the window buttons.
    minWidth: MIN_SIZE[0],
    minHeight: MIN_SIZE[1],
    ...(MAC_INSET ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 17 } } : {}),
    backgroundColor: TV ? "#0b0a10" : "#0f1318",
    title: TITLE,
    autoHideMenuBar: true,
    icon: logo(),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true,
      additionalArguments: [...(MAC_INSET ? ["--nimbus-inset"] : []), ...(process.env.APPIMAGE ? ["--nimbus-appimage"] : []), ...(TV ? ["--nimbus-remote", ...(CAN_STAY_ON_TOP ? ["--nimbus-ontop"] : [])] : ["--nimbus-backup"])],
    },
  });
  // The phone remote talks to this window; it stops with it (the page starts it again when it loads).
  if (TV) win.on("closed", () => stopRemote());
  // The drive is answered by this window; it stops with it (the page starts it again when it loads).
  else win.on("closed", () => stopDrive());
  // A page that starts again has no player open yet.
  if (TV) win.webContents.on("did-start-navigation", (d) => d.isMainFrame && !d.isSameDocument && stayOnTop(false));
  tray?.guard(win);
  win.loadURL(`${ORIGIN}/index.html`);
  // Links to other sites (my.telegram.org, GitHub) open in the normal browser. Only https web
  // pages: never file:, custom app schemes or anything else the system could run.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!sameApp(url)) openWeb(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!sameApp(url)) {
      e.preventDefault();
      openWeb(url);
    }
  });
}

/** The window in front, wherever it was: hidden in the tray, minimized or closed. */
function showWindow() {
  if (!win || win.isDestroyed()) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** A page of this app (nimbus://app/...), judged on the parsed address rather than its text. */
function sameApp(url) {
  try {
    const u = new URL(url), o = new URL(ORIGIN);
    return u.protocol === o.protocol && u.host === o.host;
  } catch {
    return false;
  }
}
/** Opens an https address in the normal browser; anything else is ignored. */
function openWeb(url) {
  try {
    if (new URL(url).protocol === "https:") shell.openExternal(url);
  } catch {
    /* not an address */
  }
}

// ---- secure storage for the Telegram login ------------------------------------------------
// Encrypted with the system's own key store (Windows DPAPI, macOS Keychain, Linux Secret Service),
// so the login file is useless if copied off this account. Synchronous for the page (it reads the
// login while starting up). Where the system has no real key store (Linux without a keyring),
// "available" is false and the page keeps its previous storage.

const SECURE = () => path.join(app.getPath("userData"), "secure.json");
const SECURE_NAME = /^[A-Za-z0-9_-]{1,40}-telegram$/;

function secureAvailable() {
  try {
    // Tests on Linux machines without a keyring turn on Electron's test-only plain mode.
    if (process.env.NIMBUS_SECURE_TEST === "1" && safeStorage.setUsePlainTextEncryption) safeStorage.setUsePlainTextEncryption(true);
    if (!safeStorage.isEncryptionAvailable()) return false;
    // (Tests on Linux machines without a keyring set NIMBUS_SECURE_TEST to exercise this path.)
    return process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text" || process.env.NIMBUS_SECURE_TEST === "1";
  } catch {
    return false;
  }
}
function readSecure() {
  try {
    return JSON.parse(fs.readFileSync(SECURE(), "utf8"));
  } catch {
    return {};
  }
}
function writeSecure(all) {
  const tmp = `${SECURE()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
  fs.renameSync(tmp, SECURE());
}
function secureIpc() {
  // A synchronous reply is sent the moment e.returnValue is set, so each handler sets it once.
  ipcMain.on("secure:available", (e) => (e.returnValue = secureAvailable()));
  ipcMain.on("secure:get", (e, name) => {
    let out = null;
    if (SECURE_NAME.test(String(name)) && secureAvailable()) {
      const box = readSecure()[name];
      try {
        if (box) out = safeStorage.decryptString(Buffer.from(box, "base64"));
      } catch {
        /* made under another account or key: treat as absent */
      }
    }
    e.returnValue = out;
  });
  ipcMain.on("secure:set", (e, name, value) => {
    let ok = false;
    if (SECURE_NAME.test(String(name)) && typeof value === "string" && secureAvailable()) {
      try {
        const all = readSecure();
        all[name] = safeStorage.encryptString(value).toString("base64");
        writeSecure(all);
        ok = true;
      } catch {
        /* keep the old storage */
      }
    }
    e.returnValue = ok;
  });
  ipcMain.on("secure:remove", (e, name) => {
    if (SECURE_NAME.test(String(name))) {
      try {
        const all = readSecure();
        if (name in all) {
          delete all[name];
          writeSecure(all);
        }
      } catch {
        /* nothing stored */
      }
    }
    e.returnValue = true;
  });
}

// ---- folder backup (Nimbus only) ---------------------------------------------------
// One-way: files in the chosen folders are uploaded by the app (new files, and changed files as new
// versions). Nothing on this computer is ever changed or deleted. Only files inside the chosen
// folders can be read, and only while they're on the list.

const BACKUPS = () => path.join(app.getPath("userData"), "backups.json");
const SKIP = /^(\.|~\$)|^(thumbs\.db|desktop\.ini|icon\r)$|\.(tmp|temp|part|partial|crdownload|download|swp|lock)$/i;
const readJson = async (f, fallback) => { try { return JSON.parse(await fs.promises.readFile(f, "utf8")); } catch { return fallback; } };

/** Writes JSON so a crash or power cut mid-write leaves the old file, never half of the new one.
 *  Writes to the same file wait for each other, so they land in order. */
const writing = new Map();
function writeJson(f, v) {
  const run = async () => {
    const tmp = `${f}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(v));
    await fs.promises.rename(tmp, f);
  };
  const p = (writing.get(f) || Promise.resolve()).catch(() => {}).then(run);
  writing.set(f, p);
  p.finally(() => writing.get(f) === p && writing.delete(f)).catch(() => {});
  return p;
}
/** Read-change-write of a JSON file, one at a time per file, so changes arriving together all count. */
const changing = new Map();
function updateJson(f, fallback, change) {
  const p = (changing.get(f) || Promise.resolve()).catch(() => {}).then(async () => {
    const v = await readJson(f, fallback);
    change(v);
    await writeJson(f, v);
  });
  changing.set(f, p);
  p.finally(() => changing.get(f) === p && changing.delete(f)).catch(() => {});
  return p;
}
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

/** Limits on one backed-up folder, so a loop of links or a huge tree can't stall the app. */
const MAX_DEPTH = 40;
const MAX_FILES = 200000;

/** Lists the files under dir. What it had to leave out is counted in out.skipped, so it can be shown. */
async function walk(dir, base, out, depth = 0) {
  out.skipped ||= { unreadable: 0, tooDeep: 0, overLimit: false };
  if (out.length >= MAX_FILES) return void (out.skipped.overLimit = true);
  if (depth > MAX_DEPTH) return void out.skipped.tooDeep++;
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    out.skipped.unreadable++;
    return;
  }
  for (const e of entries) {
    if (SKIP.test(e.name)) continue;
    const full = path.join(dir, e.name);
    // (The copy of your library isn't backed up into the library again.)
    if (e.isDirectory()) isCopy(full) || (await walk(full, base, out, depth + 1));
    else if (e.isFile()) {
      try {
        const st = await fs.promises.stat(full);
        out.push({ rel: path.relative(base, full).split(path.sep).join("/"), size: st.size, mtime: Math.floor(st.mtimeMs) });
      } catch (err) {
        if (err?.code !== "ENOENT") out.skipped.unreadable++; // ENOENT: deleted meanwhile, nothing missed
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
    if (inCopy(dir)) return { error: "That folder is inside the copy of your library, so its files are already in Nimbus. Choose another one." };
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
    return { total: all.length, todo, skipped: all.skipped };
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
    // Several files finish at once; each must be recorded, or it's uploaded again next time.
    await updateJson(indexFile(id, account), {}, (index) => {
      index[rel] = { size, mtime, at: Date.now() };
    });
  });
}

// ---- phone remote (Nimbus TV only) ---------------------------------------------------
// While it's switched on in Settings, a phone on the same network opens the remote page this app
// serves (http://<this computer>:<port>/<code>, from the QR code) and steers the app from there.
// Only that page and its two endpoints exist, and only under the pairing code; anything else is
// "not found". The page sends commands (POST .../cmd), and gets what's on screen as server-sent
// events (GET .../events). The app checks every command; this only passes them on.

let remote = null; // { server, token, clients: Set<response>, state, ping }
const send = (channel, ...args) => win && !win.isDestroyed() && win.webContents.send(channel, ...args);

function lanAddresses() {
  const out = [];
  for (const list of Object.values(require("os").networkInterfaces())) {
    for (const a of list || []) if ((a.family === "IPv4" || a.family === 4) && !a.internal) out.push(a.address);
  }
  return out;
}

function stopRemote() {
  if (!remote) return;
  const r = remote;
  remote = null;
  clearInterval(r.ping);
  for (const res of r.clients) res.destroy();
  r.clients.clear();
  r.server.close();
  r.server.closeAllConnections?.();
  send("remote-clients", 0);
}

// Extra checks on every request, on top of the pairing code:
//  - Host must be an IP address or localhost, so a web page can't reach the remote through a
//    domain name that points at this computer (DNS rebinding).
//  - A command sent from a browser page must come from the remote page itself (Origin).
//  - Commands are rate-limited per phone, and an address that keeps guessing wrong paths is shut
//    out for a while (50 wrong paths within 10 minutes; favicon and the like don't count).
const REMOTE_HOST = /^(\d{1,3}(\.\d{1,3}){3}|localhost|\[[0-9a-fA-F:.]+\])(:\d{1,5})?$/;
const REMOTE_MISSES = 50; // wrong paths within REMOTE_BLOCK_MS before an address is shut out
// What browsers ask for on their own; not guesses, so not counted.
const REMOTE_HOUSEKEEPING = /^\/(favicon\.ico|robots\.txt|apple-touch-icon[\w.-]*\.png)$/;
const REMOTE_BLOCK_MS = 10 * 60 * 1000;
const REMOTE_BURST = 40; // commands at once…
const REMOTE_RATE = 20; // …then this many a second

function remoteGuard() {
  const seen = new Map(); // address -> { misses, until, tokens, at }
  const who = (req) => {
    const ip = req.socket.remoteAddress || "?";
    let g = seen.get(ip);
    if (!g) {
      if (seen.size > 1000) seen.clear();
      seen.set(ip, (g = { misses: 0, first: 0, until: 0, tokens: REMOTE_BURST, at: Date.now() }));
    }
    return g;
  };
  return {
    /** null when the request may go on, otherwise the status to answer with. */
    check(req) {
      if (who(req).until > Date.now()) return 429;
      if (!REMOTE_HOST.test(String(req.headers.host || ""))) return 403;
      return null;
    },
    originOk: (req) => !req.headers.origin || req.headers.origin === `http://${req.headers.host}`,
    miss(req, path) {
      if (REMOTE_HOUSEKEEPING.test(path)) return;
      const g = who(req);
      const now = Date.now();
      if (now - g.first > REMOTE_BLOCK_MS) {
        g.first = now; // misses only add up within a 10-minute window
        g.misses = 0;
      }
      if (++g.misses >= REMOTE_MISSES) {
        g.until = Date.now() + REMOTE_BLOCK_MS;
        g.misses = 0;
      }
    },
    /** One command's worth of the rate limit; false when this phone is sending too fast. */
    take(req) {
      const g = who(req);
      const now = Date.now();
      g.tokens = Math.min(REMOTE_BURST, g.tokens + ((now - g.at) / 1000) * REMOTE_RATE);
      g.at = now;
      if (g.tokens < 1) return false;
      g.tokens -= 1;
      return true;
    },
  };
}

function startRemote(token, port) {
  stopRemote();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return Promise.resolve({ error: "Not a valid pairing code." });
  const r = { token, clients: new Set(), state: "{}", ping: null };
  const base = `/${token}`;
  const head = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
  const clients = () => remote === r && send("remote-clients", r.clients.size);
  const guard = remoteGuard();
  r.server = require("http").createServer((req, res) => {
    const u = (req.url || "").split("?")[0];
    const refused = guard.check(req);
    if (refused) return res.writeHead(refused, head).end();
    if (req.method === "GET" && (u === base || u === base + "/")) {
      fs.readFile(ota?.file("/remote.html") || path.join(WWW, "remote.html"), (err, data) => {
        if (err) return res.writeHead(404, head).end();
        res.writeHead(200, { ...head, "Content-Type": "text/html; charset=utf-8" }).end(data);
      });
    } else if (req.method === "GET" && u === base + "/events") {
      if (r.clients.size >= 8) return res.writeHead(503, head).end();
      res.writeHead(200, { ...head, "Content-Type": "text/event-stream" });
      res.write(`data: ${r.state}\n\n`);
      r.clients.add(res);
      clients();
      res.on("close", () => {
        r.clients.delete(res);
        clients();
      });
    } else if (req.method === "POST" && u === base + "/cmd") {
      if (!guard.originOk(req)) return res.writeHead(403, head).end();
      if (!guard.take(req)) return res.writeHead(429, head).end();
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (d) => {
        body += d;
        if (body.length > 4096) req.destroy();
      });
      req.on("end", () => {
        res.writeHead(204, head).end();
        if (remote === r) send("remote-cmd", body);
      });
    } else {
      guard.miss(req, u);
      res.writeHead(404, head).end();
    }
  });
  return new Promise((resolve) => {
    const listen = (p) => {
      r.server.once("error", (e) => {
        if (p && e.code === "EADDRINUSE") return listen(0); // the usual port is taken: any free one
        resolve({ error: String(e.message || e) });
      });
      r.server.listen(p, "0.0.0.0", () => {
        remote = r;
        r.ping = setInterval(() => r.clients.forEach((c) => c.write(": ping\n\n")), 15000);
        const at = r.server.address().port;
        resolve({ port: at, urls: lanAddresses().map((a) => `http://${a}:${at}/${token}`) });
      });
    };
    listen(port);
  });
}

function remoteIpc() {
  ipcMain.handle("remote:start", (_e, token, port) => startRemote(String(token), Math.max(0, Math.min(65535, Number(port) || 0))));
  ipcMain.handle("remote:stop", () => stopRemote());
  ipcMain.on("remote:state", (_e, json) => {
    if (!remote || typeof json !== "string" || json.length > 16384 || /[\r\n]/.test(json)) return;
    remote.state = json;
    for (const c of remote.clients) c.write(`data: ${json}\n\n`);
  });
}

// ---- Nimbus as a drive (Nimbus only) -------------------------------------------------
// A read-only WebDAV server on 127.0.0.1 (see dav.js). What's in the drive comes from the app
// window, which holds the Telegram connection: each question goes there and its answer comes back.

let drive = null; // { server, token }
const asks = new Map(); // id -> { resolve, reject, timer }
let askSeq = 0;

function askWindow(op, args) {
  if (!win || win.isDestroyed()) return Promise.reject(new Error("Nimbus isn't open."));
  const id = ++askSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      asks.delete(id);
      reject(new Error("Nimbus didn't answer in time."));
    }, op === "read" ? 120000 : 30000);
    asks.set(id, { resolve, reject, timer });
    win.webContents.send("dav-ask", id, op, args);
  });
}

function stopDrive() {
  if (!drive) return;
  drive.server.close();
  drive.server.closeAllConnections?.();
  drive = null;
}

function driveIpc() {
  ipcMain.handle("dav:start", async (_e, token, port) => {
    stopDrive();
    const r = await require("./dav").startDav(String(token), Math.max(0, Math.min(65535, Number(port) || 0)), askWindow);
    if (r.error) return { error: r.error };
    drive = { server: r.server, token };
    return { port: r.port, url: r.url };
  });
  ipcMain.handle("dav:stop", () => stopDrive());
  ipcMain.on("dav:answer", (_e, id, ok, value) => {
    const a = asks.get(id);
    if (!a) return;
    asks.delete(id);
    clearTimeout(a.timer);
    if (ok) a.resolve(value);
    else a.reject(Object.assign(new Error(String(value)), value === "ENOENT" ? { code: "ENOENT" } : {}));
  });
}

// ── Updates that install themselves (Windows installer, Linux AppImage, Mac app) ──
// The main process does it all: it asks GitHub for the latest release of this app itself, takes the
// file for this computer, checks its SHA-256 against the one GitHub lists, and only then runs it.
// The page can only say "go" — it never passes a link or a file, so nothing it does can run a program.
// The .deb, and a Mac app that can't be replaced where it is, keep opening the download in the browser.
const UPDATE_REPO = TV ? "sadirhossain0/nimbus-tv" : "sadirhossain0/nimbus";
// Tests only, never in the packaged app: a local stand-in for GitHub.
const UPDATE_TEST = !app.isPackaged && process.env.NIMBUS_UPDATE_TEST ? process.env.NIMBUS_UPDATE_TEST.replace(/\/$/, "") : "";
const UPDATE_KIND = process.env.NIMBUS_UPDATE_KIND || process.platform; // tests run the Windows path on Linux
// The Mac app to replace; a test names another than the one it runs.
const macApp = () => mac.installedApp((UPDATE_TEST && process.env.NIMBUS_UPDATE_APP) || app.getPath("exe"));
// The version that couldn't be put in place, if one couldn't.
const MAC_FAILED = () => path.join(app.getPath("userData"), "update-failed.txt");
let updating = null; // the download under way
let ready = null; // { kind, file, version } once verified

function updateKind() {
  if (!app.isPackaged && !UPDATE_TEST) return null;
  if (UPDATE_KIND === "win32") return "exe";
  if (UPDATE_KIND === "linux" && process.env.APPIMAGE) return "appimage";
  if (UPDATE_KIND === "darwin" && macApp()) return "mac";
  return null;
}

function trustedUrl(u) {
  try {
    const url = new URL(u);
    if (UPDATE_TEST) return u.startsWith(UPDATE_TEST + "/");
    return url.protocol === "https:" && /(^|\.)github\.com$|(^|\.)githubusercontent\.com$/.test(url.hostname);
  } catch {
    return false;
  }
}

function newer(a, b) {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0), pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

async function latestAsset(kind) {
  const api = UPDATE_TEST ? `${UPDATE_TEST}/repos/${UPDATE_REPO}/releases/latest` : `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
  const res = await net.fetch(api, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store" });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const r = await res.json();
  const version = String(r.tag_name || "").replace(/^v/, "");
  if (!newer(version, app.getVersion())) throw new Error("This is already the newest version.");
  // "<!-- needs: glibc 2.39, macos 13 -->" in its text (src/core/updates.ts): one that can't start mustn't take this one's place.
  const needs = kind === "appimage" ? /<!--\s*needs:[^>]*?glibc\s+([\d.]+)/i : kind === "mac" ? /<!--\s*needs:[^>]*?macos\s+([\d.]+)/i : null;
  const least = needs?.exec(r.body || "")?.[1];
  if (least && newer(least, systemVersion() || "0")) throw new Error(`This version needs a newer ${kind === "mac" ? "macOS" : "Linux"}.`);
  // One release can carry both apps (Nimbus-… and Nimbus-TV-… files): take this app's own.
  const tvFile = (n) => /(^|[-_ .])tv([-_ .]|$)/i.test(n);
  const assets = (r.assets || []).filter((a) => tvFile(a.name) === TV);
  const a = kind === "exe"
    ? assets.find((x) => /setup.*\.exe$/i.test(x.name)) || assets.find((x) => /\.exe$/i.test(x.name))
    : kind === "mac"
      ? assets.find((x) => /\.dmg$/i.test(x.name) && /arm64/i.test(x.name) === (process.arch === "arm64" || !!app.runningUnderARM64Translation))
      : assets.find((x) => /\.AppImage$/i.test(x.name) && /arm64|aarch64/i.test(x.name) === (process.arch === "arm64"));
  if (!a) throw new Error("This release has no file for this computer.");
  const sha = /^sha256:([0-9a-f]{64})$/i.exec(String(a.digest || ""))?.[1]?.toLowerCase();
  if (!sha) throw new Error("This release doesn't list a checksum, so it can't be checked.");
  if (!trustedUrl(a.browser_download_url)) throw new Error("Unexpected download address.");
  return { version, url: a.browser_download_url, size: a.size || 0, sha, name: a.name };
}

async function downloadUpdate(send) {
  const kind = updateKind();
  if (!kind) throw new Error("Updates can't install themselves here.");
  const a = await latestAsset(kind);
  if (ready && ready.version === a.version) return ready;
  if (kind === "mac" && (await fs.promises.readFile(MAC_FAILED(), "utf8").catch(() => "")) === a.version) throw new Error("The app couldn't be replaced last time.");
  // The AppImage is written next to the running one (same disk, so it can be swapped in one step).
  const dir = kind === "appimage" ? path.dirname(process.env.APPIMAGE) : path.join(app.getPath("temp"), `${TITLE.replace(/ /g, "-")}-update`);
  await fs.promises.mkdir(dir, { recursive: true });
  const file = kind === "appimage" ? path.join(dir, `.${path.basename(process.env.APPIMAGE)}.update`) : path.join(dir, a.name.replace(/[^\w.-]/g, "_"));
  const res = await net.fetch(a.url, { cache: "no-store" });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
  if (!trustedUrl(res.url || a.url)) throw new Error("Unexpected download address.");
  const total = Number(res.headers.get("content-length")) || a.size;
  const hash = crypto.createHash("sha256");
  const out = fs.createWriteStream(file, { mode: 0o755 });
  let got = 0, last = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      got += value.length;
      if (!out.write(value)) await new Promise((r) => out.once("drain", r));
      if (total && Date.now() - last > 200) { last = Date.now(); send(Math.min(0.99, got / total)); }
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
    if (hash.digest("hex") !== a.sha) throw new Error("The download didn't match its checksum, so it wasn't installed.");
  } catch (e) {
    out.destroy();
    await fs.promises.rm(file, { force: true });
    throw e;
  }
  if (kind === "mac") {
    try { await mac.stage(file, macApp(), a.version, systemVersion()); }
    finally { await fs.promises.rm(file, { force: true }); }
  }
  send(1);
  if (kind === "appimage") {
    // Swap the new AppImage in under the same name, so shortcuts keep working; this one keeps running.
    await fs.promises.chmod(file, 0o755);
    await fs.promises.rename(file, process.env.APPIMAGE);
  }
  ready = { kind, file, version: a.version };
  return ready;
}

function runInstaller(restart) {
  engine?.stopAll(); // a running ffmpeg.exe in the install folder would hold up the installer
  // The same switches electron-builder's own updater uses: --updated keeps the install folder and
  // "for me / for everyone" choice, /S installs without questions, --force-run starts the app after.
  const args = ["--updated", "/S", ...(restart ? ["--force-run"] : [])];
  const go = (cmd, a) => {
    const p = spawn(cmd, a, { detached: true, stdio: "ignore" });
    p.on("error", (e) => {
      if (cmd !== ready.file) return;
      if (e.code === "EACCES" || e.code === "UNKNOWN") go(path.join(process.resourcesPath, "elevate.exe"), [ready.file, ...args]);
      else shell.openPath(ready.file);
    });
    p.unref();
  };
  go(ready.file, args);
}

/** The new Mac app takes this one's place once this one has closed. */
function swapMacApp(open) {
  mac.swapAfterExit({ app: macApp(), version: ready.version, note: MAC_FAILED(), open });
}

let installOnQuit = false;
let engine = null; // the built-in video engine (engine.js)
let ota = null; // over-the-air updates of the screens (ota.js)
let watchdog = null;

/**
 * Opens the AppImage once this one has ended. Not with app.relaunch: what that starts may never gain
 * rights, and an AppImage has to (fusermount), or it can't open itself.
 */
function reopenAppImage(args) {
  const env = { ...process.env };
  // Without this one's own folder, which is gone by then.
  for (const k of ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"]) {
    if (!env[k] || !env.APPDIR) continue;
    env[k] = env[k].split(":").filter((d) => d && !d.startsWith(env.APPDIR)).join(":");
    if (!env[k]) delete env[k];
  }
  for (const k of ["APPDIR", "APPIMAGE", "ARGV0"]) delete env[k];
  // (3 to 9: one of them is what keeps this one's file open as long as anyone has it.)
  const script = 'exec 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- 9<&-; while kill -0 "$0" 2>/dev/null; do sleep 0.1; done; exec "$@"';
  spawn("/bin/sh", ["-c", script, String(process.pid), process.env.APPIMAGE, ...args], { detached: true, stdio: "ignore", cwd: app.getPath("home"), env }).unref();
}

/** Starts again on the newest version: a full update that's ready is installed first. */
function restartApp() {
  if (ready?.kind === "exe") { installOnQuit = false; runInstaller(true); app.quit(); return; }
  if (ready?.kind === "mac") { installOnQuit = false; swapMacApp(true); app.quit(); return; }
  // (With its window, also when this one was started hidden at login.)
  const args = process.argv.slice(1).filter((a) => a !== "--hidden");
  if (process.platform === "linux" && process.env.APPIMAGE) reopenAppImage(args);
  else app.relaunch({ args });
  app.quit();
}

/** The Mac's version, or the C library's on Linux. */
function systemVersion() {
  if (process.platform !== "linux") return process.getSystemVersion();
  try {
    process.report.excludeNetwork = true;
    return process.report.getReport().header.glibcVersionRuntime || "";
  } catch {
    return "";
  }
}

function updateIpc() {
  ipcMain.handle("system", () => systemVersion());
  ipcMain.handle("update:can", () => !!updateKind());
  if (updateKind() === "mac") mac.tidy(macApp()).catch(() => {});
  // Downloads and checks the full update in the background. Nothing interrupts: the page shows it's
  // ready, and it's installed when the app closes (Windows, Mac) or used from the next start (AppImage).
  ipcMain.handle("update:install", async (e) => {
    if (!updateKind()) return { ok: false, error: "unsupported" };
    if (updating) return { ok: false, error: "busy" };
    try {
      updating = downloadUpdate((p) => !e.sender.isDestroyed() && e.sender.send("update-progress", p));
      const r = await updating;
      if (r.kind !== "appimage") installOnQuit = true;
      tray?.refresh();
      return { ok: true, version: r.version, restarting: false };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    } finally {
      updating = null;
    }
  });
  ipcMain.handle("update:restart", () => restartApp());
  app.on("will-quit", () => {
    if (!installOnQuit || !ready) return;
    installOnQuit = false;
    if (ready.kind === "exe") runInstaller(false);
    else swapMacApp(false);
  });

  ipcMain.handle("ota:state", () => ({ level: NATIVE_LEVEL, version: ota.version(), pending: ota.pending() }));
  ipcMain.handle("ota:fetch", async (e) => {
    try {
      const r = await ota.fetch((p) => !e.sender.isDestroyed() && e.sender.send("ota-progress", p));
      tray?.refresh();
      return { ok: true, ...r };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });
  // The page started fine on the new screens: keep them.
  ipcMain.on("ota:booted", () => {
    clearTimeout(watchdog);
    watchdog = null;
    ota.booted();
  });
}

/** New screens get a while to say they started; if they don't, go back to the ones before. */
function startWatchdog() {
  if (!ota.live() || ota.live().ok) return;
  watchdog = setTimeout(() => {
    watchdog = null;
    if (!ota.live() || ota.live().ok) return;
    ota.rollback();
    win?.webContents.reloadIgnoringCache();
    startWatchdog();
  }, UPDATE_TEST && process.env.NIMBUS_OTA_WATCHDOG ? Number(process.env.NIMBUS_OTA_WATCHDOG) : 45000);
}

app.whenReady().then(() => {
  // Downloads normally show the usual "Save as" dialog; tests can save them automatically.
  if (process.env.NIMBUS_DOWNLOAD_DIR) {
    require("electron").session.defaultSession.on("will-download", (_e, item) => {
      item.setSavePath(path.join(process.env.NIMBUS_DOWNLOAD_DIR, item.getFilename()));
    });
  }
  ota = createOta({
    dir: path.join(app.getPath("userData"), "screens-update"),
    repo: UPDATE_REPO,
    tv: TV,
    level: NATIVE_LEVEL,
    shellVersion: app.getVersion(),
    fetch: (u, init) => net.fetch(u, init),
    api: UPDATE_TEST ? `${UPDATE_TEST}` : undefined,
    trusted: trustedUrl,
  });
  ota.boot();
  protocol.handle("nimbus", async (req) => {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/" || rel === "") rel = "/index.html";
    // /__stream/ is answered by the service worker; reaching here means it isn't ready yet.
    if (rel.startsWith("/__stream/")) return new Response("Not ready", { status: 503 });
    // Folder backup: a file in a backed-up folder (for video thumbnails), with byte ranges.
    if (rel.startsWith("/__local/") && !TV) return serveLocal(req, rel);
    // A newer version of the screens that came over the air, where it has the file.
    const fromOta = ota?.file(rel);
    const file = fromOta || path.resolve(WWW, "." + rel);
    // Must be inside WWW itself (a prefix check would also let www-tv through for www).
    const within = path.relative(WWW, file);
    if (!fromOta && (!within || within.startsWith("..") || path.isAbsolute(within))) return new Response("Forbidden", { status: 403 });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, { headers: { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-cache" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });

  if (!TV) {
    backupIpc();
    driveIpc();
    mirrorIpc({ app, ipcMain, dialog, shell, getWindow: () => win });
    backups().then((l) => l.forEach(watch));
  } else remoteIpc();
  updateIpc();
  secureIpc();
  engine = createEngine({ app, ipcMain, getWindow: () => win });
  if (TV) ipcMain.on("on-top", (_e, on) => stayOnTop(!!on));
  ipcMain.on("open-external", (_e, url) => openWeb(url));

  if (process.platform === "darwin") {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]));
  } else {
    Menu.setApplicationMenu(null);
  }
  if (!TV) {
    tray = require("./tray").createTray({
      app, ipcMain, title: TITLE, icon: logo,
      show: showWindow, restart: restartApp, updateReady: () => !!ready || !!ota.pending(),
    });
  }
  // The logo is light or dark like the system. From macOS 26 on the Mac does it itself, with the icon built into
  // the app (adhoc-sign.cjs). One set here would be gone the moment the app closes, and the Dock would flash.
  // (Elsewhere the picture of the app where it's kept stays the same.)
  const macDoesIt = process.platform === "darwin" && parseInt(process.getSystemVersion(), 10) >= 26 && fs.existsSync(path.join(process.resourcesPath, "Assets.car"));
  const relogo = () => {
    if (process.platform === "darwin") { if (!macDoesIt) app.dock?.setIcon(logo()); }
    else if (win && !win.isDestroyed()) win.setIcon(logo());
    tray?.relogo();
  };
  nativeTheme.on("updated", relogo);
  if (process.platform === "darwin") relogo();
  const hidden = !!tray?.startHidden();
  createWindow(!hidden);
  startWatchdog();
  // A click on the Mac's Dock icon (it also fires at launch, which mustn't open a window at login).
  const launched = Date.now();
  app.on("activate", () => (!hidden || Date.now() - launched > 3000) && showWindow());
});

// Opened again while it runs: its window comes up (it may be hidden in the tray).
app.on("second-instance", (_e, argv) => {
  if (app.isReady() && !argv.includes("--hidden")) showWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
