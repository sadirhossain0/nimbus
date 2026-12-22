// Folder backup (Windows/Mac app): files in chosen folders are uploaded and kept up to date. New files
// are added; a changed file is uploaded as a new version of the one in Nimbus (identical content is
// skipped). One-way: nothing on the computer is changed or deleted. Runs while the app is open.
// The phone's camera backup (cameraRoll.ts) plugs into the same runner through registerBackupBridge.
import { plainText } from "./plainError";
import { create } from "zustand";
import { NS } from "../config";
import { useLibrary } from "./library";
import { guessMime, joinPath, normPath } from "./meta";
import { cancelTransfer, enqueueUploads } from "./transfers";
import { forget, recordRun, seen } from "./backupHealth";

export interface Backup {
  id: string;
  dir: string;
  name: string;
  cloud: string;
  paused?: boolean;
  added: number;
  /** Never upload as a new version of a file with the same name (camera names like IMG_0001.jpg repeat). */
  keepBoth?: boolean;
}
export interface BackupBridge {
  list(): Promise<Backup[]>;
  add(cloud?: string): Promise<Backup | null>;
  update(id: string, patch: Partial<Backup>): Promise<Backup | null>;
  remove(id: string): Promise<void>;
  /** `hold`: why nothing is uploaded right now although there's something to do (e.g. waiting for Wi-Fi). */
  scan(id: string, account: string): Promise<{ total?: number; todo?: { rel: string; size: number; mtime: number }[]; error?: string; hold?: string; skipped?: Skipped }>;
  read(id: string, rel: string, start: number, end: number): Promise<Uint8Array>;
  ack(id: string, account: string, rel: string, size: number, mtime: number): Promise<void>;
  onChanged(cb: (id: string) => void): void;
  /** A reason to stop for now (checked between batches), e.g. "Waiting for Wi-Fi". */
  hold?(): string | undefined;
  /** A URL the app can load the file from (video thumbnails), when not ./__local/… */
  url?(id: string, rel: string): string;
}
let other: BackupBridge | undefined;
export const registerBackupBridge = (b: BackupBridge) => void (other = b);
const bridge = (): BackupBridge | undefined => (window as any).NimbusDesktop?.backup || other;
/** Folder backup (Windows/Mac app). */
export const backupAvailable = () => !!(window as any).NimbusDesktop?.backup;

/** What a scan had to leave out: folders it couldn't open, folders nested too deep, or the file limit. */
export interface Skipped {
  unreadable: number;
  tooDeep: number;
  overLimit: boolean;
}

/** A short note on what the last scan left out, or "" when it saw everything. */
export function skippedNote(s?: Skipped): string {
  if (!s) return "";
  const parts: string[] = [];
  if (s.unreadable) parts.push(`${s.unreadable} item${s.unreadable === 1 ? "" : "s"} couldn't be read`);
  if (s.tooDeep) parts.push(`${s.tooDeep} folder${s.tooDeep === 1 ? " is" : "s are"} nested too deep`);
  if (s.overLimit) parts.push("the folder has more than 200,000 files, so only the first 200,000 are backed up");
  return parts.length ? `Skipped: ${parts.join("; ")}.` : "";
}

export interface BackupStatus {
  state: "idle" | "scanning" | "uploading" | "error" | "paused" | "waiting";
  total: number;
  /** Files waiting or uploading in this round. */
  left: number;
  last?: number;
  error?: string;
  /** Why it's waiting (state "waiting"). */
  hold?: string;
  /** What the last scan couldn't include (see skippedNote). */
  skipped?: Skipped;
}
export const useBackups = create<{ list: Backup[]; status: Record<string, BackupStatus> }>(() => ({ list: [], status: {} }));

