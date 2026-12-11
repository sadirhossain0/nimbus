// Plays videos this computer can't play by itself in the PACKAGED desktop app, through the bundled
// ffmpeg (CI, on Windows, Mac and Linux). Usage:
//   node engine-test.cjs <app executable> <nimbus|tv> <ffmpeg to make the samples with>
// Needs playwright (npm i --no-save playwright). Exits non-zero when a film doesn't play.
const { _electron: electron } = require("playwright");
const fs = require("fs"), path = require("path"), os = require("os"), { execFileSync } = require("child_process");
const [exe, flavor = "nimbus", ffmpeg = "ffmpeg"] = process.argv.slice(2);
const results = [];
const check = (n, ok, d = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  [" + String(d).slice(0, 600) + "]")); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The samples: what Telegram channels are full of, 20 s each.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "engine-"));
const src = ["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "20"];
const SAMPLES = [
  // [file name, title, encode args, must it go through the engine?]
  ["Plain.Film.2001.mp4", "Plain Film", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"], false],
  ["Dolby.Film.2002.mp4", "Dolby Film", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "ac3"], null],
  ["Dts.Film.2003.mkv", "Dts Film", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "dca", "-strict", "-2"], true],
  ["Divx.Film.2004.mp4", "Divx Film", ["-c:v", "mpeg4", "-q:v", "4", "-c:a", "aac"], true],
  ["Avi.Film.2005.avi", "Avi Film", ["-c:v", "mpeg4", "-vtag", "xvid", "-q:v", "4", "-c:a", "libmp3lame"], true],
  ["Hevc.Film.2006.mkv", "Hevc Film", ["-c:v", "libx265", "-x265-params", "log-level=error", "-pix_fmt", "yuv420p10le", "-c:a", "aac"], null],
  ["Ts.Film.2008.ts", "Ts Film", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-f", "mpegts"], null],
];
for (const [name, , args] of SAMPLES) execFileSync(ffmpeg, ["-v", "error", "-y", ...src, ...args, path.join(dir, name)], { stdio: "inherit" });

// What makes this ffmpeg build stop when looking inside a TS file (Linux CI crashed): printed only.
async function diagnose() {
  const http = require("http"), { spawn } = require("child_process");
  const file = path.join(dir, "Ts.Film.2008.ts");
  const size = fs.statSync(file).size;
  const srv = http.createServer((q, r) => {
    const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || "");
    const start = m ? Number(m[1]) : 0, end = m && m[2] ? Number(m[2]) : size - 1;
    r.writeHead(m ? 206 : 200, { "Content-Length": end - start + 1, "Accept-Ranges": "bytes", "Content-Type": "application/octet-stream", ...(m ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) });
    fs.createReadStream(file, { start, end }).pipe(r);
  });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${srv.address().port}/in`;
  let FORMATS = "mpegts";
  try { FORMATS = require(path.join(__dirname, "engine.js")).FORMATS; } catch { /* the TV copy runs from elsewhere */ }
  const tries = {
    "local file": ["-i", file],
    "local, one thread": ["-threads", "1", "-i", file],
    "local, no stream probing": ["-probesize", "32", "-analyzeduration", "0", "-i", file],
    "local, h264 only, decode 1 s": ["-i", file, "-an", "-t", "1", "-f", "null", "-"],
    "local, sound only": ["-vn", "-i", file, "-t", "1", "-f", "null", "-"],
    "Plain mp4, decode 1 s": ["-i", path.join(dir, "Plain.Film.2001.mp4"), "-t", "1", "-f", "null", "-"],
    "TS remuxed to mkv first": ["-i", path.join(dir, "Plain.Film.2001.mp4"), "-c", "copy", "-f", "mpegts", "-y", path.join(dir, "remux.ts")],
    "that remux, read back": ["-i", path.join(dir, "remux.ts")],
    "local, formats allowed": ["-format_whitelist", FORMATS, "-i", file],
    "http": ["-i", url],
    "http, protocols allowed": ["-protocol_whitelist", "http,tcp", "-i", url],
    "http, as the app does": ["-protocol_whitelist", "http,tcp", "-format_whitelist", FORMATS, "-i", url],
    "http, as the app does, -f mpegts": ["-protocol_whitelist", "http,tcp", "-format_whitelist", FORMATS, "-f", "mpegts", "-i", url],
    "http, formats allowed + mpegts only": ["-format_whitelist", "mpegts", "-i", url],
  };
  for (const [name, args] of Object.entries(tries)) {
    const r = await new Promise((ok) => {
      const p = spawn(ffmpeg, ["-hide_banner", "-nostdin", ...args], { stdio: ["ignore", "ignore", "pipe"] });
      let e = ""; p.stderr.on("data", (d) => (e += d));
      p.on("close", (code, sig) => ok(`${sig || "code " + code} ${/Input #0, ([^\n]*)/.exec(e)?.[1]?.slice(0, 60) || e.trim().split("\n").pop()?.slice(0, 120) || ""}`));
    });
    console.log(`ffmpeg check (${name}): ${r}`);
  }
  srv.close();
}

