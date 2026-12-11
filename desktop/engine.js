// The built-in video engine (desktop): plays videos the computer's own player can't, by converting
// them on the fly with the ffmpeg that ships inside the app.
//
// How a play works: the page probes the file (which formats are inside), and when it can't play it
// as it is, asks for a converted stream. ffmpeg reads the file from a small server on 127.0.0.1 that
// the page answers (the page has the Telegram connection), and writes a fragmented MP4 that the
// page's <video> plays from the same server. A jump restarts ffmpeg at the new time.
//
// The page only ever names a file key, its size, a mode, a start time and a sound track number:
// this file builds every ffmpeg argument. Only container formats are read (no playlists), and
// ffmpeg may only open the one address it's given.
const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");

// Containers ffmpeg may open. Playlist-like formats (HLS, DASH, concat…) aren't here: they could
// make ffmpeg fetch other addresses or files.
const FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,flv,asf,mpeg,ogg,rm,m4v,mpegvideo,h264,hevc,wav,mp3,aac,flac";
const CHUNK = 512 * 1024;

function ffmpegPath(app) {
  const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  if (app.isPackaged) return path.join(process.resourcesPath, "engine", exe);
  // Running from source: the bundled copy if prepare.js fetched one, else the system's (development).
  const os = { darwin: "mac", win32: "win", linux: "linux" }[process.platform];
  const local = path.join(__dirname, "engine", `${os}-${process.arch}`, exe);
  return process.env.NIMBUS_FFMPEG || (fs.existsSync(local) ? local : "ffmpeg");
}

