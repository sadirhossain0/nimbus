/**
 * Copy of your library (Windows, Mac and Linux apps): your files are also kept in a folder on this
 * computer or an external drive, so there's a second copy outside Telegram. One-way, while Nimbus
 * runs. What goes where is decided in mirrorPlan.ts; desktop/mirror.js does the disk work.
 */
import { create } from "zustand";
import { CHUNK, NS } from "../config";
import { accountKey } from "./backup";
import { useLibrary } from "./library";
import { plan, type CopyIndex, type OnDisk, type Plan } from "./mirrorPlan";
import { plainText } from "./plainError";
import { readRange } from "./reader";

type Reply<T> = Promise<{ value: T; error?: undefined; kind?: undefined } | { value?: undefined; error: string; kind: string }>;
interface MirrorBridge {
  get(): Reply<{ dir: string; paused: boolean } | null>;
  pick(): Reply<{ dir: string; free: number; again: boolean } | null>;
  start(account: string): Reply<{ dir: string; paused: boolean }>;
  pause(on: boolean): Reply<{ dir: string; paused: boolean }>;
  stop(): Reply<void>;
  load(): Reply<{ account: string; index: CopyIndex; disk: OnDisk[]; free: number }>;
  save(index: CopyIndex): Reply<void>;
  begin(key: string, size: number): Reply<number>;
  write(key: string, offset: number, bytes: Uint8Array): Reply<void>;
  finish(key: string, rel: string, mtime: number, replace?: [number, number]): Reply<number>;
  leave(key: string): Reply<void>;
  move(from: string, to: string): Reply<void>;
  show(): Reply<unknown>;
}
const bridge = (): MirrorBridge | undefined => (globalThis as any).NimbusDesktop?.mirror;
export const mirrorAvailable = () => !!bridge();

class DiskError extends Error {
  constructor(message: string, readonly kind: string) {
    super(message);
  }
}
async function ask<T>(r: Reply<T>): Promise<T> {
  const a = await r;
  if (a.error !== undefined) throw new DiskError(a.error, a.kind);
  return a.value as T;
}
/** Problems with the drive itself: no use trying the next file. */
const stops = (e: unknown) => e instanceof DiskError && ["away", "full", "readonly", "off", "other"].includes(e.kind);

export interface MirrorStatus {
  dir: string | null;
  paused: boolean;
  state: "idle" | "checking" | "copying" | "away" | "error";
  /** Files and bytes still to copy in this round, and how many are in the copy. */
  left: number;
  bytes: number;
  done: number;
  /** What didn't work out: the drive, or some files. */
  note: string;
  /** When everything was last in the copy. */
  last: number;
}
const LAST = `${NS}-library-copy-last`;
export const useMirror = create<MirrorStatus>(() => ({
  dir: null, paused: false, state: "idle", left: 0, bytes: 0, done: 0, note: "", last: Number(localStorage.getItem(LAST)) || 0,
}));
const set = useMirror.setState;

const allowed = () => {
  const { backend, offline, lastSync, syncing } = useLibrary.getState();
  if (!backend || offline || !lastSync || syncing) return false;
  return backend.kind !== "demo" || localStorage.getItem(`${NS}-backup-demo`) === "1";
};
const going = () => !!useMirror.getState().dir && !useMirror.getState().paused && allowed();

let index: CopyIndex = {};
let running = false;
let again = false;
/** Counts up when the copy is stopped or moved elsewhere, so a round still under way ends. */
let round = 0;

const READ = 8 * CHUNK;
const WORKERS = 2;
/** Room left free on the drive. */
const SPARE = 100 * 1024 * 1024;

const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;

async function copyOne(job: Plan["copy"][number], ok: () => boolean) {
  const b = bridge()!;
  const { f, rel, replace } = job;
  let at = await ask(b.begin(f.key, f.size));
  set((s) => ({ bytes: Math.max(0, s.bytes - at) }));
  try {
    while (at < f.size) {
      if (!ok()) return false;
      const data = await readRange(f, at, at + READ, false);
      if (!data.length) throw new Error("The file ended early");
      await ask(b.write(f.key, at, data));
      at += data.length;
      set((s) => ({ bytes: Math.max(0, s.bytes - data.length) }));
    }
    if (!ok()) return false;
    const mtime = await ask(b.finish(f.key, rel, f.date, replace?.was));
    if (replace) delete index[replace.key];
    index[f.key] = [rel, f.size, mtime, f.lineage];
    return true;
  } finally {
    await b.leave(f.key).catch(() => {});
  }
}

