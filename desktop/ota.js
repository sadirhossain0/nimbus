// Over-the-air updates of the app's screens (the web app), without a new installer.
//
// Each release carries a small zip of the web app: Nimbus-web-<version>-n<level>.zip (Nimbus TV:
// Nimbus-TV-web-…). <level> is the native level that version needs: what this shell offers the page
// (NATIVE_LEVEL in main.js). A version that needs more than this shell has comes as a full update.
//
// Folder (in the app's data folder):
//   next/ + next.json   downloaded and checked, used from the next start
//   live/ + live.json   in use; anything it lacks (the bundled engines) comes from the app itself
//   old/  + old.json    the one before, kept until the new one has started properly
//   bad.json            versions that failed to start: never tried again
//
// Safety: the zip is only taken from this app's own GitHub releases, its SHA-256 must match the one
// GitHub lists, every path in it must stay inside the folder, and a version that doesn't confirm
// it started (booted()) after two starts is rolled back, or straight away by the watchdog.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

function newer(a, b) {
  const pa = String(a).split(/[.-]/).map((x) => parseInt(x, 10) || 0), pb = String(b).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

const MAX_FILES = 5000;
const MAX_BYTES = 300 * 1024 * 1024;

/** Unpacks a zip (stored or deflated entries) into dir; refuses paths that leave it. */
function unzip(buf, dir) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a zip file.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > MAX_FILES) throw new Error("Too many files in the update.");
  const root = path.resolve(dir) + path.sep;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Damaged zip file.");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.includes("\\") || name.includes("\0") || path.isAbsolute(name) || /^[a-z]:/i.test(name)) throw new Error(`Unsafe path in the update: ${name}`);
    const out = path.resolve(dir, name);
    if (!(out + (name.endsWith("/") ? path.sep : "")).startsWith(root) || out + path.sep === root) throw new Error(`Unsafe path in the update: ${name}`);
    if (name.endsWith("/")) { fs.mkdirSync(out, { recursive: true }); continue; }
    total += size;
    if (total > MAX_BYTES) throw new Error("The update is too big.");
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("Damaged zip file.");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) }) : null;
    if (!data) throw new Error("Unsupported zip compression.");
    if (data.length !== size) throw new Error("Damaged zip file.");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
}

/**
 * @param {object} o
 * @param {string} o.dir      where bundles live (in the app's data folder)
 * @param {string} o.repo     owner/name on GitHub
 * @param {boolean} o.tv      Nimbus TV (takes the Nimbus-TV-web-… zip)
 * @param {number} o.level    this shell's native level
 * @param {string} o.shellVersion  the version built into the app
 * @param {(url: string, init?: object) => Promise<Response>} o.fetch
 * @param {string} [o.api]    GitHub API base (tests point it at a stand-in)
 * @param {(u: string) => boolean} o.trusted  is this a download address we accept
 */