// ---- a file in a backed-up folder, read in pieces on demand (works with the upload pipeline) ----
class LocalSlice {
  constructor(protected f: LocalFile, protected start: number, readonly size: number) {}
  slice(a = 0, b = this.size) {
    a = Math.max(0, Math.min(this.size, a));
    b = Math.max(a, Math.min(this.size, b));
    return new LocalSlice(this.f, this.start + a, b - a);
  }
  async arrayBuffer() {
    const u = await bridge()!.read(this.f.backupId, this.f.rel, this.start, this.start + this.size);
    return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
  }
}
export class LocalFile extends LocalSlice {
  readonly name: string;
  readonly type: string;
  readonly localUrl: string;
  constructor(readonly backupId: string, readonly rel: string, size: number, readonly lastModified: number) {
    super(null as any, 0, size);
    this.f = this;
    this.name = rel.split("/").pop()!;
    this.type = guessMime(this.name);
    this.localUrl = bridge()?.url?.(backupId, rel) ?? `./__local/${backupId}/${rel.split("/").map(encodeURIComponent).join("/")}`;
  }
}

// ---- the runner ----
export const accountKey = () => {
  const { backend, account } = useLibrary.getState();
  return backend && account ? `${backend.kind}:${account.id}:${backend.storageId()}` : "";
};
const running = new Set<string>();
const again = new Set<string>();
const BATCH = 8;

function setStatus(id: string, p: Partial<BackupStatus>) {
  useBackups.setState((s) => ({ status: { ...s.status, [id]: { state: "idle", total: 0, left: 0, ...s.status[id], ...p } } }));
}

/** Demo mode keeps files in the browser, so backups only run there when a test asks for it. */
const allowed = () => {
  const { backend, offline, lastSync, syncing } = useLibrary.getState();
  // Wait for the file list to be complete: names already in Nimbus decide "new version" vs "new file".
  if (!backend || offline || !lastSync || syncing) return false;
  return backend.kind !== "demo" || localStorage.getItem(`${NS}-backup-demo`) === "1";
};

