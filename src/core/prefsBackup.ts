/**
 * Backup & restore of the app's settings and preferences. Files, folders, tags, notes, favorites
 * and the vault already live in Telegram; this covers what is kept on the device.
 *
 * A backup goes into your own Telegram storage as a small text message (the file list doesn't
 * show it, and older app versions ignore it), or into a file you keep. Not included: where files
 * are stored, the login, and things tied to one device (offline copies, caches, computer folders).
 */
import { APP_NAME, APP_VERSION, FLAVOR, NS } from "../config";
import { isAndroidApp } from "./android";
import { addItem, requireOnline, useLibrary } from "./library";
import { useSettings } from "./settings";
import { saveBlob } from "./stream";
import type { FileMeta, PrefsData, RawItem } from "./types";

/** Preferences kept outside the settings store, per app (the part after "<app>-"). */
const EXTRA_KEYS: Record<string, string[]> = {
  nimbus: ["rate", "vault-lock-ms"],
  tv: ["native-player", "sub-lang", "sub-style", "tmdb-key", "tmdb-off"],
};
/** Settings that belong to this device or account, never restored from a backup. */
const NOT_BACKED_UP = new Set(["dest", "channel", "set"]);
/** Backups kept in Telegram; older ones are removed when a new one is made. */
export const KEEP_BACKUPS = 10;
/** Telegram text messages hold up to 4096 characters. */
const MAX_TEXT = 3900;

const extraKeys = () => EXTRA_KEYS[FLAVOR] || [];

export function deviceLabel(): string {
  const p = (window as any).NimbusDesktop?.platform;
  if (p) return p === "darwin" ? "Mac app" : p === "win32" ? "Windows app" : "Linux app";
  if (isAndroidApp) return "Android app";
  return "Browser";
}

/** This device's settings and preferences, as a backup. */
export function collectPrefs(): PrefsData {
  const s: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(useSettings.getState())) {
    if (!NOT_BACKED_UP.has(k) && typeof v !== "function") s[k] = v;
  }
  const l: Record<string, string> = {};
  for (const k of extraKeys()) {
    try {
      const v = localStorage.getItem(`${NS}-${k}`);
      if (v !== null) l[k] = v;
    } catch {
      /* storage blocked */
    }
  }
  return { app: FLAVOR, ver: APP_VERSION, at: Date.now(), dev: deviceLabel(), s, l };
}

/** What a backup would change here (names of settings that differ), for the confirmation. */
export function differences(pf: PrefsData): number {
  const cur = collectPrefs();
  let n = 0;
  for (const [k, v] of Object.entries(pf.s || {})) if (k in cur.s && JSON.stringify(cur.s[k]) !== JSON.stringify(v)) n++;
  for (const [k, v] of Object.entries(pf.l || {})) if (extraKeys().includes(k) && cur.l[k] !== v) n++;
  return n;
}

function check(pf: any): PrefsData {
  if (!pf || typeof pf !== "object" || typeof pf.s !== "object" || !pf.s) throw new Error("This isn't a settings backup.");
  if (pf.app !== FLAVOR) {
    const other = pf.app === "tv" ? "Nimbus TV" : pf.app === "nimbus" ? "Nimbus" : "another app";
    throw new Error(`This backup is from ${other}. Restore it in ${other}.`);
  }
  return pf as PrefsData;
}

/**
 * Apply a backup. Only settings this app knows, with the same kind of value, are taken; device and
 * account settings stay as they are. The app should reload afterwards so everything picks it up.
 */
export function applyPrefs(input: PrefsData) {
  const pf = check(input);
  const cur = useSettings.getState() as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(pf.s)) {
    if (NOT_BACKED_UP.has(k) || !(k in cur) || typeof cur[k] === "function") continue;
    if (typeof v !== typeof cur[k] || (Array.isArray(v) !== Array.isArray(cur[k]))) continue;
    patch[k] = v;
  }
  useSettings.getState().set(patch as any);
  for (const k of extraKeys()) {
    const v = pf.l?.[k];
    if (typeof v !== "string" || v.length > 2000) continue;
    try {
      localStorage.setItem(`${NS}-${k}`, v);
    } catch {
      /* storage blocked */
    }
  }
}

// ---- in Telegram -------------------------------------------------------------------------------

export const isPrefsItem = (i: RawItem) => !!i.folderMarker && i.meta?.k === "prefs" && i.meta.pf?.app === FLAVOR;

/** Backups in Telegram, newest first. */
export function telegramBackups(items: RawItem[]): { item: RawItem; pf: PrefsData }[] {
  return items.filter(isPrefsItem).map((item) => ({ item, pf: item.meta!.pf! })).sort((a, b) => b.pf.at - a.pf.at);
}

/** Save a backup into your Telegram storage; keeps the newest KEEP_BACKUPS. */
export async function backupToTelegram(): Promise<PrefsData> {
  requireOnline();
  const { backend } = useLibrary.getState();
  if (!backend) throw new Error("Not signed in.");
  const pf = collectPrefs();
  const meta: FileMeta = { v: 1, k: "prefs", p: "/", pf };
  if (JSON.stringify(meta).length > MAX_TEXT) throw new Error("These settings are too long to back up to Telegram. Save them to a file instead.");
  addItem(await backend.addMarker(meta));
  const old = telegramBackups(useLibrary.getState().items).slice(KEEP_BACKUPS).map((b) => b.item);
  if (old.length) {
    try {
      await backend.remove(old);
      const gone = new Set(old.map((i) => `${i.src}:${i.id}`));
      useLibrary.setState((s) => ({ items: s.items.filter((i) => !gone.has(`${i.src}:${i.id}`)) }));
    } catch {
      /* old backups stay; harmless */
    }
  }
  return pf;
}

// ---- as a file ---------------------------------------------------------------------------------

const FILE_MARK = "nimbusSettingsBackup";

export function backupToFile() {
  const pf = collectPrefs();
  const day = new Date(pf.at).toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify({ [FILE_MARK]: 1, ...pf }, null, 2)], { type: "application/json" });
  saveBlob(blob, `${APP_NAME.replace(/\s+/g, "-")}-settings-${day}.json`);
}

/** Read a backup file (throws with a readable message if it isn't one, or is another app's). */
export async function readBackupFile(file: Blob): Promise<PrefsData> {
  if (file.size > 100_000) throw new Error("This isn't a settings backup.");
  let data: any;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error("This isn't a settings backup.");
  }
  if (!data?.[FILE_MARK]) throw new Error("This isn't a settings backup.");
  delete data[FILE_MARK];
  return check(data);
}
