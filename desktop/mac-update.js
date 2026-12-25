// Full updates on a Mac: takes the app out of the downloaded disk image, checks it, and puts it beside the
// installed one. The two change places once this one has closed, so nothing is replaced while it runs.
// Used by main.js, which has already checked the disk image's SHA-256 against the one GitHub lists.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, spawn } = require("child_process");

const run = (cmd, args) => new Promise((resolve, reject) =>
  execFile(cmd, args, { maxBuffer: 8 << 20 }, (e, out, err) => (e ? reject(new Error(String(err || e.message).trim().split("\n").pop())) : resolve(String(out).trim()))));

/** The .app this program runs from, if it can be replaced where it is; else null (the browser gets the update). */
function installedApp(exe) {
  const app = path.resolve(exe, "../../..");
  // Straight from the disk image, or from the hidden read-only copy macOS makes of an app that wasn't moved.
  if (!app.endsWith(".app") || app.startsWith("/Volumes/") || app.includes("/AppTranslocation/")) return null;
  try {
    fs.accessSync(app, fs.constants.W_OK);
    fs.accessSync(path.dirname(app), fs.constants.W_OK);
    return app;
  } catch {
    return null; // someone else's to change: an administrator put it there
  }
}

const beside = (app, what) => path.join(path.dirname(app), `.${path.basename(app)}.${what}`);
const staged = (app) => beside(app, "update");
const previous = (app) => beside(app, "old");
const remove = (p) => fs.promises.rm(p, { recursive: true, force: true });

/** Clears what an update that was never finished left behind. */
const tidy = (app) => Promise.all([remove(staged(app)), remove(previous(app))]);

const info = (app, key) => run("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, path.join(app, "Contents", "Info.plist")]);
const older = (a, b) => {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0);
  return false;
};

/** Gets the app in `dmg` ready next to `app`. Throws, leaving nothing behind, if it isn't the version it should be. */
async function stage(dmg, app, version, system) {
  const mount = await fs.promises.mkdtemp(path.join(os.tmpdir(), "nimbus-update-"));
  const next = staged(app);
  await tidy(app);
  try {
    await run("/usr/bin/hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount]);
    try {
      const name = (await fs.promises.readdir(mount)).find((n) => n.endsWith(".app"));
      if (!name) throw new Error("There's no app in the download.");
      await run("/usr/bin/ditto", [path.join(mount, name), next]); // keeps the links and the signature as they are
    } finally {
      await run("/usr/bin/hdiutil", ["detach", mount, "-force"]).catch(() => {});
      await fs.promises.rmdir(mount).catch(() => {});
    }
    if ((await info(next, "CFBundleIdentifier")) !== (await info(app, "CFBundleIdentifier"))) throw new Error("The download is a different app.");
    if ((await info(next, "CFBundleShortVersionString")) !== version) throw new Error("The download is a different version.");
    const least = await info(next, "LSMinimumSystemVersion").catch(() => "");
    if (least && older(system, least)) throw new Error(`This version needs macOS ${least} or newer.`);
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", next]);
  } catch (e) {
    await remove(next);
    throw e;
  }
}

// $0 the process to wait for, $1 the app, $2 the new one, $3 where the old one goes meanwhile, $4 the note
// that it failed, $5 the version, $6 what opens the app ("" to leave it closed).
const SWAP = `
while kill -0 "$0" 2>/dev/null; do sleep 0.1; done
if [ -d "$2" ] && rm -rf "$3" && mv "$1" "$3"; then
  if mv "$2" "$1"; then rm -rf "$3"; else rm -rf "$1"; mv "$3" "$1"; printf %s "$5" > "$4"; fi
else
  printf %s "$5" > "$4"
fi
[ -z "$6" ] || "$6" "$1"
`;

/**
 * Puts the new app in the old one's place as soon as this one has closed, and opens it if asked. If that
 * doesn't work the old one stays, and `note` gets the version, so it isn't tried over and over.
 */
function swapAfterExit({ app, version, note, open, pid = process.pid, opener = "/usr/bin/open" }) {
  spawn("/bin/sh", ["-c", SWAP, String(pid), app, staged(app), previous(app), note, version, open ? opener : ""], { detached: true, stdio: "ignore", cwd: "/" }).unref();
}

module.exports = { installedApp, stage, swapAfterExit, tidy, staged, previous };
