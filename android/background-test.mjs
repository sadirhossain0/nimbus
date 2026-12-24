// Uploads in the background, in an Android emulator (CI): with another app in front and the screen off,
// an upload goes on at full speed behind a notification; the notification goes when it's done or when
// Nimbus is back in front; swiping Nimbus away stops it and says so. Uses the app's demo mode.
//
// Needs: a debuggable build (NIMBUS_DEBUGGABLE=1 android/build-apk.sh), a running emulator and adb.
// Usage: node android/background-test.mjs <apk>
import { execFileSync } from "node:child_process";

const [apk] = process.argv.slice(2);
const PKG = "app.nimbus.cloud";
const adb = (...a) => execFileSync("adb", a, { encoding: "utf8", maxBuffer: 64e6 }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let passed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  ok ? passed++ : failed++;
};
const until = async (f, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (await f()) return true;
  return false;
};
const service = () => /isForeground=true/.test(adb("shell", "dumpsys", "activity", "services", `${PKG}/.KeepGoing`));
/** The texts of Nimbus's notifications that are showing now. */
const notes = () => {
  const all = adb("shell", "dumpsys", "notification", "--noredact").split("Notification List:")[1]?.split(/\n  \S/)[0] || "";
  return all.split("NotificationRecord(").filter((n) => n.includes(`pkg=${PKG} `))
    .map((n) => ["title", "text", "progress"].map((k) => n.match(new RegExp(`android\\.${k}=\\w+ \\((.*)\\)`))?.[1] ?? "").join(" | "));
};
const launch = () => adb("shell", "am", "start", "-W", "-n", `${PKG}/.MainActivity`);

// On a new phone Google Play services soon restarts itself, and Android ends every app that's using its fonts at that
// moment, as the web view does. That isn't what's tested here, and Nimbus doesn't need it.
try { adb("shell", "pm", "disable-user", "--user", "0", "com.google.android.gms"); } catch (e) { console.log(`Play services stays on: ${e.message}`); }
adb("install", "-r", "-g", apk);
launch();
let pid = "";
await until(() => { try { pid = adb("shell", "pidof", PKG); } catch { /* not yet */ } return pid; }, 30_000);
if (!pid) throw new Error("The app didn't start");
// Just after it starts, a phone may still swap its own theme's files. Android then makes the windows of all open apps
// anew, which no app can turn down, and the page connected to below would be gone. So first it has to stay as it is.
const made = () => adb("logcat", "-d", "-b", "events").split("\n").filter((l) => /wm_on_create_called/.test(l) && l.includes(`${PKG}.MainActivity`)).length;
let [windows, since] = [made(), Date.now()];
await until(() => {
  const n = made();
  if (n !== windows) [windows, since] = [n, Date.now()];
  return Date.now() - since > 10_000;
}, 90_000);
console.log(`The phone has settled; the window was made ${windows} time(s)`);
let page;
await until(async () => {
  try {
    adb("forward", "tcp:9225", `localabstract:webview_devtools_remote_${pid}`);
    page = (await (await fetch("http://127.0.0.1:9225/json")).json()).find((p) => p.type === "page" && p.webSocketDebuggerUrl);
  } catch { /* WebView not up yet */ }
  return page;
}, 30_000);
if (!page) throw new Error("Couldn't reach the app's WebView");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
/** The part of the phone's log that says why something died. */
function showLog() {
  const log = adb("logcat", "-d", "-b", "main,system,crash,events").split("\n");
  console.log(log.filter((l) => /nimbus|AndroidRuntime|ForegroundService|FATAL|am_kill|am_proc_died|am_crash|am_anr|lowmemorykiller|killinfo|OutOfMemory|sandboxed_process|onRenderProcessGone/i.test(l)).slice(-200).map((l) => l.slice(0, 400)).join("\n"));
}
ws.onclose = () => {
  if (done) return;
  console.log("FAIL the app went away in the middle of the test");
  showLog();
  process.exit(1);
};
let done = false;
let seq = 0;
const waiting = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); }
};
async function js(expression) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
  const d = await new Promise((r) => waiting.set(id, r));
  if (d.result?.exceptionDetails) throw new Error(JSON.stringify(d.result.exceptionDetails).slice(0, 400));
  return d.result?.result?.value;
}
const upload = (name, mb, delay) => js(`(() => {
  localStorage.setItem("nimbus-demo-delay", "${delay}");
  const d = new DataTransfer();
  d.items.add(new File([new Uint8Array(${mb} * 1048576)], "${name}"));
  const i = document.querySelector("#nimbus-file-input");
  i.files = d.files;
  i.dispatchEvent(new Event("change", { bubbles: true }));
})()`);

await until(() => js(`!!document.querySelector("[data-testid=demo-button]")`), 30_000);
await js(`document.querySelector("[data-testid=demo-button]").click()`);
await until(() => js(`!!document.querySelector("#nimbus-file-input")`), 20_000);
await sleep(2000);

// 1. In the background with the screen off.
await upload("holiday.bin", 60, 1500);
await sleep(2500);
check(!service(), "in front: no service");
adb("shell", "input", "keyevent", "KEYCODE_HOME");
check(await until(service, 8000), "another app in front: the service runs");
adb("shell", "input", "keyevent", "KEYCODE_SLEEP");
await sleep(2000);
check(await until(async () => (await js("document.hidden")) === true, 8000), "the page counts as hidden");
// (Android shows such a notification up to 10 seconds late, so a quick look elsewhere doesn't flash one.)
await until(() => notes().length, 15_000);
const before = notes();
check(before.some((n) => n.includes("holiday.bin")), `the notification names the upload (${JSON.stringify(before)})`);
const ticks = await js(`new Promise((ok) => {
  let n = 0;
  const end = Date.now() + 10000;
  (function go() { n++; Date.now() < end ? setTimeout(go, 100) : ok(n); })();
})`);
check(ticks > 70, `timers keep time in the background (${ticks} of about 98 in 10 s)`);
const after = notes();
check(after.some((n) => n.includes("holiday.bin")) && after.join() !== before.join(), `the progress moves (${JSON.stringify(after)})`);
check(await until(() => notes().some((n) => n.includes("holiday.bin uploaded")), 120_000), "the upload finishes, and a notification says so");
check(await until(() => !service(), 40_000), "then the service stops");
adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
adb("shell", "wm", "dismiss-keyguard");
launch();
await sleep(1500);

// 2. Out and back again.
await upload("second.bin", 60, 4000);
await sleep(2000);
adb("shell", "input", "keyevent", "KEYCODE_HOME");
launch();
adb("shell", "input", "keyevent", "KEYCODE_HOME");
check(await until(service, 8000), "out, back and out again quickly: the service runs");
launch();
check(await until(() => !service(), 8000), "back in front: the service stops");
check(adb("shell", "pidof", PKG) === pid, "still the same app, nothing crashed");

// 3. Swiped away from the recent apps.
adb("shell", "input", "keyevent", "KEYCODE_HOME");
await until(service, 8000);
const task = adb("shell", "am", "stack", "list").match(new RegExp(`taskId=(\\d+): ${PKG}/`))?.[1];
done = true; // Android ends the app now
adb("shell", "am", "stack", "remove", task);
check(await until(() => notes().some((n) => n.includes("Nimbus was closed")), 10_000), `swiped away: a notification says it stopped (${JSON.stringify(notes())})`);
check(await until(() => !service(), 5000), "and the service is gone");
ws.close();
const log = adb("logcat", "-d").split("\n");
check(!log.some((l) => /FATAL EXCEPTION/.test(l)), "no crash in the log");
if (failed) showLog();
console.log(`\n${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);
