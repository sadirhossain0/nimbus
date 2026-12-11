// Checks over-the-air updates of the screens (ota.js) against a stand-in for GitHub, without Electron.
// Run: node desktop/ota-test.cjs   (needs the `zip` command)
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { createOta } = require("./ota");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ota-test-"));
let release = null; // what /releases/latest answers
const files = {}; // name -> Buffer
const server = http.createServer((req, res) => {
  if (req.url.endsWith("/releases/latest")) return res.end(JSON.stringify(release));
  const f = files[decodeURIComponent(req.url.slice(1))];
  if (!f) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-length", f.length);
  res.end(f);
});

/** A zip of a fake web app; `extra` adds or overrides files (name -> text). */
function bundle(version, native, extra = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, "src-"));
  const all = { "index.html": `<p>${version}</p>`, "assets/app.js": `console.log("${version}")`, "bundle.json": JSON.stringify({ version, native }), ...extra };
  for (const [n, t] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true });
    fs.writeFileSync(path.join(dir, n), t);
  }
  const out = path.join(tmp, `${version}-${Math.random()}.zip`);
  execFileSync("zip", ["-qr", out, "."], { cwd: dir });
  return fs.readFileSync(out);
}

function publish(version, native, buf, { tv = false, digest } = {}) {
  const name = `Nimbus-${tv ? "TV-" : ""}web-${version}-n${native}.zip`;
  files[name] = buf;
  release = {
    tag_name: `v${version}`,
    assets: [
      { name: `Nimbus-${version}.apk`, browser_download_url: `${base}/x.apk`, digest: "sha256:" + "0".repeat(64) },
      { name, size: buf.length, browser_download_url: `${base}/${name}`, digest: digest ?? "sha256:" + crypto.createHash("sha256").update(buf).digest("hex") },
    ],
  };
}

