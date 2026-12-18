// Camera backup (Android app): photos and videos taken on this phone are uploaded to Nimbus, into a
// folder per month ("/Camera backup/2026-12"). One-way: backing up never changes the phone.
// Runs while Nimbus is open (also in the background until Android closes it), like folder backup on
// a computer, and through the same runner (backup.ts). The phone side is android/.../CameraRoll.java.
// Backup itself never deletes anything. "Free up space" (below) is a separate step the person starts,
// and Android asks them to confirm before anything is removed from the phone.
import { createStore, get, set } from "idb-keyval";
import { create } from "zustand";
import { NS } from "../config";
import { registerBackupBridge, type Backup, type BackupBridge } from "./backup";
import { useHealth } from "./backupHealth";
import { pickFreeable, type PhoneItem } from "./freeSpace";
import { useLibrary } from "./library";
import { joinPath, normPath } from "./meta";

/** One photo or video, as the phone lists it. `dir` is its folder on the phone, e.g. "DCIM/Camera/". */
export interface MediaItem {
  id: number;
  video: boolean;
  name: string;
  size: number;
  taken: number;
  mime: string;
  dir: string;
}
interface MediaNative {
  backupState?(on: boolean, last: number): void;
  notifyAllowed?(): boolean;
  askNotify?(): void;
  mediaAccess(): string;
  askMediaAccess(): void;
  mediaList(after: number, limit: number): string;
  unmetered(): boolean;
  watchMedia(on: boolean): void;
  canFreeSpace?(): boolean;
  mediaDelete?(json: string): void;
}
const nat = (): MediaNative | undefined => {
  const n = (window as any).NimbusAndroid;
  return n && typeof n.mediaList === "function" ? n : undefined;
};
export const cameraAvailable = () => !!nat();

export type Access = "all" | "partial" | "none";
export interface CameraPrefs {
  on: boolean;
  cloud: string;
  videos: boolean;
  screenshots: boolean;
  wifiOnly: boolean;
  /** Only what was taken from this time on (0: everything on the phone). */
  from: number;
  paused?: boolean;
  added: number;
}
export const CAMERA_ID = "camera";
const KEY = `${NS}-camera`;
const DEFAULTS: CameraPrefs = { on: false, cloud: "/Camera backup", videos: true, screenshots: false, wifiOnly: true, from: 0, added: 0 };

export const useCamera = create<{ access: Access; prefs: CameraPrefs }>(() => ({ access: "none", prefs: readPrefs() }));
function readPrefs(): CameraPrefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}
export function setCameraPrefs(patch: Partial<CameraPrefs>) {
  const prefs = { ...useCamera.getState().prefs, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* private mode */
  }
  useCamera.setState({ prefs });
}

// ---- which photos, and where they go (pure, tested in t73u) ----

const SCREEN = /(^|\/)(screenshots?|screen ?recordings?|screenrecorder|screen_recordings?)\//i;
/** Photos and videos from the camera (anything in DCIM), and screenshots if asked for. */
export function wanted(m: MediaItem, p: Pick<CameraPrefs, "videos" | "screenshots" | "from">): boolean {
  if (m.video && !p.videos) return false;
  if (m.taken < p.from) return false;
  const dir = m.dir.replace(/^\/+/, "");
  if (/(^|\/)\./.test(dir) || m.name.startsWith(".")) return false; // hidden: .thumbnails, .trashed-…, .pending-…
  if (SCREEN.test(dir)) return p.screenshots;
  return /^DCIM\//i.test(dir);
}

/** The same name, or the name with " (2)" etc. that a second photo of that name got. */
export function sameName(stored: string, name: string) {
  if (stored === name) return true;
  const dot = name.lastIndexOf(".");
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  return stored.startsWith(base + " (") && stored.endsWith(")" + ext) && /^\d+$/.test(stored.slice(base.length + 2, stored.length - ext.length - 1));
}

/** "2026-12": the month it was taken, in the phone's time zone. */
export function monthOf(taken: number) {
  const d = new Date(taken);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * What to upload: each wanted item not done yet, as `month/name` (a second item with the same name
 * in the same month gets " (2)"). Already in Nimbus with the same name and size counts as done.
 */
export function plan(items: MediaItem[], p: Pick<CameraPrefs, "videos" | "screenshots" | "from">, done: Set<number>, inCloud: (month: string, name: string, size: number) => boolean) {
  const byRel = new Map<string, MediaItem>();
  const already: MediaItem[] = [];
  let total = 0;
  for (const m of items) {
    if (!wanted(m, p)) continue;
    total++;
    if (done.has(m.id)) continue;
    const month = monthOf(m.taken);
    if (inCloud(month, m.name, m.size)) {
      already.push(m);
      continue;
    }
    let rel = `${month}/${m.name}`;
    for (let n = 2; byRel.has(rel); n++) {
      const dot = m.name.lastIndexOf(".");
      rel = `${month}/${dot > 0 ? `${m.name.slice(0, dot)} (${n})${m.name.slice(dot)}` : `${m.name} (${n})`}`;
    }
    byRel.set(rel, m);
  }
  return { total, byRel, already };
}

// ---- what's been backed up, per account (ids of the phone's media library) ----

const doneStore = createStore(`${NS}-camera`, "done");
let doneFor = "";
let done = new Set<number>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;
async function loadDone(account: string) {
  if (doneFor !== account) {
    flushDone();
    done = new Set((await get<number[]>(account, doneStore).catch(() => undefined)) || []);
    doneFor = account;
  }
  return done;
}
function flushDone() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = undefined;
  if (doneFor) set(doneFor, [...done], doneStore).catch(() => {});
}
function markDone(account: string, id: number) {
  if (account !== doneFor) return;
  done.add(id);
  if (!saveTimer) saveTimer = setTimeout(flushDone, 1500);
}