(async () => {
  await diagnose().catch((e) => console.log("ffmpeg check failed:", e.message));
  const app = await electron.launch({ executablePath: exe, args: ["--autoplay-policy=no-user-gesture-required", ...(process.platform === "linux" ? ["--no-sandbox"] : [])], env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "1" } });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text().slice(0, 400)}`));
  const ns = flavor === "tv" ? "nimbustv" : "nimbus";
  await page.evaluate((ns) => { localStorage.setItem(`${ns}-seen-version`, "99.0.0"); localStorage.setItem(`${ns}-find-skips`, "0"); }, ns);
  await page.reload(); await sleep(2000);
  check("the bundled engine is there", await page.evaluate(() => window.NimbusDesktop?.engine?.available?.()));
  await page.click("[data-testid=demo-button]");
  const files = SAMPLES.map((s) => path.join(dir, s[0]));
  if (flavor === "tv") {
    await page.waitForSelector("[data-testid=welcome-add]", { timeout: 60000 });
    await page.click("[data-testid=nav-add]");
    await page.click("[data-testid=add-cat-movies]");
    const [ch] = await Promise.all([page.waitForEvent("filechooser"), page.click("[data-testid=add-pick]")]);
    await ch.setFiles(files);
    await page.waitForSelector("[data-testid=add-item]");
    await page.click("[data-testid=add-start]");
    await page.waitForFunction(() => { const j = [...document.querySelectorAll("[data-testid=add-job]")]; return j.length && j.every((x) => x.dataset.stage === "done" || x.dataset.stage === "error"); }, null, { timeout: 300000 });
  } else {
    await page.waitForSelector("[data-testid=storage-card]", { timeout: 60000 });
    await page.click("[data-testid=upload-fab]");
    const [ch] = await Promise.all([page.waitForEvent("filechooser"), page.click("text=Upload files >> nth=-1")]);
    await ch.setFiles(files);
    await page.waitForFunction((n) => document.querySelector("[data-testid=file-count]")?.textContent?.startsWith(`${n} files`), SAMPLES.length, { timeout: 300000 });
    await page.click("[data-testid=nav-files]");
  }
  const VIDEO = flavor === "tv" ? "[data-testid=player] video" : "[data-testid=video]";
  const BOX = flavor === "tv" ? "[data-testid=player]" : "[data-testid=video-player]";
  for (const [name, title, , engine] of SAMPLES) {
    if (flavor === "tv") {
      await page.click("[data-testid=nav-movies]"); await sleep(500);
      await page.click(`[data-testid=tv-card][aria-label^="${title}"]`);
      await page.waitForSelector("[data-testid=hero-play]", { timeout: 20000 }); await sleep(400);
      await page.click("[data-testid=hero-play]");
    } else {
      await page.dblclick(`[data-testid=file-card]:has-text("${name}"), [data-testid=file-row]:has-text("${name}")`);
    }
    let s = null, err = "";
    const end = Date.now() + 60000;
    while (Date.now() < end) {
      s = await page.$eval(VIDEO, (v) => ({ src: v.currentSrc.slice(0, 120), t: v.currentTime, w: v.videoWidth, a: v.webkitAudioDecodedByteCount, err: v.error?.code })).catch(() => null);
      err = await page.$eval(BOX, (p) => (/can't play|couldn't be played|Can't play/i.test(p.textContent) ? p.textContent.slice(0, 300) : "")).catch(() => "");
      if (err || (s && s.t > 3 && s.w > 0 && s.a > 0)) break;
      await sleep(400);
    }
    const via = !!s?.src?.includes("127.0.0.1");
    const ok = s && s.t > 3 && s.w > 0 && s.a > 0 && !err;
    check(`${name}: picture and sound (${via ? "through the engine" : "as it is"})`, ok, JSON.stringify(s) + " " + err);
    if (!ok) console.log("  page said:\n  " + logs.filter((l) => !/^(log|debug)/.test(l)).slice(-8).join("\n  "));
    if (engine !== null) check(`${name}: ${engine ? "through the engine" : "as it is"}`, via === engine, s?.src);
    if (flavor === "tv") { await page.goBack(); } else { await page.click(`${BOX} [aria-label=Close]`); }
    await sleep(1000);
  }
  await page.screenshot({ path: path.join(process.env.SHOTS || dir, `engine-${flavor}-${process.platform}.png`) }).catch(() => {});
  await app.close();
  const p = results.filter(Boolean).length;
  console.log(`\n${p}/${results.length} passed`);
  process.exit(p === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
