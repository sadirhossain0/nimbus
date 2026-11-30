// Nimbus desktop (Windows / Mac / Linux): the same web app in its own window.
// The same shell also runs Nimbus TV (movies & shows): the packaged package.json says which
// ("nimbusFlavor": "tv"), or NIMBUS_FLAVOR=tv when running from source.
//
// The app is served from nimbus://app/ — a private, "secure" scheme with service-worker
// support — so it keeps one stable origin (your login and library survive restarts)
// and video streaming works exactly like in the browser.
const { app, BrowserWindow, protocol, shell, ipcMain, Menu } = require("electron");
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
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, additionalArguments: MAC_INSET ? ["--nimbus-inset"] : [] },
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
    const file = path.normalize(path.join(WWW, rel));
    if (!file.startsWith(WWW)) return new Response("Forbidden", { status: 403 });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, { headers: { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-cache" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });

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