// ---- the bridge the backup runner uses ----

const PAGE = 1000;
let current = new Map<string, MediaItem>();
let held = false;

function entry(p: CameraPrefs): Backup {
  return { id: CAMERA_ID, dir: "This phone's photos and videos", name: "Camera", cloud: p.cloud, paused: p.paused, added: p.added, keepBoth: true };
}

const hold = () => {
  const p = useCamera.getState().prefs;
  return p.wifiOnly && !nat()!.unmetered() ? "Waiting for Wi-Fi" : undefined;
};

async function listAll() {
  const items: MediaItem[] = [];
  for (let after = 0; ; ) {
    const page: MediaItem[] = JSON.parse(nat()!.mediaList(after, PAGE) || "[]");
    items.push(...page);
    if (page.length < PAGE) break;
    after = page[page.length - 1].id;
    await new Promise((r) => setTimeout(r, 0));
  }
  return items;
}

/** Whether Nimbus has a file of this name and size in the month folder, right now (not trashed). */
function cloudCheck(cloud: string) {
  const byFolder = new Map<string, { name: string; size: number }[]>();
  for (const f of useLibrary.getState().files) {
    if (f.trashed || f.vault || f.src !== "main") continue;
    const list = byFolder.get(f.folder);
    if (list) list.push({ name: f.name, size: f.size });
    else byFolder.set(f.folder, [{ name: f.name, size: f.size }]);
  }
  return (month: string, name: string, size: number) =>
    (byFolder.get(normPath(joinPath(cloud, month))) || []).some((f) => f.size === size && sameName(f.name, name));
}

function access(): Access {
  const a = nat()?.mediaAccess();
  return a === "all" || a === "partial" ? a : "none";
}

const camera: BackupBridge = {
  async list() {
    const p = useCamera.getState().prefs;
    return p.on ? [entry(p)] : [];
  },
  async add() {
    setCameraPrefs({ on: true, paused: false, added: useCamera.getState().prefs.added || Date.now() });
    nat()!.watchMedia(true);
    return entry(useCamera.getState().prefs);
  },
  async update(_id, patch) {
    setCameraPrefs({ ...(patch.cloud ? { cloud: patch.cloud } : {}), ...("paused" in patch ? { paused: !!patch.paused } : {}) });
    return entry(useCamera.getState().prefs);
  },
  async remove() {
    setCameraPrefs({ on: false });
    nat()!.watchMedia(false);
  },
  async scan(_id, account) {
    const p = useCamera.getState().prefs;
    if (!p.on) return { total: 0, todo: [] };
    const a = access();
    useCamera.setState({ access: a });
    if (a === "none") return { error: "Nimbus isn't allowed to see your photos. Tap Allow access below." };
    const items = await listAll();
    const doneIds = await loadDone(account);
    // Names already in each month folder (after a reinstall, or another phone backing up the same photos).
    const inCloud = cloudCheck(p.cloud);
    const r = plan(items, p, doneIds, inCloud);
    for (const m of r.already) markDone(account, m.id);
    // Kept from earlier scans too: a retried upload still finds its photo.
    for (const [rel, m] of r.byRel) current.set(rel, m);
    const todo = [...r.byRel].map(([rel, m]) => ({ rel, size: m.size, mtime: m.taken }));
    const why = todo.length ? hold() : undefined;
    held = !!why;
    return { total: r.total, todo, hold: why };
  },
  async read(_id, rel, start, end) {
    // Turned off, paused or off Wi-Fi: uploads still finishing stop here instead of reading on.
    const p = useCamera.getState().prefs;
    if (!p.on || p.paused) throw new Error("Camera backup is off.");
    const why = hold();
    if (why) throw new Error(why);
    const res = await fetch(this.url!(CAMERA_ID, rel), { headers: { Range: `bytes=${start}-${end - 1}` } });
    if (!res.ok) throw new Error(res.status === 404 ? "The photo is no longer on the phone." : `Couldn't read the photo (${res.status}).`);
    const buf = new Uint8Array(await res.arrayBuffer());
    // 200 instead of 206: the whole file came back.
    return res.status === 206 ? buf : buf.subarray(start, end);
  },
  async ack(_id, account, rel) {
    const m = current.get(rel);
    if (m) markDone(account, m.id);
  },
  onChanged(cb) {
    window.addEventListener("nimbus-media-changed", () => cb(CAMERA_ID));
    let last = 0;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && Date.now() - last > 60_000) {
        last = Date.now();
        cb(CAMERA_ID);
      }
    });
    // Waiting for Wi-Fi: look again every minute.
    setInterval(() => {
      if (held && !hold()) {
        held = false;
        cb(CAMERA_ID);
      }
    }, 60_000);
  },
  hold,
  url(_id, rel) {
    const m = current.get(rel);
    return m ? `./__media/${m.video ? "video" : "image"}/${m.id}` : "./__media/none/0";
  },
};