export async function runBackup(id: string) {
  const b = useBackups.getState().list.find((x) => x.id === id);
  if (!b || !bridge()) return;
  if (b.paused) return setStatus(id, { state: "paused", left: 0 });
  if (!allowed()) return;
  if (running.has(id)) return void again.add(id);
  running.add(id);
  const account = accountKey();
  const at = Date.now();
  let up = 0;
  let failed = 0;
  try {
    setStatus(id, { state: "scanning", error: undefined, hold: undefined });
    const r = await bridge()!.scan(id, account);
    if (r.error) {
      recordRun(id, { at, up, failed, error: r.error });
      return setStatus(id, { state: "error", error: r.error, left: 0 });
    }
    const todo = r.todo || [];
    if (r.hold) {
      recordRun(id, { at, up, failed, hold: r.hold });
      return setStatus(id, { state: "waiting", hold: r.hold, total: r.total || 0, left: todo.length });
    }
    setStatus(id, { state: todo.length ? "uploading" : "idle", total: r.total || 0, left: todo.length, last: todo.length ? undefined : Date.now(), skipped: r.skipped });
    // Upload in small batches; each file is recorded as backed up only once it's stored.
    for (let i = 0; i < todo.length; i += BATCH) {
      const stop = () => {
        const now = useBackups.getState().list.find((x) => x.id === id);
        return !now || now.paused || !allowed();
      };
      if (stop()) break;
      const hold = bridge()!.hold?.();
      if (hold) {
        recordRun(id, { at, up, failed, hold });
        setStatus(id, { state: "waiting", hold, left: todo.length - i });
        return;
      }
      const batch = todo.slice(i, i + BATCH);
      const ids: string[] = [];
      let watch: ReturnType<typeof setInterval> | undefined;
      await new Promise<void>((resolve) => {
        let over = false;
        const end = () => {
          over = true;
          resolve();
        };
        // Turned off, paused, or off Wi-Fi meanwhile: stop the files still uploading, not just the next batch.
        // (Uploads cancelled before they started don't report back, so the batch ends here.)
        watch = setInterval(() => {
          if (stop() || bridge()!.hold?.()) {
            ids.forEach(cancelTransfer);
            end();
          }
        }, 1000);
        let left = batch.length;
        const one = () => {
          if (over) return;
          setStatus(id, { left: Math.max(0, (useBackups.getState().status[id]?.left || 1) - 1) });
          if (--left === 0) end();
        };
        const byFolder = new Map<string, LocalFile[]>();
        for (const f of batch) {
          const dir = f.rel.includes("/") ? f.rel.slice(0, f.rel.lastIndexOf("/")) : "";
          const folder = normPath(joinPath(b.cloud, dir));
          byFolder.set(folder, [...(byFolder.get(folder) || []), new LocalFile(id, f.rel, f.size, f.mtime)]);
        }
        for (const [folder, list] of byFolder) {
          const here = new Map(useLibrary.getState().files.filter((x) => !x.trashed && !x.vault && x.src === "main" && x.folder === folder).map((x) => [x.name, x.key]));
          ids.push(...enqueueUploads(list as unknown as File[], folder, "main", false, {
            supersede: (file) => (b.keepBoth ? undefined : here.get(file.name)),
            onDone: (file) => {
              const lf = file as unknown as LocalFile;
              up++;
              bridge()!.ack(id, account, lf.rel, lf.size, lf.lastModified).finally(one);
            },
            onFail: () => {
              failed++;
              one();
            },
          }));
        }
      }).finally(() => clearInterval(watch));
      if (stop()) break;
      const held = bridge()!.hold?.();
      if (held) {
        recordRun(id, { at, up, failed, hold: held });
        setStatus(id, { state: "waiting", hold: held, left: todo.length - i - batch.length + (useBackups.getState().status[id]?.left || 0) });
        return;
      }
    }
    const now = useBackups.getState().list.find((x) => x.id === id);
    if (!now) return;
    // Paused or signed out part-way: what was uploaded counts, but it didn't finish.
    recordRun(id, now.paused || !allowed() ? { at, up, failed, hold: "Stopped before it finished" } : { at, up, failed });
    setStatus(id, { state: "idle", left: 0, last: Date.now() });
  } catch (e: any) {
    recordRun(id, { at, up, failed, error: plainText(e) });
    setStatus(id, { state: "error", error: plainText(e), left: 0 });
  } finally {
    running.delete(id);
    if (again.delete(id)) setTimeout(() => runBackup(id), 1000);
  }
}

export const runAllBackups = () => useBackups.getState().list.forEach((b) => runBackup(b.id));

let started = false;
/** Load the list and keep backing up: at start, when folders change, and every 15 minutes. */
export async function startBackups() {
  const br = bridge();
  if (!br || started) return;
  started = true;
  useBackups.setState({ list: await br.list() });
  useBackups.getState().list.forEach((b) => seen(b.id));
  br.onChanged((id) => runBackup(id));
  setInterval(runAllBackups, 15 * 60 * 1000);
  let wasAllowed = false;
  const kick = () => {
    const now = allowed();
    if (now && !wasAllowed) runAllBackups();
    wasAllowed = now;
  };
  useLibrary.subscribe(kick);
  kick();
}

export async function addBackup(cloud?: string) {
  const b = await bridge()!.add(cloud);
  if (!b) return null;
  if ((b as { error?: string }).error) throw new Error((b as { error?: string }).error);
  seen(b.id);
  useBackups.setState({ list: await bridge()!.list() });
  runBackup(b.id);
  return b;
}

export async function updateBackup(id: string, patch: Partial<Backup>) {
  await bridge()!.update(id, patch);
  useBackups.setState({ list: await bridge()!.list() });
  if (!patch.paused) runBackup(id);
  else setStatus(id, { state: "paused", left: 0 });
}

export async function removeBackup(id: string) {
  await bridge()!.remove(id);
  forget(id);
  useBackups.setState((s) => {
    const status = { ...s.status };
    delete status[id];
    return { list: s.list.filter((b) => b.id !== id), status };
  });
}