function createOta(o) {
  const api = o.api || "https://api.github.com";
  const at = (n) => path.join(o.dir, n);
  const readJson = (n, d) => { try { return JSON.parse(fs.readFileSync(at(n), "utf8")); } catch { return d; } };
  const writeJson = (n, v) => { fs.mkdirSync(o.dir, { recursive: true }); fs.writeFileSync(at(n) + ".tmp", JSON.stringify(v)); fs.renameSync(at(n) + ".tmp", at(n)); };
  const rm = (n) => fs.rmSync(at(n), { recursive: true, force: true });
  const has = (n) => fs.existsSync(at(n));
  let live = null; // { version, native, ok, tries } of the bundle in use this run, else null
  let fetching = null;

  function markBad(version) {
    const bad = readJson("bad.json", []);
    if (!bad.includes(version)) writeJson("bad.json", [...bad, version].slice(-20));
  }

  /** Back to the one before (or to what's built in) after `live` failed to start. */
  function rollback() {
    const v = readJson("live.json", null);
    if (v) markBad(v.version);
    rm("live"); rm("live.json");
    const old = readJson("old.json", null);
    if (old && old.ok && has("old") && newer(old.version, o.shellVersion)) {
      fs.renameSync(at("old"), at("live"));
      fs.renameSync(at("old.json"), at("live.json"));
    } else { rm("old"); rm("old.json"); }
    live = readJson("live.json", null);
    return live;
  }

  /** Called once at start, before the first page loads. Returns the bundle in use, if any. */
  function boot() {
    try {
      fs.mkdirSync(o.dir, { recursive: true });
      rm("incoming");
      const next = readJson("next.json", null);
      if (next && has("next")) {
        rm("old"); rm("old.json");
        if (has("live")) { fs.renameSync(at("live"), at("old")); fs.renameSync(at("live.json"), at("old.json")); }
        fs.renameSync(at("next"), at("live"));
        writeJson("live.json", { version: next.version, native: next.native, ok: false, tries: 0 });
      }
      rm("next"); rm("next.json");
      live = readJson("live.json", null);
      if (!live || !has("live")) { rm("live"); rm("live.json"); live = null; return null; }
      // A full update brought a newer (or the same) app: what's built in wins.
      if (!newer(live.version, o.shellVersion) || live.native > o.level) {
        rm("live"); rm("live.json"); rm("old"); rm("old.json"); live = null; return null;
      }
      if (!live.ok) {
        // Started twice and never said it was fine (one quick quit isn't enough to give up on it).
        if (live.tries >= 2) return rollback();
        live.tries++;
        writeJson("live.json", live);
      }
      return live;
    } catch {
      live = null;
      return null;
    }
  }

  /** The page started fine with this bundle. */
  function booted() {
    if (!live || live.ok) return;
    live.ok = true;
    writeJson("live.json", live);
    rm("old"); rm("old.json");
  }

  /** The file to serve for a path inside the app, from the live bundle; null to use the built-in one. */
  function file(rel) {
    if (!live) return null;
    const base = path.resolve(at("live"));
    const f = path.normalize(path.join(base, rel));
    if (!f.startsWith(base + path.sep)) return null;
    return fs.existsSync(f) && fs.statSync(f).isFile() ? f : null;
  }

  /** The version the page runs now: the live bundle's, or the built-in one. */
  const version = () => (live ? live.version : o.shellVersion);

  /** What's waiting for the next start, if anything. */
  const pending = () => { const n = readJson("next.json", null); return n && has("next") ? n.version : null; };

  async function latest() {
    const res = await o.fetch(`${api}/repos/${o.repo}/releases/latest`, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store" });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const r = await res.json();
    const v = String(r.tag_name || "").replace(/^v/, "");
    const re = new RegExp(`^Nimbus-${o.tv ? "TV-" : ""}web-${v.replace(/\./g, "\\.")}-n(\\d+)\\.zip$`, "i");
    const a = (r.assets || []).find((x) => re.test(x.name));
    return { version: v, asset: a, native: a ? Number(re.exec(a.name)[1]) : 0 };
  }

  /**
   * Gets the newest version's screens ready for the next start.
   * → { status: "ready", version } | { status: "none" } | { status: "full", version } (needs a new app)
   */
  async function fetchUpdate(progress = () => {}) {
    if (fetching) return fetching;
    fetching = (async () => {
      const r = await latest();
      const have = [o.shellVersion, version(), pending()].filter(Boolean).reduce((a, b) => (newer(b, a) ? b : a));
      if (!newer(r.version, have)) return pending() ? { status: "ready", version: pending() } : { status: "none" };
      if (readJson("bad.json", []).includes(r.version)) return { status: "none" };
      if (!r.asset || r.native > o.level) return { status: "full", version: r.version };
      const sha = /^sha256:([0-9a-f]{64})$/i.exec(String(r.asset.digest || ""))?.[1]?.toLowerCase();
      if (!sha) throw new Error("This release doesn't list a checksum, so it can't be checked.");
      if (!o.trusted(r.asset.browser_download_url)) throw new Error("Unexpected download address.");
      const res = await o.fetch(r.asset.browser_download_url, { cache: "no-store" });
      if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
      if (res.url && !o.trusted(res.url)) throw new Error("Unexpected download address.");
      const total = Number(res.headers.get("content-length")) || r.asset.size || 0;
      const parts = [];
      let got = 0, last = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(Buffer.from(value));
        got += value.length;
        if (got > MAX_BYTES) throw new Error("The update is too big.");
        if (total && Date.now() - last > 200) { last = Date.now(); progress(Math.min(0.99, got / total)); }
      }
      const buf = Buffer.concat(parts);
      if (crypto.createHash("sha256").update(buf).digest("hex") !== sha) throw new Error("The download didn't match its checksum, so it wasn't used.");
      rm("incoming");
      try {
        unzip(buf, at("incoming"));
        const meta = JSON.parse(fs.readFileSync(path.join(at("incoming"), "bundle.json"), "utf8"));
        if (meta.version !== r.version || Number(meta.native) !== r.native) throw new Error("The update doesn't match its release.");
        if (!fs.existsSync(path.join(at("incoming"), "index.html"))) throw new Error("The update is incomplete.");
        rm("next"); rm("next.json");
        fs.renameSync(at("incoming"), at("next"));
        writeJson("next.json", { version: r.version, native: r.native });
      } catch (e) {
        rm("incoming");
        throw e;
      }
      progress(1);
      return { status: "ready", version: r.version };
    })();
    try {
      return await fetching;
    } finally {
      fetching = null;
    }
  }

  return { boot, booted, rollback, file, version, pending, fetch: fetchUpdate, live: () => live };
}

module.exports = { createOta, unzip, newer };