function createEngine({ app, ipcMain, getWindow }) {
  const bin = ffmpegPath(app);
  // This computer's own ffmpeg, for files the bundled one can't read: the static Linux builds stop
  // (SIGSEGV) on every MPEG-TS file. Used only for those files.
  const systemBin = process.platform === "linux" ? ["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find((p) => p !== bin && fs.existsSync(p)) : undefined;
  const files = new Map(); // token → { key, size, sender }
  const runs = new Map(); // play id → { proc, offset: Promise<number> }
  const asks = new Map(); // range request id → resolve
  let askId = 0;
  let server = null;
  let port = 0;
  let encoders = null;

  const available = () => {
    try {
      return bin === "ffmpeg" || fs.existsSync(bin);
    } catch {
      return false;
    }
  };

  // ---- the page reads the file's bytes for ffmpeg ----
  ipcMain.on("engine:bytes", (_e, id, ok, data) => {
    const done = asks.get(id);
    if (!done) return;
    asks.delete(id);
    done(ok ? Buffer.from(data) : null);
  });
  function read(f, start, end) {
    if (f.sender.isDestroyed()) return Promise.resolve(null);
    const id = ++askId;
    return new Promise((resolve) => {
      asks.set(id, resolve);
      f.sender.send("engine-range", id, f.key, start, end);
      setTimeout(() => asks.delete(id) && resolve(null), 60000);
    });
  }

  function start() {
    if (server) return Promise.resolve();
    server = http.createServer(serve);
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => ((port = server.address().port), resolve())));
  }

  async function serve(q, r) {
    // Only this computer, only for this server's own address (no other site's page can reach it by name).
    if (q.headers.host !== `127.0.0.1:${port}`) return r.writeHead(403).end();
    const origin = q.headers.origin;
    if (origin && origin !== "nimbus://app") return r.writeHead(403).end();
    const u = new URL(q.url, `http://127.0.0.1:${port}`);
    const [, kind, token] = u.pathname.split("/");
    const f = files.get(token);
    if (!f) return r.writeHead(404).end();
    if (kind === "in") return input(f, q, r);
    if (kind === "out") return output(f, token, u, r);
    r.writeHead(404).end();
  }

  // ffmpeg reading the file: answered a piece at a time by the page.
  async function input(f, q, r) {
    const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || "");
    const s = m ? Number(m[1]) : 0;
    const e = m && m[2] ? Math.min(Number(m[2]), f.size - 1) : f.size - 1;
    if (s >= f.size) return r.writeHead(416, { "Content-Range": `bytes */${f.size}` }).end();
    r.writeHead(m ? 206 : 200, { "Accept-Ranges": "bytes", "Content-Type": "application/octet-stream", "Content-Length": e - s + 1, ...(m ? { "Content-Range": `bytes ${s}-${e}/${f.size}` } : {}) });
    let closed = false;
    r.on("close", () => (closed = true));
    for (let at = s; at <= e && !closed; ) {
      const to = Math.min(e, at + CHUNK - 1);
      const buf = await read(f, at, to + 1);
      if (!buf || closed) break;
      if (!r.write(buf)) await new Promise((ok) => r.once("drain", ok));
      at += buf.length;
      if (!buf.length) break;
    }
    r.end();
  }

  const inputUrl = (token) => `http://127.0.0.1:${port}/in/${token}`;
  const inputArgs = (token) => ["-protocol_whitelist", "http,tcp", "-format_whitelist", FORMATS, "-i", inputUrl(token)];

  async function videoEncoder() {
    if (!encoders) {
      encoders = await new Promise((resolve) => execFile(bin, ["-hide_banner", "-encoders"], { timeout: 15000 }, (_e, out) => resolve(String(out || ""))));
    }
    const has = (n) => new RegExp(`\\s${n}\\s`).test(encoders);
    // The computer's own video hardware first (fast, cool), else x264 at a quick setting.
    if (process.platform === "darwin" && has("h264_videotoolbox")) return ["-c:v", "h264_videotoolbox", "-b:v", "6M", "-realtime", "1"];
    if (has("libx264")) return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-tune", "zerolatency"];
    if (process.platform === "win32" && has("h264_mf")) return ["-c:v", "h264_mf", "-b:v", "6M"];
    return ["-c:v", "libopenh264", "-b:v", "6M"];
  }

  // The converted stream.
  async function output(f, token, u, r) {
    const id = String(u.searchParams.get("play") || "");
    const at = Math.max(0, Number(u.searchParams.get("t")) || 0);
    const mode = u.searchParams.get("mode") === "video" ? "video" : "sound";
    const track = Math.max(0, Math.min(63, Number(u.searchParams.get("a")) || 0));
    stop(id);
    const video = mode === "video"
      ? [...(await videoEncoder()), "-pix_fmt", "yuv420p", "-vf", "scale='min(1920,iw)':-2", "-g", "48"]
      : ["-c:v", "copy"];
    const args = [
      "-hide_banner", "-nostdin", "-loglevel", "info", "-debug_ts", // info: the packet log below needs it
      ...(at ? ["-ss", String(at)] : []),
      ...inputArgs(token),
      "-map", "0:v:0?", "-map", `0:a:${track}?`, "-sn", "-dn",
      ...video,
      "-c:a", "aac", "-b:a", "192k", "-ac", "2",
      "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "1000000",
      "pipe:1",
    ];
    const proc = spawn(f.bin || bin, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    // Where the picture really starts: a copied picture starts at the key frame before the time
    // asked for. ffmpeg's packet log names it.
    let gotOffset;
    const offset = new Promise((ok) => (gotOffset = ok));
    let log = "", seen = false;
    proc.stderr.on("data", (d) => {
      if (seen) return;
      log += String(d);
      const m = /demuxer -> ist_index:\d+(?::\d+)? type:video[^\n]*?pkt_pts_time:(-?[\d.]+)/.exec(log);
      if (m) {
        seen = true;
        log = "";
        gotOffset(mode === "video" ? at : Math.max(0, Number(m[1]) - (f.start || 0)));
      } else if (log.length > 200000) log = log.slice(-20000);
    });
    proc.on("exit", () => gotOffset(at));
    setTimeout(() => gotOffset(at), 8000); // no picture at all (a sound-only file): the time asked for
    runs.set(id, { proc, offset });
    // CORS for the app's page, so its sound effects (Night mode, Dialogue boost) can hear the stream.
    r.writeHead(200, { "Content-Type": "video/mp4", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "nimbus://app" });
    proc.stdout.pipe(r);
    r.on("close", () => {
      if (runs.get(id)?.proc === proc) stop(id);
      else proc.kill("SIGKILL");
    });
  }

  function stop(id) {
    const run = runs.get(id);
    if (!run) return;
    runs.delete(id);
    try {
      run.proc.kill("SIGKILL");
    } catch {
      /* gone */
    }
  }
  function stopAll() {
    for (const id of [...runs.keys()]) stop(id);
  }

  // ---- what's inside a file ----
  function parseProbe(text) {
    const out = { container: "", duration: 0, start: 0, video: null, audio: [], subs: [] };
    const c = /Input #0, ([^,\n]+(?:,[^,\n ]+)*), from/.exec(text);
    if (c) out.container = c[1];
    const d = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(text);
    if (d) out.duration = Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]);
    // Where the file's own clock starts (TS files often start at 1.4 s or hours in).
    const st = /Duration: [^\n]*?start: (-?[\d.]+)/.exec(text);
    if (st) out.start = Number(st[1]) || 0;
    for (const m of text.matchAll(/Stream #0:(\d+)(?:\[[^\]]*\])?(?:\((\w+)\))?: (Video|Audio|Subtitle): ([^\n]*)/g)) {
      const [, , lang, kind, rest] = m;
      const codec = rest.split(/[\s,(]/)[0];
      if (kind === "Video") {
        if (out.video || /attached pic/.test(rest)) continue;
        const prof = /^\w+ \(([^)]+)\)/.exec(rest)?.[1] || "";
        const size = /(\d{2,5})x(\d{2,5})/.exec(rest);
        const pix = /\b(yuv\w+|nv12|p010\w*|gray\w*|rgb\w*)\b/.exec(rest)?.[1] || "";
        out.video = { codec, profile: prof, pix, w: size ? Number(size[1]) : 0, h: size ? Number(size[2]) : 0 };
      } else if (kind === "Audio") {
        const ch = /(mono|stereo|5\.1|7\.1|\d+ channels)/.exec(rest)?.[1] || "";
        out.audio.push({ codec, lang: lang || "", channels: ch });
      } else {
        out.subs.push({ codec, lang: lang || "" });
      }
    }
    return out;
  }

  ipcMain.handle("engine:available", () => available());
  ipcMain.handle("engine:probe", async (e, key, size) => {
    if (!available()) return { ok: false, error: "no engine" };
    await start();
    const token = crypto.randomBytes(16).toString("hex");
    files.set(token, { key: String(key), size: Math.max(0, Number(size) || 0), sender: e.sender });
    const look = (exe) => new Promise((resolve) => {
      const p = spawn(exe, ["-hide_banner", "-nostdin", ...inputArgs(token)], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
      let s = "";
      p.stderr.on("data", (d) => (s += String(d)));
      p.on("close", (code, sig) => resolve({ text: s.trim() ? s : `ffmpeg stopped (${sig || `code ${code}`}) without saying why`, crashed: !!sig && sig !== "SIGKILL" }));
      p.on("error", (err) => resolve({ text: `error: ${err.message}`, crashed: false }));
      setTimeout(() => p.kill("SIGKILL"), 60000);
    });
    let { text, crashed } = await look(bin);
    if (crashed && systemBin) {
      console.warn(`[engine] the built-in ffmpeg stopped on this file; using ${systemBin}`);
      ({ text, crashed } = await look(systemBin));
      if (files.has(token)) files.get(token).bin = systemBin;
    }
    if (crashed && process.platform === "linux") text += "\nThe built-in video engine stopped on this file. Installing ffmpeg on this computer (for example: sudo apt install ffmpeg) lets Nimbus play it.";
    const info = parseProbe(text);
    files.get(token).start = info.start;
    if (!info.container) {
      files.delete(token);
      return { ok: false, error: (text.trim().split("\n").pop() || "couldn't read the file").slice(0, 200) };
    }
    return { ok: true, token, base: `http://127.0.0.1:${port}/out/${token}`, ...info };
  });

  // Where a converted stream's picture starts (seconds into the film).
  ipcMain.handle("engine:offset", async (_e, id) => {
    const run = runs.get(String(id));
    if (!run) return null;
    return Promise.race([run.offset, new Promise((ok) => setTimeout(() => ok(null), 30000))]);
  });
  ipcMain.handle("engine:stop", (_e, id) => stop(String(id)));
  ipcMain.handle("engine:forget", (_e, token) => {
    files.delete(String(token));
  });

  app.on("before-quit", stopAll);
  return { available, stopAll };
}

module.exports = { createEngine, FORMATS };