/** How many photos and videos the phone has that would be backed up (for the first question). */
export function countOnPhone(p: Pick<CameraPrefs, "videos" | "screenshots">) {
  let n = 0;
  for (let after = 0; ; ) {
    const page: MediaItem[] = JSON.parse(nat()!.mediaList(after, PAGE) || "[]");
    n += page.filter((m) => wanted(m, { ...p, from: 0 })).length;
    if (page.length < PAGE) return n;
    after = page[page.length - 1].id;
  }
}

// ---- free up space: delete from the phone what's safely in Nimbus ----

/** Android 11+ (it asks the person to confirm the delete itself). */
export const canFreeSpace = () => !!nat()?.canFreeSpace?.();

export const KEEP_DAYS = 30;

/** Photos and videos on this phone that camera backup uploaded AND that are still in Nimbus now. */
export async function findFreeable(account: string, keepRecent: boolean) {
  const p = useCamera.getState().prefs;
  const items = await listAll();
  const doneIds = await loadDone(account);
  const inCloud = cloudCheck(p.cloud);
  return pickFreeable(items, {
    done: doneIds,
    inCloud: (m) => inCloud(monthOf(m.taken), m.name, m.size),
    wanted: (m) => wanted(m as MediaItem, p),
    keepAfter: keepRecent ? Date.now() - KEEP_DAYS * 86400_000 : 0,
  });
}

let freeWaiter: ((ok: boolean) => void) | undefined;
/** Ask Android to delete these (it shows its own confirmation). Resolves with the bytes actually freed. */
export async function freeUp(items: PhoneItem[]): Promise<{ ok: boolean; bytes: number; count: number }> {
  const n = nat();
  if (!n?.mediaDelete || !items.length) return { ok: false, bytes: 0, count: 0 };
  const ok = await new Promise<boolean>((resolve) => {
    freeWaiter = resolve;
    n.mediaDelete!(JSON.stringify(items.map((m) => ({ id: m.id, video: m.video }))));
  });
  if (!ok) return { ok, bytes: 0, count: 0 };
  // Count what's really gone: the person can't pick a subset, but files can be in use or already gone.
  const still = new Set((await listAll()).map((m) => m.id));
  let bytes = 0;
  let count = 0;
  for (const m of items) if (!still.has(m.id)) (bytes += m.size), count++;
  return { ok, bytes, count };
}

const waiters: ((a: Access) => void)[] = [];
/** Ask Android for access to photos and videos. */
export function askAccess(): Promise<Access> {
  return new Promise((resolve) => {
    waiters.push(resolve);
    nat()!.askMediaAccess();
  });
}

if (nat()) {
  registerBackupBridge(camera);
  useCamera.setState({ access: access() });
  (window as any).__nimbusMedia = (a: string) => {
    const v: Access = a === "all" || a === "partial" ? a : "none";
    useCamera.setState({ access: v });
    waiters.splice(0).forEach((w) => w(v));
  };
  (window as any).__nimbusFreed = (ok: boolean) => {
    const w = freeWaiter;
    freeWaiter = undefined;
    w?.(!!ok);
  };
  if (useCamera.getState().prefs.on) nat()!.watchMedia(true);
  window.addEventListener("pagehide", flushDone);
  // Tell the app when backup last finished, for its stopped-backup notification (BackupCheck.java).
  let sent = "";
  const tell = () => {
    const p = useCamera.getState().prefs;
    const h = useHealth.getState().byId[CAMERA_ID];
    const on = p.on && !p.paused && !!h;
    const last = h?.lastOk ?? h?.since ?? 0;
    const key = `${on}:${last}`;
    if (key === sent) return;
    sent = key;
    nat()!.backupState?.(on, last);
  };
  useCamera.subscribe(tell);
  useHealth.subscribe(tell);
  tell();
}

/** Ask once to show notifications, so a stopped backup can be reported (Android 13+). */
export function askNotify() {
  const n = nat();
  if (n?.notifyAllowed && !n.notifyAllowed()) n.askNotify?.();
}
