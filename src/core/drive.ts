/**
 * Nimbus as a drive (Windows and Mac apps): the computer's other apps see your Nimbus folders as a
 * network drive (WebDAV, read-only). The desktop app runs the server on 127.0.0.1 under a secret
 * address; this file answers its questions from the library: what's in a folder, and a file's bytes.
 *
 * What the drive shows: your own files and folders, as in Files. Not the trash, not earlier
 * versions, not the vault (it stays locked in the app), and nothing while the app is locked with
 * its PIN. Files with missing parts are left out, as they can't be read.
 */
import { create } from "zustand";
import { NS } from "../config";
import { useLibrary } from "./library";
import { baseName, normPath, parentPath } from "./meta";
import { readRange } from "./reader";
import { useSecurity } from "./security";
import type { CloudFile } from "./types";

interface DriveBridge {
  start(token: string, port: number): Promise<{ port?: number; url?: string; error?: string }>;
  stop(): Promise<void>;
  onAsk(cb: (id: number, op: string, args: any) => void): void;
  answer(id: number, ok: boolean, value: unknown): void;
}
const bridge = (): DriveBridge | undefined => (globalThis as any).NimbusDesktop?.drive;
export const driveAvailable = () => !!bridge();

interface Prefs {
  on: boolean;
  token: string;
  port: number;
}
const KEY = `${NS}-drive`;
const PORT = 4918;
function prefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) || "null");
    if (p && typeof p.token === "string") return { on: !!p.on, token: p.token, port: Number(p.port) || PORT };
  } catch {
    /* fall through */
  }
  return { on: false, token: newToken(), port: PORT };
}
function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* private mode */
  }
}
function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const useDrive = create<{ on: boolean; url: string; error: string; busy: boolean }>(() => ({ on: false, url: "", error: "", busy: false }));

// ---- what the drive shows ----

interface Entry {
  dir: boolean;
  name: string;
  size: number;
  mtime: number;
  mime: string;
  etag: string;
}
interface Index {
  dirs: Map<string, { mtime: number; kids: Entry[] }>;
  files: Map<string, CloudFile>;
}

/** Two files with one name in a folder: the later ones get " (2)", " (3)"… (as when downloading). */
function unique(name: string, taken: Set<string>) {
  if (!taken.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 2; ; i++) {
    const n = `${stem} (${i})${ext}`;
    if (!taken.has(n.toLowerCase())) return n;
  }
}
const safe = (s: string) => s.replace(/[\0/\\]/g, "_").trim() || "_";

export function buildIndex(files: CloudFile[], folders: string[]): Index {
  const dirs = new Map<string, { mtime: number; kids: Entry[]; names: Set<string> }>();
  const dir = (p: string) => {
    let d = dirs.get(p);
    if (!d) {
      d = { mtime: 0, kids: [], names: new Set() };
      dirs.set(p, d);
      if (p !== "/") {
        const up = dir(parentPath(p));
        const name = baseName(p); // folders keep their names (their files are found by them)
        up.names.add(name.toLowerCase());
        up.kids.push({ dir: true, name, size: 0, mtime: 0, mime: "", etag: "" });
      }
    }
    return d;
  };
  dir("/");
  for (const f of folders) dir(normPath(f));
  const out = new Map<string, CloudFile>();
  const shown = files
    .filter((f) => !f.trashed && !f.vault && !f.old && !f.missing.length && (f.src === "main" || f.src === "saved"))
    .sort((a, b) => a.date - b.date || a.key.localeCompare(b.key));
  for (const f of shown) {
    const d = dir(normPath(f.folder));
    const name = unique(safe(f.name), d.names);
    d.names.add(name.toLowerCase());
    d.kids.push({ dir: false, name, size: f.size, mtime: f.date, mime: f.mime || "application/octet-stream", etag: `${f.key}-${f.size}` });
    d.mtime = Math.max(d.mtime, f.date);
    out.set((normPath(f.folder) === "/" ? "" : normPath(f.folder)) + "/" + name, f);
  }
  // A folder's time is its newest file's; sub-folders shown with theirs.
  const real = new Map<string, { mtime: number; kids: Entry[] }>();
  for (const [p, d] of dirs) {
    for (const k of d.kids) if (k.dir) k.mtime = dirs.get(p === "/" ? `/${k.name}` : `${p}/${k.name}`)?.mtime || 0;
    real.set(p, { mtime: d.mtime, kids: d.kids });
  }
  return { dirs: real, files: out };
}

