// Nimbus in the tray (the icons by the clock; the menu bar on a Mac): when it's turned on in Settings,
// closing the window only hides it, so folder backup, uploads and the drive carry on. Nimbus can
// also start by itself, without a window, when you log in. Off until turned on. (Not in Nimbus TV.)
const { Tray, Menu, nativeImage } = require("electron");
const fs = require("fs");
const path = require("path");

const HIDDEN = "--hidden";
const MAC = process.platform === "darwin";
const LINUX = process.platform === "linux";

/**
 * `show`: bring the window up (making it if needed); `restart`: start again on the newest version;
 * `updateReady`: whether there's one waiting; `icon()`: the app's picture.
 */
function createTray({ app, ipcMain, show, restart, updateReady, icon, title }) {
  const file = path.join(app.getPath("userData"), "tray.json");
  // Linux has no setting for this: a small file in the autostart folder.
  const autostart = path.join(process.env.XDG_CONFIG_HOME || path.join(app.getPath("home"), ".config"), "autostart", "nimbus.desktop");
  let keep = false;
  let tray = null;
  let status = "";
  let quitting = false;
  try {
    keep = JSON.parse(fs.readFileSync(file, "utf8")).keep === true;
  } catch {
    /* not turned on yet */
  }

  function image() {
    const src = nativeImage.createFromPath(icon());
    const px = MAC ? 18 : LINUX ? 24 : 16;
    const img = nativeImage.createEmpty();
    for (const s of [1, 1.5, 2, 3]) {
      const n = Math.round(px * s);
      img.addRepresentation({ scaleFactor: s, width: n, height: n, buffer: src.resize({ width: n, height: n, quality: "best" }).toPNG() });
    }
    return img;
  }
  function refresh() {
    if (!tray) return;
    tray.setToolTip(status ? `${title} · ${status}` : title);
    tray.setContextMenu(Menu.buildFromTemplate([
      ...(status ? [{ label: status, enabled: false }, { type: "separator" }] : []),
      { label: `Open ${title}`, click: show },
      ...(updateReady() ? [{ label: "Restart to update", click: restart }] : []),
      { type: "separator" },
      { label: `Quit ${title}`, click: () => app.quit() },
    ]));
  }
  function place() {
    if (keep && !tray) {
      try {
        tray = new Tray(image());
        if (!MAC) tray.on("click", show); // (on a Mac a click opens the menu)
        refresh();
      } catch (e) {
        console.error("No tray here:", e);
        tray = null;
      }
    } else if (!keep && tray) {
      tray.destroy();
      tray = null;
    }
  }

  const launch = () => ({ path: process.execPath, args: [HIDDEN] });
  function atLogin() {
    if (LINUX) return fs.existsSync(autostart);
    const s = app.getLoginItemSettings(MAC ? undefined : launch());
    return MAC ? s.openAtLogin : s.executableWillLaunchAtLogin;
  }
  function setAtLogin(on) {
    if (!LINUX) return app.setLoginItemSettings({ openAtLogin: on, ...(MAC ? {} : launch()) });
    if (!on) return fs.rmSync(autostart, { force: true });
    // In quotes, with what the desktop-entry rules want escaped.
    const cmd = (process.env.APPIMAGE || process.execPath).replace(/[\\"`$]/g, "\\$&").replace(/\\/g, "\\\\").replace(/%/g, "%%");
    fs.mkdirSync(path.dirname(autostart), { recursive: true });
    fs.writeFileSync(autostart, `[Desktop Entry]\nType=Application\nName=${title}\nExec="${cmd}" ${HIDDEN}\nX-GNOME-Autostart-enabled=true\n`);
  }

  const state = () => ({ keep: keep && !!tray, login: atLogin() });
  ipcMain.handle("tray:get", () => state());
  ipcMain.handle("tray:set", (_e, patch) => {
    if (typeof patch?.keep === "boolean") {
      keep = patch.keep;
      place();
      if (keep && !tray) keep = false;
      fs.writeFileSync(file, JSON.stringify({ keep }));
      if (!keep && atLogin()) setAtLogin(false);
    }
    if (typeof patch?.login === "boolean" && (keep || !patch.login)) setAtLogin(patch.login);
    return state();
  });
  ipcMain.on("tray:status", (_e, text) => {
    status = String(text).slice(0, 120);
    refresh();
  });
  app.on("before-quit", () => (quitting = true));
  app.on("will-quit", () => tray?.destroy());

  place();
  return {
    refresh,
    /** The logo is the other one now. */
    relogo: () => tray?.setImage(image()),
    /** Started by the computer at login: no window, just the icon. */
    startHidden: () => !!tray && (process.argv.includes(HIDDEN) || (MAC && app.getLoginItemSettings().wasOpenedAtLogin)),
    /** Closing this window hides it while the app stays in the tray. */
    guard(win) {
      win.on("close", (e) => {
        if (!tray || quitting) return;
        e.preventDefault();
        // The page stops what's playing.
        win.webContents.send("tray-hidden");
        // (A full-screen window on a Mac has to leave it first, or a black screen stays.)
        if (MAC && win.isFullScreen()) {
          win.once("leave-full-screen", () => win.hide());
          win.setFullScreen(false);
        } else win.hide();
      });
      // Windows is shutting down or logging off: don't stand in the way.
      win.on("query-session-end", () => (quitting = true));
    },
  };
}

module.exports = { createTray, HIDDEN };