/** Brings the copy up to date with the library. */
export async function runMirror() {
  const b = bridge();
  if (!b || !going()) return;
  if (running) return void (again = true);
  running = true;
  const mine = round;
  const ok = () => mine === round && going();
  let saved = Date.now();
  let dirty = false;
  const save = async (now = false) => {
    if (!dirty || (!now && Date.now() - saved < 5000)) return;
    saved = Date.now();
    dirty = false;
    await ask(b.save(index));
  };
  try {
    set({ state: "checking" });
    const at = await ask(b.load());
    if (!ok()) return;
    if (at.account !== accountKey()) throw new DiskError("This copy belongs to another Telegram account. Sign in to that one, or choose another folder.", "other");
    index = at.index;
    const { files, versions } = useLibrary.getState();
    const p = plan(files, versions, index, at.disk);
    if (Object.keys(p.adopt).length) {
      Object.assign(index, p.adopt);
      dirty = true;
    }
    let failed = 0;
    let why = "";
    const fail = (e: unknown) => {
      if (stops(e)) throw e;
      failed++;
      why ||= plainText(e);
    };
    for (const m of p.move) {
      if (!ok()) break;
      try {
        await ask(b.move(m.from, m.to));
        index[m.key] = [m.to, ...index[m.key].slice(1)] as CopyIndex[string];
        dirty = true;
        await save();
      } catch (e) {
        fail(e);
      }
    }
    // What fits, oldest first.
    let room = at.free - SPARE;
    const fits: Plan["copy"] = [];
    let over = 0;
    for (const c of p.copy) {
      if (c.f.size > room) over++;
      else {
        room -= c.f.size;
        fits.push(c);
      }
    }
    set({ state: fits.length ? "copying" : "checking", left: fits.length, bytes: fits.reduce((s, c) => s + c.f.size, 0), done: p.done + p.move.length });
    let next = 0;
    let stop: unknown;
    await Promise.all(Array.from({ length: WORKERS }, async () => {
      while (next < fits.length && ok() && !stop) {
        const job = fits[next++];
        try {
          if (!(await copyOne(job, () => ok() && !stop))) return;
          dirty = true;
          set((s) => ({ done: s.done + 1 }));
          await save();
        } catch (e) {
          if (stops(e)) stop = e;
          else fail(e);
        }
        set((s) => ({ left: Math.max(0, s.left - 1) }));
      }
    }));
    if (stop) throw stop;
    await save(true);
    if (!ok()) return;
    const notes = [
      over ? `Not enough room for ${plural(over, "file")}.` : "",
      failed ? `${plural(failed, "file")} couldn't be copied and will be tried again: ${why}` : "",
      p.broken ? `${plural(p.broken, "file")} left out: parts are missing in Telegram.` : "",
    ].filter(Boolean);
    const last = over || failed ? useMirror.getState().last : Date.now();
    set({ state: over || failed ? "error" : "idle", left: 0, bytes: 0, note: notes.join(" "), last });
    if (!over && !failed) localStorage.setItem(LAST, String(last));
  } catch (e) {
    await save(true).catch(() => {});
    if (mine === round) set({ state: e instanceof DiskError && e.kind === "away" ? "away" : "error", left: 0, bytes: 0, note: plainText(e) });
  } finally {
    running = false;
    const { state } = useMirror.getState();
    if (state === "checking" || state === "copying") set({ state: "idle", left: 0, bytes: 0 });
    if (again) {
      again = false;
      setTimeout(runMirror, 1000);
    }
  }
}

let started = false;
/** On start: carries on, and follows changes in the library. */
export async function startMirror() {
  const b = bridge();
  if (!b || started) return;
  started = true;
  const now = await ask(b.get()).catch(() => null);
  if (now) set(now);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let was = false;
  const kick = (soon: number) => {
    clearTimeout(timer);
    timer = setTimeout(runMirror, soon);
  };
  useLibrary.subscribe((s, p) => {
    const can = allowed();
    if (can && !was) kick(3000);
    else if (can && s.files !== p.files) kick(15_000);
    was = can;
  });
  was = allowed();
  if (was) kick(3000);
  // A drive that was unplugged is looked for more often than the folder is checked over.
  let n = 0;
  setInterval(() => (++n % 30 === 0 || useMirror.getState().state === "away") && runMirror(), 60_000);
}

export const pickMirror = () => ask(bridge()!.pick());
/** What a new copy would hold. */
export function mirrorSize() {
  const { files, versions } = useLibrary.getState();
  const p = plan(files, versions, {}, []);
  return { files: p.copy.length, bytes: p.copy.reduce((s, c) => s + c.f.size, 0) };
}
export async function beginMirror() {
  const now = await ask(bridge()!.start(accountKey()));
  round++;
  index = {};
  localStorage.removeItem(LAST);
  set({ ...now, state: "idle", note: "", last: 0, done: 0 });
  runMirror();
}
export async function pauseMirror(on: boolean) {
  set(await ask(bridge()!.pause(on)));
  if (!on) runMirror();
}
export async function stopMirror() {
  round++;
  await ask(bridge()!.stop());
  set({ dir: null, paused: false, state: "idle", note: "", left: 0, bytes: 0, done: 0 });
}
export const showMirror = () => bridge()!.show();
