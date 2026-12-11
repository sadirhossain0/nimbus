// Puts ffmpeg (the built-in video engine's converter) where electron-builder packs it:
// engine/<os>-<arch>/ffmpeg[.exe], one per build target (the Mac build makes arm64 and x64 apps on
// one machine, so it fetches both). Each download is checked against a known SHA-256.
//
//   node fetch-engine.cjs                 this computer's platform
//   node fetch-engine.cjs mac-arm64 mac-x64
//
// The binaries are the static builds published by the ffmpeg-static project (release b6.1.1;
// Linux from b6.0, since the 6.1.1 Linux build crashes on every MPEG-TS file): Linux by John Van Sickle, Windows by Gyan Doshi, Mac by Helmut Tessarek / OSXExperts. They're
// GPL builds of FFmpeg, shipped as a separate program next to the app; FFmpeg's source is at
// https://ffmpeg.org/download.html (see engine/NOTICE.txt in the packaged app).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const BASE = "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/";
const BUILDS = {
  "mac-arm64": { file: "ffmpeg-darwin-arm64.gz", sha: "8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa" },
  "mac-x64": { file: "ffmpeg-darwin-x64.gz", sha: "929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106" },
  "win-x64": { file: "ffmpeg-win32-x64.gz", sha: "8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77" },
  "linux-x64": { file: "ffmpeg-linux-x64.gz", base: BASE.replace("b6.1.1", "b6.0"), sha: "17c1ae10b52ac499180679fe6ba77e17642390c4eedb0f1e3b0ac045da55128f" },
};
const OS = { darwin: "mac", win32: "win", linux: "linux" };

const NOTICE = `The video engine in this app is FFmpeg (https://ffmpeg.org), a separate program
licensed under the GNU General Public License version 3. Its source code is available at
https://ffmpeg.org/download.html, and the build used here is the static build published by
the ffmpeg-static project (https://github.com/eugeneware/ffmpeg-static, release b6.1.1; b6.0 on Linux).
`;

async function fetchOne(target) {
  const b = BUILDS[target];
  if (!b) throw new Error(`No engine build for ${target} (have: ${Object.keys(BUILDS).join(", ")})`);
  const dir = path.join(__dirname, "engine", target);
  const exe = path.join(dir, target.startsWith("win") ? "ffmpeg.exe" : "ffmpeg");
  const stamp = path.join(dir, ".sha256");
  if (fs.existsSync(exe) && fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8") === b.sha) return console.log(`engine ${target}: already here`);
  const res = await fetch((b.base || BASE) + b.file);
  if (!res.ok) throw new Error(`engine ${target}: download failed (${res.status})`);
  const gz = Buffer.from(await res.arrayBuffer());
  const got = crypto.createHash("sha256").update(gz).digest("hex");
  if (got !== b.sha) throw new Error(`engine ${target}: checksum mismatch (${got}), not used`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(exe, zlib.gunzipSync(gz), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "NOTICE.txt"), NOTICE);
  fs.writeFileSync(stamp, b.sha);
  console.log(`engine ${target}: ${(fs.statSync(exe).size / 1e6).toFixed(0)} MB, checked`);
}

(async () => {
  const want = process.argv.slice(2);
  const targets = want.length ? want : [`${OS[process.platform]}-${process.arch}`];
  for (const t of targets) await fetchOne(t);
})().catch((e) => {
  console.error(String(e.message || e));
  process.exit(1);
});
