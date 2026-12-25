// Putting a new Mac app in the old one's place (desktop/mac-update.js), with folders standing in for the apps.
import { createRequire } from "module";
import { spawn, spawnSync } from "child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { delimiter, join } from "path";

const mac = createRequire(join(process.cwd(), "package.json"))("./desktop/mac-update.js");
let bad = 0;
const check = (name: string, ok: boolean, more: unknown = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${more}`}`); if (!ok) bad++; };
const wait = async (until: () => boolean) => { for (let i = 0; i < 100 && !until(); i++) await new Promise((r) => setTimeout(r, 50)); return until(); };

function folder(withNew = true) {
  const dir = mkdtempSync(join(tmpdir(), "mac update "));
  const app = join(dir, "Nimbus TV.app");
  const make = (p: string, v: string) => { mkdirSync(join(p, "Contents", "MacOS"), { recursive: true }); writeFileSync(join(p, "Contents", "version"), v); };
  make(app, "old");
  if (withNew) make(mac.staged(app), "new");
  const opener = join(dir, "opener");
  writeFileSync(opener, `#!/bin/sh\ncat "$1/Contents/version" > "${join(dir, "opened")}"\n`);
  chmodSync(opener, 0o755);
  return { dir, app, opener, note: join(dir, "note"), opened: join(dir, "opened"), version: () => readFileSync(join(app, "Contents", "version"), "utf8") };
}
const left = (dir: string) => readdirSync(dir).filter((n) => n.startsWith("."));

if (process.platform === "win32") console.log("not on Windows");
else {
  const f = folder();
  const running = spawn("sleep", ["30"], { stdio: "ignore" });
  mac.swapAfterExit({ app: f.app, version: "9.9.0", note: f.note, open: true, pid: running.pid, opener: f.opener });
  await new Promise((r) => setTimeout(r, 500));
  check("nothing changes while the app runs", f.version() === "old");
  running.kill();
  check("the new one is opened once the old one has closed", await wait(() => existsSync(f.opened) && readFileSync(f.opened, "utf8") === "new"));
  check("it's in the old one's place, with nothing left over", f.version() === "new" && !left(f.dir).length && !existsSync(f.note), left(f.dir));

  const gone = spawnSync("sh", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();
  const q = folder();
  mac.swapAfterExit({ app: q.app, version: "9.9.0", note: q.note, open: false, pid: gone, opener: q.opener });
  check("closed without a restart: replaced", await wait(() => q.version() === "new" && !left(q.dir).length));
  await new Promise((r) => setTimeout(r, 300));
  check("and stays closed", !existsSync(q.opened));

  const n = folder(false);
  mac.swapAfterExit({ app: n.app, version: "9.9.0", note: n.note, open: true, pid: gone, opener: n.opener });
  check("no new app there: the old one opens again", await wait(() => existsSync(n.opened) && readFileSync(n.opened, "utf8") === "old"));
  check("and the version is noted, so it isn't tried again", readFileSync(n.note, "utf8") === "9.9.0");

  // The second move fails: the old one has to come back.
  const b = folder();
  const bin = mkdtempSync(join(tmpdir(), "bin-"));
  const real = spawnSync("sh", ["-c", "command -v mv"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(bin, "mv"), `#!/bin/sh\ncase "$1" in *.update) exit 1;; esac\nexec ${real} "$@"\n`);
  chmodSync(join(bin, "mv"), 0o755);
  const PATH = process.env.PATH;
  process.env.PATH = bin + delimiter + PATH;
  mac.swapAfterExit({ app: b.app, version: "9.9.0", note: b.note, open: true, pid: gone, opener: b.opener });
  process.env.PATH = PATH;
  check("the swap fails halfway: the old one is back and opens", await wait(() => existsSync(b.opened) && readFileSync(b.opened, "utf8") === "old") && b.version() === "old");
  check("and that's noted too", readFileSync(b.note, "utf8") === "9.9.0");
  await mac.tidy(b.app);
  check("the next start clears what's left", !left(b.dir).length && b.version() === "old", left(b.dir));

  const exe = (app: string) => join(app, "Contents", "MacOS", "Nimbus TV");
  check("an app in a folder of one's own can be replaced", mac.installedApp(exe(b.app)) === b.app);
  check("one opened from the disk image can't", mac.installedApp("/Volumes/Nimbus/Nimbus.app/Contents/MacOS/Nimbus") === null);
  check("nor macOS's hidden copy", mac.installedApp("/private/var/folders/x/AppTranslocation/1/d/Nimbus.app/Contents/MacOS/Nimbus") === null);
  check("nor something that isn't an app", mac.installedApp("/usr/lib/nimbus/a/b/nimbus") === null);
}
console.log(bad ? `${bad} failed` : "all passed");
process.exit(bad ? 1 : 0);