let cache: { files: CloudFile[]; folders: string[]; index: Index } | null = null;
function index(): Index {
  const { files, folders } = useLibrary.getState();
  if (!cache || cache.files !== files || cache.folders !== folders) cache = { files, folders, index: buildIndex(files, folders) };
  return cache.index;
}

function locked() {
  const s = useSecurity.getState();
  return !!(s.lockOnOpen && s.pinHash && !s.unlocked);
}

async function answer(op: string, args: any): Promise<unknown> {
  if (locked()) throw new Error("Nimbus is locked. Unlock it with your PIN to use the drive.");
  if (!useLibrary.getState().account) throw new Error("Sign in to Nimbus to use the drive.");
  const path = normPath(String(args?.path || "/"));
  const ix = index();
  if (op === "stat") {
    const d = ix.dirs.get(path);
    if (d) return { dir: true, name: path === "/" ? "Nimbus" : baseName(path), size: 0, mtime: d.mtime, mime: "", etag: "" };
    const f = ix.files.get(path);
    if (!f) return null;
    return { dir: false, name: baseName(path), size: f.size, mtime: f.date, mime: f.mime || "application/octet-stream", etag: `${f.key}-${f.size}` };
  }
  if (op === "list") return ix.dirs.get(path)?.kids || null;
  if (op === "read") {
    const f = ix.files.get(path);
    if (!f) throw Object.assign(new Error("ENOENT"), { enoent: true });
    const start = Math.max(0, Number(args.start) || 0);
    const end = Math.min(f.size, Number(args.end) || 0);
    return readRange(f, start, end);
  }
  throw new Error("Unknown request");
}

let listening = false;
function listen() {
  const b = bridge();
  if (!b || listening) return;
  listening = true;
  b.onAsk((id, op, args) => {
    answer(op, args).then(
      (v) => b.answer(id, true, v),
      (e: any) => b.answer(id, false, e?.enoent ? "ENOENT" : String(e?.message || e)),
    );
  });
}

async function start(p: Prefs) {
  const b = bridge()!;
  listen();
  useDrive.setState({ busy: true, error: "" });
  const r = await b.start(p.token, p.port).catch((e) => ({ error: String(e?.message || e) }) as { error: string; url?: string; port?: number });
  if (r.error || !r.url) {
    useDrive.setState({ busy: false, on: false, url: "", error: r.error || "Couldn't start the drive." });
    return false;
  }
  if (r.port && r.port !== p.port) savePrefs({ ...p, port: r.port }); // keep the address once it works
  useDrive.setState({ busy: false, on: true, url: r.url, error: "" });
  return true;
}

/** Turn the drive on or off (remembered on this computer). */
export async function setDrive(on: boolean) {
  const b = bridge();
  if (!b) return;
  const p = { ...prefs(), on };
  savePrefs(p);
  if (on) return start(p);
  await b.stop();
  useDrive.setState({ on: false, url: "", error: "" });
}

/** A new secret address (the old one stops working; mapped drives need the new one). */
export async function newDriveAddress() {
  const p = { ...prefs(), token: newToken() };
  savePrefs(p);
  if (p.on) await start(p);
}

/** On start: the drive comes back if it was on. */
export function startDrive() {
  const p = prefs();
  if (bridge() && p.on) start(p);
}
