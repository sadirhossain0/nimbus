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
import { HOME_LAYOUTS } from "./homeData";
import { useSettings } from "./settings";
import { saveBlob } from "./stream";
import type { FileMeta, PrefsData, RawItem } from "./types";

/** Preferences kept outside the settings store, per app (the part after "<app>-"). */
const EXTRA_KEYS: Record<string, string[]> = {
  nimbus: ["rate", "vault-lock-ms"],
  tv: ["native-player", "sub-lang", "sub-style", "tmdb-key", "tmdb-off", "os-key", "layout", "autoplay", "auto-skip", "find-skips", "auto-sort", "still-watching", "sound", "download-prefs", "autodl"],
};
const oneOf = (...ok: string[]) => (v: unknown) => typeof v === "string" && ok.includes(v);
const within = (min: number, max: number) => (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
/**
 * Accepted values per setting. A backup from a newer version can hold values this version doesn't
 * know; those are skipped, so a restore can never leave the app unable to start. Switches (true /
 * false) only need the right type.
 */
const VALID: Record<string, (v: unknown) => boolean> = {
  theme: oneOf("system", "light", "dark"),
  accent: (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v),
  view: oneOf("list", "grid"),
  homeView: oneOf("list", "grid"),
  deskView: oneOf("list", "grid"),
  sort: oneOf("date", "name", "size", "type"),
  layout: oneOf(...HOME_LAYOUTS),
  splitMB: within(50, 4000),
  parallelUploads: within(1, 6),
  workers: within(1, 16),
  cacheMB: within(16, 1024),
  lbZoom: within(100, 500),
};

/** Settings that belong to this device or account, never restored from a backup. */
const NOT_BACKED_UP = new Set(["dest", "channel", "set"]);
/** Backups kept in Telegram; older ones are removed when a new one is made. */
export const KEEP_BACKUPS = 10;
/** Telegram text messages hold up to 4096 characters. */
const MAX_TEXT = 3900;

/** Room for the extra parts in a backup file, in characters. */
const FILE_ROOM = 30_000;

const extraKeys = () => EXTRA_KEYS[FLAVOR] || [];

/** Something else an app keeps in its backups: its own text, made to fit what the settings leave free. */
export interface BackupPart {
  /** At most `room` characters as JSON.stringify writes it; "" for nothing to keep. */
  collect(room: number): string;
  /** Whether restoring it would change anything here. */
  changes(value: string): boolean;
  restore(value: string): void;
}
const parts = new Map<string, BackupPart>();
export const registerBackupPart = (key: string, part: BackupPart) => void parts.set(key, part);

/** Adds the parts that fit. They come second: a backup never fails because of them. */
function addParts(pf: PrefsData, room: (pf: PrefsData) => number): PrefsData {
  for (const [key, part] of parts) {
    try {
      const free = room({ ...pf, l: { ...pf.l, [key]: "" } }) + 2; // its quotes are counted already
      const v = free > 2 ? part.collect(free) : "";
      if (v && JSON.stringify(v).length <= free) pf.l[key] = v;
    } catch {
      /* the settings are backed up without it */
    }
  }
  return pf;
}
const partsIn = (pf: PrefsData) => [...parts].flatMap(([key, part]) => (typeof pf.l?.[key] === "string" ? [[part, pf.l[key]] as const] : []));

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

function check(pf: any): PrefsData {
  if (!pf || typeof pf !== "object" || typeof pf.s !== "object" || !pf.s) throw new Error("This isn't a settings backup.");
  if (pf.app !== FLAVOR) {
    const other = pf.app === "tv" ? "Nimbus TV" : pf.app === "nimbus" ? "Nimbus" : "another app";
    throw new Error(`This backup is from ${other}. Restore it in ${other}.`);
  }
  return pf as PrefsData;
}

/** What a backup would set: known settings with accepted values, and this app's other preferences. */
function plan(pf: PrefsData) {
  const cur = useSettings.getState() as unknown as Record<string, unknown>;
  const settings: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(pf.s || {})) {
    if (NOT_BACKED_UP.has(k) || !(k in cur) || typeof cur[k] === "function") continue;
    const ok = VALID[k] ? VALID[k](v) : typeof cur[k] === "boolean" && typeof v === "boolean";
    if (ok) settings[k] = v;
  }
  const local: Record<string, string> = {};
  for (const k of extraKeys()) {
    const v = pf.l?.[k];
    if (typeof v === "string" && v.length <= 2000) local[k] = v;
  }
  return { settings, local };
}

/** How many settings a backup would change here, for the confirmation. */
export function differences(input: PrefsData): number {
  const { settings, local } = plan(check(input));
  const cur = collectPrefs();
  return Object.entries(settings).filter(([k, v]) => JSON.stringify(cur.s[k]) !== JSON.stringify(v)).length +
    Object.entries(local).filter(([k, v]) => cur.l[k] !== v).length +
    partsIn(input).filter(([part, v]) => part.changes(v)).length;
}

/**
 * Apply a backup. Only settings this app knows, with values it accepts, are taken; device and
 * account settings stay as they are. The app should reload afterwards so everything picks it up.
 */
export function applyPrefs(input: PrefsData) {
  const { settings, local } = plan(check(input));
  useSettings.getState().set(settings as any);
  for (const [k, v] of Object.entries(local)) {
    try {
      localStorage.setItem(`${NS}-${k}`, v);
    } catch {
      /* storage blocked */
    }
  }
  for (const [part, v] of partsIn(input)) part.restore(v);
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
  addParts(pf, (p) => MAX_TEXT - JSON.stringify({ ...meta, pf: p }).length);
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
  const pf = addParts(collectPrefs(), () => FILE_ROOM);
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
