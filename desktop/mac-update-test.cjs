// A full update on a real Mac (CI). The app's own code (run from this folder, with a stand-in for GitHub) downloads
// the new disk image, checks it, and puts the new app where the last release is installed. Usage:
//   node mac-update-test.cjs <installed .app> <new .dmg> <new version>
// Needs playwright (npm i --no-save playwright). This folder's package.json must say an older version.
const { _electron: electron } = require("playwright");
const crypto = require("crypto"), fs = require("fs"), http = require("http"), os = require("os"), path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const [app, dmg, version] = process.argv.slice(2);
const tv = require("./package.json").nimbusFlavor === "tv";
const repo = tv ? "sadirhossain0/nimbus-tv" : "sadirhossain0/nimbus";
const exe = path.join(app, "Contents", "MacOS", path.basename(app, ".app"));
let bad = 0;
const check = (n, ok, d = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : ` [${String(d).slice(0, 500)}]`}`); if (!ok) bad++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, s = 40) => { for (let i = 0; i < s * 2; i++) { if (f()) return true; await sleep(500); } return !!f(); };
const plist = (key) => execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, path.join(app, "Contents", "Info.plist")], { encoding: "utf8" }).trim();
const running = () => spawnSync("pgrep", ["-f", exe], { encoding: "utf8" }).stdout.trim();
const hidden = () => fs.readdirSync(path.dirname(app)).filter((n) => n.startsWith(`.${path.basename(app)}`));

const sha = crypto.createHash("sha256").update(fs.readFileSync(dmg)).digest("hex");
let digest = sha;
const srv = http.createServer((q, r) => {
  const base = `http://127.0.0.1:${srv.address().port}`;
  if (q.url === `/repos/${repo}/releases/latest`) {
    r.setHeader("Content-Type", "application/json");
    return r.end(JSON.stringify({ tag_name: `v${version}`, body: "", assets: [{ name: path.basename(dmg), size: fs.statSync(dmg).size, digest: `sha256:${digest}`, browser_download_url: `${base}/${encodeURIComponent(path.basename(dmg))}` }] }));
  }
  r.setHeader("Content-Length", fs.statSync(dmg).size);
  fs.createReadStream(dmg).pipe(r);
});

async function start(name) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  const a = await electron.launch({
    args: [__dirname, `--user-data-dir=${data}`],
    env: { ...process.env, NIMBUS_UPDATE_TEST: `http://127.0.0.1:${srv.address().port}`, NIMBUS_UPDATE_APP: exe },
  });
  const page = await a.firstWindow();
  await page.waitForFunction(() => !!window.NimbusDesktop?.update);
  return { a, page };
}

(async () => {
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const before = plist("CFBundleShortVersionString");
  console.log(`installed: ${before}, new: ${version}`);

  let { a, page } = await start("wrong");
  check("the app can update itself here", await page.evaluate(() => window.NimbusDesktop.update.can()));
  digest = "0".repeat(64);
  const no = await page.evaluate(() => window.NimbusDesktop.update.install());
  check("a download that doesn't match its checksum is refused", !no.ok && /checksum/.test(no.error), JSON.stringify(no));
  digest = sha;
  await a.close();
  await sleep(1500);
  check("and the installed app is untouched", plist("CFBundleShortVersionString") === before && !hidden().length, hidden());

  ({ a, page } = await start("right"));
  const yes = await page.evaluate(() => window.NimbusDesktop.update.install());
  check("the new version downloads and passes its checks", yes.ok && yes.version === version, JSON.stringify(yes));
  check("the installed app stays as it is until this one closes", plist("CFBundleShortVersionString") === before);
  check("no disk image is left open", !/nimbus-update-/.test(execFileSync("hdiutil", ["info"], { encoding: "utf8" })));
  const closed = a.waitForEvent("close");
  await page.evaluate(() => { window.NimbusDesktop.update.restart(); }).catch(() => {});
  await closed;
  check("the new version is in the same place", await until(() => { try { return plist("CFBundleShortVersionString") === version; } catch { return false; } }));
  check("it opens by itself", await until(() => !!running()));
  await sleep(8000);
  check("and keeps running", !!running());
  check("its signature is whole", spawnSync("codesign", ["--verify", "--deep", "--strict", app]).status === 0);
  check("macOS has no reason to ask about it", !/quarantine/.test(spawnSync("xattr", [app], { encoding: "utf8" }).stdout));
  check("nothing is left over", !hidden().length, hidden());
  spawnSync("pkill", ["-f", exe]);
  srv.close();
  console.log(bad ? `${bad} failed` : "all passed");
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