let base = "";
let n = 0, failed = 0;
async function check(name, fn) {
  n++;
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.stack || e}`);
  }
}
function eq(a, b, what) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

function app(dir, { shellVersion = "1.6.0", level = 1, tv = false } = {}) {
  return createOta({ dir, repo: "o/r", tv, level, shellVersion, fetch, api: base, trusted: (u) => u.startsWith(base + "/") });
}
const read = (o, rel) => { const f = o.file(rel); return f ? fs.readFileSync(f, "utf8") : null; };

server.listen(0, "127.0.0.1", async () => {
  base = `http://127.0.0.1:${server.address().port}`;

  await check("downloaded in the background, used from the next start", async () => {
    const dir = path.join(tmp, "a");
    let o = app(dir);
    eq(o.boot(), null, "nothing live at first");
    publish("1.7.0", 1, bundle("1.7.0", 1));
    let last = 0;
    eq(await o.fetch((p) => (last = p)), { status: "ready", version: "1.7.0" }, "fetch");
    eq(last, 1, "progress reaches 100%");
    eq(o.version(), "1.6.0", "still the old screens until a restart");
    eq(o.file("/index.html"), null, "nothing served from the update yet");
    o = app(dir); // restart
    o.boot();
    eq(o.version(), "1.7.0", "new screens after the restart");
    eq(read(o, "/index.html"), "<p>1.7.0</p>", "served from the update");
    eq(o.file("/engines/model.onnx"), null, "files it lacks come from the app itself");
    o.booted();
    o = app(dir);
    o.boot();
    eq(o.version(), "1.7.0", "kept once it said it started fine");
    eq(await o.fetch(), { status: "none" }, "up to date");
  });

  await check("only this app's zip (Nimbus TV takes Nimbus-TV-web-…)", async () => {
    const dir = path.join(tmp, "tv");
    publish("1.7.0", 1, bundle("1.7.0", 1));
    const o = app(dir, { tv: true });
    o.boot();
    eq(await o.fetch(), { status: "full", version: "1.7.0" }, "no TV zip: needs a full update");
  });

  await check("a wrong checksum is refused", async () => {
    const dir = path.join(tmp, "b");
    publish("1.7.0", 1, bundle("1.7.0", 1), { digest: "sha256:" + "1".repeat(64) });
    const o = app(dir);
    o.boot();
    let err = "";
    await o.fetch().catch((e) => (err = e.message));
    if (!/checksum/.test(err)) throw new Error(`expected a checksum error, got "${err}"`);
    eq(o.pending(), null, "nothing waiting");
  });

  await check("no checksum listed: refused", async () => {
    const dir = path.join(tmp, "b2");
    publish("1.7.0", 1, bundle("1.7.0", 1), { digest: "" });
    const o = app(dir);
    o.boot();
    let err = "";
    await o.fetch().catch((e) => (err = e.message));
    if (!/checksum/.test(err)) throw new Error(`expected a checksum error, got "${err}"`);
  });

  await check("a version that needs a newer app comes as a full update", async () => {
    const dir = path.join(tmp, "c");
    publish("1.8.0", 2, bundle("1.8.0", 2));
    const o = app(dir);
    o.boot();
    eq(await o.fetch(), { status: "full", version: "1.8.0" }, "fetch");
    eq(o.pending(), null, "nothing downloaded");
  });

  await check("screens that never start are rolled back and not tried again", async () => {
    const dir = path.join(tmp, "d");
    publish("1.7.0", 1, bundle("1.7.0", 1));
    let o = app(dir);
    o.boot();
    await o.fetch();
    o = app(dir); o.boot(); o.booted(); // 1.7.0 works
    publish("1.7.1", 1, bundle("1.7.1", 1));
    await o.fetch();
    o = app(dir); o.boot(); // 1.7.1 starts… and never says so
    eq(o.version(), "1.7.1", "tried once");
    o = app(dir); o.boot(); // a quick quit isn't enough to give up on it
    eq(o.version(), "1.7.1", "tried twice");
    o = app(dir); o.boot();
    eq(o.version(), "1.7.0", "back to the one that worked");
    eq(read(o, "/index.html"), "<p>1.7.0</p>", "its files");
    eq(await o.fetch(), { status: "none" }, "the broken version isn't fetched again");
  });

  await check("the watchdog can roll back straight away", async () => {
    const dir = path.join(tmp, "d2");
    publish("1.7.0", 1, bundle("1.7.0", 1));
    let o = app(dir);
    o.boot();
    await o.fetch();
    o = app(dir); o.boot();
    o.rollback();
    eq(o.version(), "1.6.0", "built-in screens");
    eq(o.file("/index.html"), null, "nothing from the update");
  });

  await check("a newer app drops older screens it had downloaded", async () => {
    const dir = path.join(tmp, "e");
    publish("1.7.0", 1, bundle("1.7.0", 1));
    let o = app(dir);
    o.boot();
    await o.fetch();
    o = app(dir); o.boot(); o.booted();
    o = app(dir, { shellVersion: "1.7.0" }); // full update to 1.7.0
    o.boot();
    eq(o.version(), "1.7.0", "version");
    eq(o.file("/index.html"), null, "built-in files win");
    if (fs.existsSync(path.join(dir, "live"))) throw new Error("old screens still on disk");
  });

  await check("paths that leave the folder are refused (zip slip)", async () => {
    const dir = path.join(tmp, "f");
    const evil = bundle("1.7.0", 1);
    // Rename an entry to ../ in both headers (same length keeps the zip valid).
    const bad = Buffer.from(evil.toString("latin1").split("assets/app.js").join("../../../x.js").replace(/^/, ""), "latin1");
    publish("1.7.0", 1, bad);
    const o = app(dir);
    o.boot();
    let err = "";
    await o.fetch().catch((e) => (err = e.message));
    if (!/Unsafe path/.test(err)) throw new Error(`expected an unsafe path error, got "${err}"`);
    if (fs.existsSync(path.join(dir, "..", "x.js")) || fs.existsSync(path.join(tmp, "x.js"))) throw new Error("wrote outside the folder");
    eq(o.pending(), null, "nothing waiting");
  });

  await check("a zip that doesn't match its release is refused", async () => {
    const dir = path.join(tmp, "g");
    publish("1.7.0", 1, bundle("1.6.9", 1));
    const o = app(dir);
    o.boot();
    let err = "";
    await o.fetch().catch((e) => (err = e.message));
    if (!/doesn't match/.test(err)) throw new Error(`expected a mismatch error, got "${err}"`);
  });

  await check("a download from somewhere else is refused", async () => {
    const dir = path.join(tmp, "h");
    publish("1.7.0", 1, bundle("1.7.0", 1));
    release.assets[1].browser_download_url = "http://example.invalid/x.zip";
    const o = app(dir);
    o.boot();
    let err = "";
    await o.fetch().catch((e) => (err = e.message));
    if (!/Unexpected download address/.test(err)) throw new Error(`got "${err}"`);
  });

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${n - failed}/${n} passed`);
  process.exit(failed ? 1 : 0);
});
