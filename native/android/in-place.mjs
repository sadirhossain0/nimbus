// Installs the native app over the one people use now, on a running emulator, and checks it carries on where that one was: the sign-in,
// the settings and the place on the home screen. The sign-in is made up, and the emulator has no network meanwhile.
//
// Needs the current app made debuggable (NIMBUS_DEBUGGABLE=1 android/build-apk.sh) and the new one with -PinPlace and an engine built
// with NIMBUS_RELEASE=1, signed with the same key. Neither is for anyone to install.
// Usage: node in-place.mjs OLD.apk NEW.apk NOTE.json [tv]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [old, now, noteFile, tv] = process.argv.slice(2);
const PKG = tv ? "app.nimbus.tv" : "app.nimbus.cloud";
const NS = tv ? "nimbustv" : "nimbus";
const adb = (...a) => execFileSync("adb", a, { encoding: "utf8", maxBuffer: 64e6 }).trim();
const maybe = (...a) => { try { return adb(...a); } catch { return ""; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const until = async (f, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) { const v = await f(); if (v) return v; } };
/** What people open from the home screen. */
const opens = () => adb("shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", PKG).split("\n").pop().trim();
const start = () => adb("shell", "am", "start", "-W", "-n", `${PKG}/app.nimbus.cloud.MainActivity`);
const stop = () => adb("shell", "am", "force-stop", PKG);
const inside = (...a) => maybe("shell", "run-as", PKG, ...a);
const kept = (file) => { try { return JSON.parse(inside("cat", `files/${file}`)); } catch { return null; } };
const giveUp = (why) => { console.log(maybe("logcat", "-d", "-b", "crash", "-t", "80")); throw new Error(why); };

adb("shell", "svc", "wifi", "disable");
adb("shell", "svc", "data", "disable");
// It restarts itself on a new phone, and Android ends every app that uses its fonts then (android/background-test.mjs).
maybe("shell", "pm", "disable-user", "--user", "0", "com.google.android.gms");
adb("install", "-r", "-g", old);
const before = opens();
/** The current app's page. The connection to it can end (Android ends an app now and then): then it's made again, and the log says why. */
let ws = null;
const connect = async () => {
  start();
  const pid = await until(() => maybe("shell", "pidof", PKG), 30_000);
  if (!pid) giveUp("The current app didn't start");
  const page = await until(async () => {
    maybe("forward", "tcp:9226", `localabstract:webview_devtools_remote_${pid}`);
    try { return (await (await fetch("http://127.0.0.1:9226/json")).json()).find((p) => p.type === "page" && p.webSocketDebuggerUrl); } catch { /* not up yet */ }
  }, 60_000);
  if (!page) giveUp("Couldn't reach the current app's page");
  const w = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { w.onopen = r; w.onerror = j; });
  ws = w;
};
const once = (expression) => new Promise((r, j) => {
  const late = setTimeout(() => j(new Error("no answer in 20 seconds")), 20_000);
  ws.onclose = () => { clearTimeout(late); j(new Error("the connection ended")); };
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) { clearTimeout(late); r(d.result?.result?.value); } };
  ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
});
const js = async (expression) => {
  for (let tries = 1; ; tries++) {
    try { if (ws?.readyState !== WebSocket.OPEN) await connect(); return await once(expression); }
    catch (e) {
      console.log(`     (${e.message ?? "the page can't be reached"}: ${maybe("logcat", "-d", "-b", "events,system,crash", "-t", "400").split("\n").filter((l) => l.includes(PKG) && /kill|died|crash|force/i.test(l)).slice(-4).join(" | ") || "the app's log says nothing"})`);
      if (tries === 3) giveUp("The current app's page can't be used");
      ws?.close();
      ws = null;
    }
  }
};
if (!await until(() => js("!!window.NimbusAndroid && NimbusAndroid.secureAvailable()"), 30_000)) giveUp("The current app's store isn't there");

// A sign-in that opens nothing (native/smoke/earlier), and what the current app really writes down beside it.
const at = Buffer.from("venus.web.telegram.org");
const session = "1" + Buffer.concat([Buffer.from([2, 0, at.length]), at, Buffer.from([1, 187]), Buffer.alloc(256, 7)]).toString("base64");
const note = JSON.parse(readFileSync(noteFile, "utf8"));
// As large as years of watching can make it.
note.names = { ...note.names, made: "x".repeat(600_000) };
const set = (name, value) => js(`NimbusAndroid.secureSet(${JSON.stringify(name)}, ${JSON.stringify(JSON.stringify(value))})`);
check(await set(`${NS}-telegram`, { apiId: 12345, apiHash: "made-up", session }) && await set(`${NS}-carry-telegram`, note), "the current app keeps a sign-in and a large note");
ws.onclose = null;
stop();
ws.close();

console.log(adb("install", "-r", now));
check(opens() === before, `it's in the same place on the home screen (${before})`);
start();
const took = await until(() => kept("carried.json"), 40_000);
check(took?.rest === true, `the new app took over what was there (${JSON.stringify(took)})`);
check(kept("settings.json")?.theme === note.prefs.s.theme, "with the settings");
if (tv) check(inside("ls", "files/tv-account").length > 0, "and the watch progress");
await sleep(8000);
maybe("shell", "uiautomator", "dump", "/sdcard/ui.xml");
const seen = maybe("exec-out", "cat", "/sdcard/ui.xml");
const texts = [...seen.matchAll(/ text="([^"]+)"/g)].map((m) => m[1]);
check(texts.length > 0 && !texts.some((t) => /sign in/i.test(t)), `and doesn't ask to sign in (${texts.slice(0, 12).join(" · ")})`);
check(!!maybe("shell", "pidof", PKG), "it's still running");

// Someone changes a setting: the next start doesn't bring the earlier one back.
stop();
inside("sed", "-i", `'s/"theme": *"${note.prefs.s.theme}"/"theme":"dark"/'`, "files/settings.json");
check(kept("settings.json")?.theme === "dark", "(another theme is chosen)");
start();
await sleep(8000);
check(kept("settings.json")?.theme === "dark", "the next start leaves the settings alone");
// Until it has connected once, what the earlier app left has to stay.
check(!!inside("ls", "-d", "app_webview"), "and the earlier app's own data is still there");
stop();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
