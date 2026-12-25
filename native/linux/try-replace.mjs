// The AppImage people use now replaces itself with the native one, with its own updater: it's told GitHub is on this computer.
// NEW can be one of the current app too (next-appimage.sh).
//   xvfb-run dbus-run-session -- node try-replace.mjs OLD.AppImage NEW.AppImage owner/repo COMMAND
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";

const [old, fresh, repo, command] = process.argv.slice(2);
const home = fs.mkdtempSync(path.join(os.tmpdir(), "replace-"));
const app = path.join(home, `${command}.AppImage`);
fs.copyFileSync(old, app);
fs.chmodSync(app, 0o755);
execFileSync(app, ["--appimage-extract", "resources/app.asar"], { cwd: home });
const starts = fs.readFileSync(`${home}/squashfs-root/resources/app.asar`, "latin1").includes("function reopenAppImage");
const sha = (f) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, seconds, ask) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(500)) { const a = await ask().catch(() => null); if (a) return a; }
  throw new Error(what);
}

// The stand-in for GitHub: one release, with the new AppImage in it.
const [key, cert] = [path.join(home, "key.pem"), path.join(home, "cert.pem")];
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=github.com", "-keyout", key, "-out", cert], { stdio: "ignore" });
const name = `${repo.endsWith("-tv") ? "Nimbus-TV" : "Nimbus"}-99.0.0-linux-x86_64.AppImage`;
const at = `/${repo}/releases/download/v99.0.0/${name}`;
let given = 0;
const github = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (q, r) => {
  if (q.headers.host === "api.github.com" && q.url === `/repos/${repo}/releases/latest`) {
    r.setHeader("content-type", "application/json");
    return r.end(JSON.stringify({ tag_name: "v99.0.0", body: "<!-- needs: glibc 2.39, macos 13 -->", assets: [{ name, size: fs.statSync(fresh).size, digest: `sha256:${sha(fresh)}`, browser_download_url: `https://github.com${at}` }] }));
  }
  if (q.headers.host === "github.com" && q.url === at) { given++; r.setHeader("content-length", fs.statSync(fresh).size); return fs.createReadStream(fresh).pipe(r); }
  r.statusCode = 404;
  r.end();
});
await new Promise((r) => github.listen(0, "127.0.0.1", r));

// What runs out of an AppImage of this test, by the program's own file.
const running = () => fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).flatMap((p) => {
  try {
    if (!fs.readFileSync(`/proc/${p}/environ`, "utf8").split("\0").includes(`HOME=${home}`)) return [];
    return [{ pid: +p, exe: fs.readlinkSync(`/proc/${p}/exe`) }];
  } catch { return []; }
});
// Electron hides its processes from the person it runs for, but not the one that keeps its AppImage open.
let first = [];
const fromNew = () => running().filter((p) => p.exe.endsWith(`/usr/bin/${command}`) || (p.exe === app && !first.includes(p.pid)));
let said = "", why = "";
try {
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: `${home}/config`, XDG_DATA_HOME: `${home}/data`, XDG_CACHE_HOME: `${home}/cache` };
  const p = spawn(app, ["--no-sandbox", "--password-store=basic", "--remote-debugging-port=0", "--no-proxy-server", "--ignore-certificate-errors", `--host-resolver-rules=MAP * 127.0.0.1:${github.address().port}`], { env, detached: true });
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (said += d));
  const port = await until("the current app didn't start", 90, async () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(said)?.[1]);
  first = running().map((p) => p.pid);
  const page = await until("the current app shows no page", 60, async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page" && !/^(devtools|about):/.test(t.url)));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error("the current app's page can't be reached")); });
  const asked = [];
  ws.onmessage = (m) => { const a = JSON.parse(m.data); if (a.id !== undefined) asked[a.id]?.(a.result?.result?.value); };
  const run = (expression) => new Promise((r) => {
    const id = asked.push(r) - 1;
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  if (!(await until("the current app has no updater", 30, () => run("window.NimbusDesktop?.update.can()")))) throw new Error("it can't update itself here");
  // It may be fetching already, by itself.
  const got = await until("it didn't fetch the new one", 120, async () => { const a = JSON.parse(await run("window.NimbusDesktop.update.install().then(JSON.stringify)")); if (!a.ok) why = a.error; return a.ok && a; });
  if (got.version !== "99.0.0" || !given || sha(app) !== sha(fresh)) throw new Error("the new one isn't in its place");
  console.log("The current app fetched the new one and put it in its place");
  void run("window.NimbusDesktop.update.restart()");
  let [now] = await until("", 30, async () => fromNew().length && fromNew()).catch(() => []);
  if (!now) {
    // Up to 1.12.0 it can't start an AppImage again, whichever it is: then the person opens it.
    if (starts) throw new Error("the new one didn't start");
    if (running().length) throw new Error("the current app didn't end");
    console.log("It ended, and didn't start the new one: opened by hand");
    spawn(app, ["--no-sandbox"], { env, detached: true, stdio: "ignore" });
    [now] = await until("the new one doesn't start by hand either", 60, async () => fromNew().length && fromNew());
  }
  await wait(10000);
  const left = running().filter((x) => !fromNew().some((y) => y.pid === x.pid));
  if (!fromNew().length) throw new Error("the new one ended by itself");
  if (left.some((x) => first.includes(x.pid))) throw new Error(`the current app is still running: ${left.map((x) => x.exe).join(", ")}`);
  if (running().some((x) => x.exe.endsWith("(deleted)"))) throw new Error("the file from before is still open");
  console.log(`The new one runs: ${now.exe}`);
} catch (e) {
  console.log(said.slice(-6000));
  console.log(running());
  console.log(`Failed: ${e.message}${why && ` (last: ${why})`}`);
  process.exitCode = 1;
} finally {
  for (const p of running()) try { process.kill(p.pid, "SIGKILL"); } catch {}
  github.close();
  await wait(1000);
  try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
  process.exit();
}
