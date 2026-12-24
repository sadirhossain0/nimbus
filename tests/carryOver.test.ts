// What this app writes down for the native apps that take its place: only into the protected store, and gone after signing out.
import { createRequire } from "module";
import { existsSync, readFileSync, writeFileSync } from "fs";
(globalThis as any).require = createRequire(import.meta.url); // Telegram's library asks for Node's own parts
// No database here: reading one fails, as it can on a device.
(globalThis as any).indexedDB = { open: () => { const r: any = { error: new Error("none") }; setTimeout(() => r.onerror?.()); return r; } };
const mem = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};
const vault = new Map<string, string>();
let works = true;
let writes = 0;
const secure = {
  available: () => true,
  get: (n: string) => vault.get(n) ?? null,
  // The names the desktop and Android apps accept.
  set: (n: string, v: string) => (works && /^[A-Za-z0-9_-]{1,40}-telegram$/.test(n) ? (writes++, vault.set(n, v), true) : false),
  remove: (n: string) => void vault.delete(n),
};
(globalThis as any).window = Object.assign(globalThis, { NimbusDesktop: { platform: "linux", secure }, addEventListener: () => {}, location: { href: "" } });
(globalThis as any).document ??= { addEventListener: () => {}, documentElement: { style: {} } };

// The same answers every time: the note is also what the native engine's test reads (native/core/tests/earlier.rs).
Date.now = () => 1_766_000_000_000;
crypto.getRandomValues = ((a: Uint8Array) => a.map((_, i) => (a[i] = i * 7 + 1))) as never;
const vector = new URL("../native/core/tests/vectors/carry.json", import.meta.url);

let failed = 0;
const ok = (c: unknown, m: string) => { if (c) console.log("ok  ", m); else { failed++; console.log("FAIL", m); } };

(async () => {
  mem.set("nimbus-drive", '{"on":true,"token":"secret-address","port":4918}');
  mem.set("nimbus-camera", '{"on":true,"cloud":"/Phone"}');
  mem.set("nimbus-photoai", '{"on":true}');
  const { CARRY, installCarryOver, keepCarry } = await import("../src/core/carryOver");
  const { useLibrary } = await import("../src/core/library");
  const { useSettings } = await import("../src/core/settings");
  const { setPin, useSecurity } = await import("../src/core/security");
  const { markOpened, savePosition } = await import("../src/core/history");
  const { logout } = await import("../src/core/session");

  ok(!(await keepCarry()) && !vault.size, "signed out: nothing is written");
  vault.set("nimbus-telegram", "made up");
  useLibrary.setState({ account: { id: "77", name: "Me" } as any });
  useSettings.getState().set({ theme: "light", channel: { id: "42", hash: "-7", title: "Nimbus Cloud" } });
  await setPin("2468");
  useSecurity.setState({ lockOnOpen: true, protectedMode: true });
  markOpened("main:5");
  savePosition("main:9", 60, 300);
  works = false;
  ok(!(await keepCarry()) && ![...mem.keys()].some((k) => k.includes("carry")), "without a protected store it's kept nowhere, not in the open either");
  works = true;
  ok((await keepCarry()) && vault.has(CARRY), "kept in the protected store");
  const n = JSON.parse(vault.get(CARRY)!);
  ok(n.v === 1 && n.app === "nimbus" && n.account === "77", "whose it is");
  ok(n.dest === "channel" && n.channel.id === "42", "where files are stored");
  ok(n.prefs.s.theme === "light" && n.prefs.app === "nimbus", "the settings, as in a settings backup");
  ok(n.pin.salt && n.pin.hash && !JSON.stringify(n).includes("2468"), "the PIN's fingerprint, not the PIN");
  ok(n.recent[0] === "main:5" && n.positions["main:9"].t === 60, "recent files and places in films");
  ok(n.drive.on && n.camera.cloud === "/Phone" && Array.isArray(n.camera.done) && n.smart.photos && !n.smart.people, "the drive, camera backup and photo search");
  // The app's version isn't part of what's compared: it changes with every release.
  const text = JSON.stringify({ ...n, prefs: { ...n.prefs, ver: "" } }, null, 1) + "\n";
  if (process.env.UPDATE_VECTORS) writeFileSync(vector, text);
  ok(existsSync(vector) && readFileSync(vector, "utf8") === text, "what the native engine is tested with is what's written today (else: UPDATE_VECTORS=1 npm test, then the engine's tests)");
  const before = writes;
  await keepCarry();
  ok(writes === before, "nothing changed: not written again");
  useSettings.getState().set({ theme: "dark" });
  await keepCarry();
  ok(JSON.parse(vault.get(CARRY)!).prefs.s.theme === "dark", "a change is");
  vault.delete("nimbus-telegram");
  useSettings.getState().set({ theme: "light" });
  ok(!(await keepCarry()), "with a sign-in that can't be read nothing is written over it");
  vault.set("nimbus-telegram", "made up");
  installCarryOver();
  const late = keepCarry();
  await logout();
  await late;
  ok(!vault.has(CARRY), "signing out removes it, also while it's being written");
  console.log(failed ? `\n${failed} failed` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
