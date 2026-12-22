/** Transfer manager: upload queue (split, hash, resume), download tracking and history. */
import { checkSignIn, plainText } from "./plainError";
import { createSHA256 } from "hash-wasm";
import { createStore, del, entries, get, set } from "idb-keyval";
import { create } from "zustand";
import { CHUNK, MAX_PART_MB_PREMIUM, MiB, NS } from "../config";
import { addItem, keepAsVersion, useLibrary } from "./library";
import { fileMime, metaFits, normPath } from "./meta";
import { settings } from "./settings";
import { exifInfo, makeThumb } from "./thumbs";
import { type Inner, PIECE_PLAIN, ctr, fileCipher, newFileKey, rememberPlain, sealInner, sealPiece, sealedSize, vaultUnlocked } from "./vaultCrypto";
import type { FileMeta, RawItem, Src } from "./types";
import { MissingChunkError } from "./types";

const uplStore = createStore(`${NS}-uploads`, "pending");
const histStore = createStore(`${NS}-history`, "transfers");

export type TransferStatus = "queued" | "running" | "paused" | "done" | "error" | "canceled";

export interface Transfer {
  id: string;
  kind: "upload" | "download";
  name: string;
  size: number;
  done: number;
  speed: number;
  status: TransferStatus;
  error?: string;
  folder?: string;
  src?: Src;
  started: number;
  finished?: number;
  note?: string;
  /** Upload into the private vault (encrypted on this device). */
  vault?: boolean;
  /** Extra metadata stored with the first part (Nimbus TV: media details). */
  extra?: Partial<FileMeta>;
  /** Replaces this file (by key): once the upload is complete, that one becomes an earlier version. */
  supersede?: string;
  /** When bytes last moved (a running transfer with none for STALL_MS is stalled). */
  moved?: number;
}

/** No bytes for this long while running: show it as stalled. */
export const STALL_MS = 30_000;
/** How long a running transfer has gone without moving, or 0 if it's fine. */
export function stalledFor(t: Pick<Transfer, "status" | "moved" | "started">, now = Date.now()): number {
  if (t.status !== "running") return 0;
  const quiet = now - (t.moved ?? t.started);
  return quiet >= STALL_MS ? quiet : 0;
}

export interface UploadOptions {
  /** Extra metadata for the first part. */
  extra?: (file: File) => Partial<FileMeta> | undefined;
  /** Key of an existing file this upload replaces (kept as an earlier version). */
  supersede?: (file: File) => string | undefined;
  /** Called when the upload is stored (or was already there), with the file's key. */
  onDone?: (file: File, key: string) => void;
  /** Called when the upload fails or is cancelled. */
  onFail?: (file: File, error: string) => void;
}

/** An upload that didn't finish; the same file has to be picked again to continue it. */
export interface PendingUpload {
  fp: string;
  name: string;
  size: number;
  lastModified: number;
  folder: string;
  src: Src;
  group?: string;
  splitMB: number;
  doneSplits: number[];
  hashState?: Uint8Array | null;
  created: number;
  /** Vault upload: wrapped file key (the same key must be used when it resumes) and stored name. */
  vault?: boolean;
  vk?: string;
  vname?: string;
  /** Vault file format: 2 for uploads started with this version; absent (1) for older ones, which resume as 1. */
  vf?: 2;
}

interface TState {
  transfers: Transfer[];
  history: Transfer[];
  pending: PendingUpload[];
}

export const useTransfers = create<TState>(() => ({ transfers: [], history: [], pending: [] }));

const files = new Map<string, File>();
const aborts = new Map<string, AbortController>();
const T = () => useTransfers.getState();
const uid = () => Math.random().toString(36).slice(2, 10);

function patch(id: string, p: Partial<Transfer>) {
  useTransfers.setState({
    transfers: T().transfers.map((t) => {
      if (t.id !== id) return t;
      const moved = (p.done !== undefined && p.done !== t.done) || (p.status === "running" && t.status !== "running") ? Date.now() : t.moved;
      return { ...t, ...p, moved };
    }),
  });
}

function finish(id: string, p: Partial<Transfer>) {
  const t = T().transfers.find((x) => x.id === id);
  if (!t) return;
  const done = { ...t, ...p, finished: Date.now(), speed: 0 };
  if (done.vault) done.name = "Vault file"; // the history is kept on the device: don't list vault names
  files.delete(id);
  aborts.delete(id);
  const history = [done, ...T().history].slice(0, 200);
  useTransfers.setState({ transfers: T().transfers.filter((x) => x.id !== id), history });
  set("list", history, histStore).catch(() => {});
}

export async function loadTransferState() {
  const history = ((await get("list", histStore)) as Transfer[]) || [];
  const pending = (await entries(uplStore)).map(([, v]) => v as PendingUpload);
  useTransfers.setState({ history, pending });
}

async function refreshPending() {
  useTransfers.setState({ pending: (await entries(uplStore)).map(([, v]) => v as PendingUpload) });
}

export function clearHistory() {
  useTransfers.setState({ history: [] });
  set("list", [], histStore).catch(() => {});
}

export async function forgetPending(fp: string) {
  await del(fp, uplStore);
  await refreshPending();
}

// ---- uploads -------------------------------------------------------------

export function fingerprint(file: File, folder: string, src: Src) {
  return `${file.name}|${file.size}|${file.lastModified}|${normPath(folder)}|${src}`;
}

/** Vault uploads are remembered by a hash, so interrupted ones don't list the file's name. */
async function vaultFingerprint(file: File) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${file.name}|${file.size}|${file.lastModified}`));
  return "vault|" + Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function enqueueUploads(
  list: File[] | FileList, folder: string, src: Src = "main", vault = false,
  extraOrOpts?: ((file: File) => Partial<FileMeta> | undefined) | UploadOptions,
): string[] {
  const opts: UploadOptions = typeof extraOrOpts === "function" ? { extra: extraOrOpts } : extraOrOpts || {};
  const extra = opts.extra;
  const ids: string[] = [];
  for (const file of Array.from(list)) {
    const id = uid();
    ids.push(id);
    files.set(id, file);
    if (opts.onDone || opts.onFail) hooks.set(id, { file, onDone: opts.onDone, onFail: opts.onFail });
    useTransfers.setState({
      transfers: [
        ...T().transfers,
        {
          id, kind: "upload", name: file.name, size: file.size, done: 0, speed: 0, status: "queued",
          folder: vault ? "/" : normPath(folder), src: vault ? "main" : src, started: Date.now(), vault: vault || undefined,
          extra: vault ? undefined : extra?.(file),
          supersede: vault ? undefined : opts.supersede?.(file),
        },
      ],
    });
  }
  pump();
  return ids;
}

/** Continue an interrupted upload; the file must be the same (name, size, date). */
export function resumePending(p: PendingUpload, file: File): boolean {
  if ((!p.vault && file.name !== p.name) || file.size !== p.size || file.lastModified !== p.lastModified) return false;
  enqueueUploads([file], p.folder, p.src, !!p.vault);
  return true;
}

export function cancelTransfer(id: string) {
  const t = T().transfers.find((x) => x.id === id);
  if (!t) return;
  if (t.status === "queued" || t.status === "paused") {
    const [file, hook] = [files.get(id), hooks.get(id)];
    finish(id, { status: "canceled" });
    hooks.delete(id);
    if (file) hook?.onFail?.(file, "canceled"); // whoever queued it isn't left waiting
  } else aborts.get(id)?.abort("cancel");
}

export function pauseTransfer(id: string) {
  aborts.get(id)?.abort("pause");
}

const restarts = new Set<string>();
/** A stalled upload: drop the stuck connection and pick up again (parts already sent are kept). */
export function restartTransfer(id: string) {
  if (!aborts.has(id)) return;
  restarts.add(id);
  aborts.get(id)!.abort("pause");
}

export function resumeTransfer(id: string) {
  const t = T().transfers.find((x) => x.id === id);
  if (t?.status === "paused") {
    patch(id, { status: "queued", error: undefined });
    pump();
  }
}

export function retryTransfer(t: Transfer) {
  const file = files.get(t.id);
  if (file) {
    patch(t.id, { status: "queued", error: undefined });
    pump();
  }
}

function pump() {
  const limit = Math.max(1, Math.min(4, settings().parallelUploads));
  let running = T().transfers.filter((t) => t.kind === "upload" && t.status === "running").length;
  for (const t of T().transfers) {
    if (running >= limit) break;
    if (t.kind === "upload" && t.status === "queued") {
      running++;
      patch(t.id, { status: "running" });
      runUpload(t.id).finally(pump);
    }
  }
}

async function runUpload(id: string) {
  const ctl = new AbortController();
  aborts.set(id, ctl);
  const t = T().transfers.find((x) => x.id === id)!;
  const file = files.get(id)!;
  const hook = hooks.get(id);
  try {
    // Replacing a file with identical content: nothing to upload.
    const older = t.supersede ? useLibrary.getState().files.find((f) => f.key === t.supersede) : undefined;
    if (older?.hash && older.size === file.size && (await sha256Of(file, ctl.signal)) === older.hash) {
      finish(id, { status: "done", done: t.size, note: "Already up to date" });
      hooks.delete(id);
      hook?.onDone?.(file, older.key);
      return;
    }
    const key = await upload(t, file, ctl.signal);
    if (older && key) await keepAsVersion(older.key, key).catch((e) => console.error("keeping the earlier version failed", e));
    finish(id, { status: "done", done: t.size, note: older ? "Replaced, earlier version kept" : undefined });
    hooks.delete(id);
    hook?.onDone?.(file, key);
    if (key) tellUploaded(file, key);
  } catch (e: any) {
    if (ctl.signal.aborted && ctl.signal.reason === "pause") {
      patch(id, { status: "paused", speed: 0 });
      if (restarts.delete(id)) queueMicrotask(() => resumeTransfer(id));
    } else if (ctl.signal.aborted) {
      finish(id, { status: "canceled" });
      hooks.delete(id);
      hook?.onFail?.(file, "canceled");
    } else {
      console.error(e);
      const error = plainText(e);
      checkSignIn(e);
      finish(id, { status: "error", error });
      hooks.delete(id);
      hook?.onFail?.(file, error);
    }
  } finally {
    aborts.delete(id);
    refreshPending();
  }
}

const randomId = () => Math.random().toString(36).slice(2, 12);
let spaceStored: (raw: RawItem) => void = () => {};
export const setSpaceStored = (fn: (raw: RawItem) => void) => void (spaceStored = fn);
const hooks = new Map<string, { file: File; onDone?: UploadOptions["onDone"]; onFail?: UploadOptions["onFail"] }>();
const uploadedListeners: ((file: File, key: string) => void)[] = [];
/** Called after every finished upload, with the file as it was on this device (text search reads it from here). */
export const onUploaded = (f: (file: File, key: string) => void) => void uploadedListeners.push(f);
const tellUploaded = (file: File, key: string) => {
  for (const f of uploadedListeners) {
    try {
      f(file, key);
    } catch (e) {
      console.error(e);
    }
  }
};

async function sha256Of(file: File, signal: AbortSignal) {
  const h = await createSHA256();
  h.init();
  for (let pos = 0; pos < file.size; pos += 8 * CHUNK) {
    if (signal.aborted) throw new Error("aborted");
    h.update(new Uint8Array(await file.slice(pos, Math.min(file.size, pos + 8 * CHUNK)).arrayBuffer()));
  }
  return h.digest("hex");
}

/** Uploads a file (resuming where it stopped) and returns its key in the library. */
/** Wait for p, but stop as soon as the transfer is paused or canceled: a hung request can't hold it. */
export function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error("aborted"));
    signal.addEventListener("abort", stop, { once: true });
    p.then(
      (v) => { signal.removeEventListener("abort", stop); resolve(v); },
      (e) => { signal.removeEventListener("abort", stop); reject(e); },
    );
  });
}

async function upload(t: Transfer, file: File, signal: AbortSignal): Promise<string> {
  const backend = useLibrary.getState().backend;
  if (!backend) throw new Error("Not connected");
  if (useLibrary.getState().offline) throw new Error("You're offline. Retry the upload when you're connected.");
  const s = settings();
  const vault = !!t.vault;
  if (vault && !vaultUnlocked()) throw new Error("Unlock the vault to upload into it.");
  const folder = t.folder || "/";
  const src = t.src || "main";
  const fp = vault ? await vaultFingerprint(file) : fingerprint(file, folder, src);
  const fresh: PendingUpload = {
    fp, name: vault ? "Vault file" : file.name, size: file.size, lastModified: file.lastModified, folder, src,
    splitMB: Math.max(1, Math.min(MAX_PART_MB_PREMIUM, s.splitMB)), doneSplits: [], hashState: null, created: Date.now(),
    vault: vault || undefined,
  };
  const rec: PendingUpload = (await get(fp, uplStore)) || fresh;
  if (vault && !rec.vk) {
    rec.vk = await newFileKey();
    rec.vname = randomId();
    rec.vf = 2;
  }
  // Vault v2: each stored chunk is one sealed piece holding PIECE_PLAIN file bytes, so a part of
  // splitMB stored megabytes holds a little less of the file. Parts always end on a piece boundary.
  const sealed = vault && rec.vf === 2;
  const piecesPerSplit = (rec.splitMB * MiB) / CHUNK;
  const splitBytes = sealed ? piecesPerSplit * PIECE_PLAIN : rec.splitMB * MiB;
  const stepBytes = sealed ? PIECE_PLAIN : CHUNK;
  const storedSize = (plain: number) => (sealed ? sealedSize(plain) : plain);
  const nSplit = file.size > splitBytes ? Math.ceil(file.size / splitBytes) : 1;
  if (nSplit > 1 && !rec.group) rec.group = randomId();
  await set(fp, rec, uplStore);
  // Same key for the whole file (and after a resume): parts are encrypted at their offset in the file.
  const cipher = vault ? await fileCipher(rec.vk!) : null;
  if (vault) {
    // The encrypted details must fit in Telegram's caption: check before uploading any data.
    const probe: Inner = { n: file.name, m: fileMime(file), p: "/", h: "0".repeat(64), ct: Date.now(), ...(sealed ? { sz: file.size } : {}) };
    const m: FileMeta = { v: 1, p: "/", vk: rec.vk, e: await sealInner(probe), g: "x".repeat(10), i: 999, c: 999, t: file.size };
    if (!metaFits(m)) throw new Error("This file's name is too long for the vault. Rename it shorter and try again.");
  }

  const hasher = s.verifyHash ? await createSHA256() : null;
  if (hasher) {
    if (rec.hashState) hasher.load(rec.hashState);
    else hasher.init();
  }
  const mime = fileMime(file);
  const thumb = !vault && s.makeThumbs && !rec.doneSplits.includes(0) ? await makeThumb(file) : { blob: null, video: null };
  const exif = /\.jpe?g$/i.test(file.name) || file.type === "image/jpeg" ? await exifInfo(file) : {};
  const taken = exif.taken;

  let base = rec.doneSplits.reduce((sum, k) => sum + Math.min(splitBytes, file.size - k * splitBytes), 0);
  let lastT = performance.now();
  let lastBytes = base;
  let speed = 0;
  const report = (done: number) => {
    const now = performance.now();
    if (now - lastT > 700) {
      const cur = ((done - lastBytes) * 1000) / (now - lastT);
      speed = speed ? speed * 0.6 + cur * 0.4 : cur;
      lastT = now;
      lastBytes = done;
    }
    patch(t.id, { done, speed, note: nSplit > 1 ? `Part ${Math.min(nSplit, rec.doneSplits.length + 1)} of ${nSplit}` : undefined });
  };
  report(base);

  let lastRaw: RawItem | undefined;
  for (let k = 0; k < nSplit; k++) {
    if (rec.doneSplits.includes(k)) continue;
    const part = file.slice(k * splitBytes, Math.min(file.size, (k + 1) * splitBytes));
    const partOffset = k * splitBytes;
    const partName = vault
      ? `${rec.vname}${nSplit > 1 ? "." + String(k + 1).padStart(3, "0") : ""}.bin`
      : nSplit > 1 ? `${file.name}.${String(k + 1).padStart(3, "0")}` : file.name;
    // The app may have closed right after this part was stored but before it was recorded.
    const stored = rec.group && useLibrary.getState().items.find(
      (it) => it.src === src && it.meta?.g === rec.group && it.meta?.i === k && it.size === storedSize(part.size),
    );
    if (stored) {
      if (hasher) {
        for (let pos = 0; pos < part.size; pos += 8 * CHUNK) {
          hasher.update(new Uint8Array(await part.slice(pos, Math.min(part.size, pos + 8 * CHUNK)).arrayBuffer()));
        }
        if (k < nSplit - 1) rec.hashState = hasher.save();
      }
      base += part.size;
      rec.doneSplits.push(k);
      await set(fp, rec, uplStore);
      report(base);
      continue;
    }
    // A vault upload's resume key names its file key, so pieces encrypted with another key are never reused.
    const session = await backend.beginUpload(storedSize(part.size), partName, vault ? `${fp}#${k}#${rec.vk!.slice(0, 11)}` : `${fp}#${k}`);
    const workers = Math.max(1, Math.min(8, s.workers));
    const inflight = new Set<Promise<void>>();
    let partDone = 0;
    const readChunk = async (i: number) =>
      new Uint8Array(await part.slice(i * stepBytes, Math.min(part.size, (i + 1) * stepBytes)).arrayBuffer());
    const seal = (i: number, bytes: Uint8Array) =>
      !cipher || !bytes.length ? Promise.resolve(bytes) // an empty file has nothing to seal
      : sealed ? sealPiece(cipher, k * piecesPerSplit + i, file.size, bytes)
      : ctr(cipher, partOffset + i * CHUNK, bytes);

    // Read sequentially (so the hash sees bytes in order), upload in parallel.
    for (let i = 0; i < session.totalParts; i++) {
      if (signal.aborted) throw new Error("aborted");
      const bytes = await readChunk(i);
      hasher?.update(bytes);
      if (session.done.has(i)) {
        partDone += bytes.length;
        report(base + partDone);
        continue;
      }
      const p = seal(i, bytes).then((data) => backend.uploadChunk(session, i, data)).then(() => {
        partDone += bytes.length;
        report(base + partDone);
      });
      inflight.add(p);
      p.finally(() => inflight.delete(p)).catch(() => {});
      if (inflight.size >= workers) await untilAborted(Promise.race(inflight), signal);
    }
    await untilAborted(Promise.all(inflight), signal);
    if (signal.aborted) throw new Error("aborted");

    const last = k === nSplit - 1;
    let meta: FileMeta = { v: 1, p: folder };
    let inner: Inner | null = null;
    if (vault) {
      // Readable: only the wrapped key and how parts fit together. Everything else is encrypted.
      inner = { n: file.name, m: mime, p: "/", ...(sealed ? { sz: file.size } : {}) };
      if (last && hasher) inner.h = hasher.digest("hex");
      if (taken && k === 0) inner.ct = taken;
      meta = { v: 1, p: "/", vk: rec.vk, e: await sealInner(inner) };
      if (nSplit > 1) Object.assign(meta, { g: rec.group, i: k, c: nSplit, t: file.size });
      // Also readable for single-part v2 files: an older app that rewrites the encrypted details
      // (rename, tags) leaves out sz but keeps this. A wrong value only makes the pieces fail their check.
      else if (sealed) meta.t = file.size;
    } else {
      if (nSplit > 1) Object.assign(meta, { n: file.name, g: rec.group, i: k, c: nSplit, t: file.size });
      if (last && hasher) meta.h = hasher.digest("hex");
      if (taken && k === 0) meta.ct = taken;
      // Where it was taken (for the photo map); never stored for vault files.
      if (exif.gps && k === 0) meta.gp = exif.gps;
      if (k === 0 && t.extra) Object.assign(meta, t.extra);
    }
    const opts = vault
      ? { src, name: partName, mime: "application/octet-stream", meta, displayName: "", thumb: null, video: null }
      : {
          src, name: partName, mime: nSplit > 1 ? "application/octet-stream" : mime, meta, displayName: file.name,
          thumb: k === 0 ? thumb.blob : null, video: k === 0 && nSplit === 1 ? thumb.video : null, image: k === 0 && nSplit === 1 ? thumb.image : null,
        };
    let raw;
    for (let attempt = 0; ; attempt++) {
      try {
        raw = await backend.finishUpload(session, opts);
        break;
      } catch (e) {
        if (!(e instanceof MissingChunkError) || attempt > 5) throw e;
        await backend.uploadChunk(session, e.index, await seal(e.index, await readChunk(e.index)));
      }
    }
    if (inner) rememberPlain(raw, inner);
    // A shared space's files aren't part of your library (see spaces.ts).
    if (raw.src.startsWith("space:")) spaceStored(raw);
    else addItem(raw);
    base += part.size;
    rec.doneSplits.push(k);
    if (hasher && !last) rec.hashState = hasher.save();
    await set(fp, rec, uplStore);
    lastRaw = raw;
  }
  await del(fp, uplStore);
  // (An empty key: a single-part upload that was already stored before the app restarted.)
  return nSplit > 1 ? `g:${src}:${rec.group}` : lastRaw ? `m:${src}:${lastRaw.id}` : "";
}

// ---- downloads (served through the service worker) ------------------------

const dlSpeed = new Map<string, { t: number; b: number; s: number }>();

export function startDownload(name: string, size: number, note?: string, vault?: boolean): string {
  const id = uid();
  useTransfers.setState({
    transfers: [...T().transfers, { id, kind: "download", name, size, done: 0, speed: 0, status: "running", started: Date.now(), moved: Date.now(), note, vault: vault || undefined }],
  });
  dlSpeed.set(id, { t: performance.now(), b: 0, s: 0 });
  return id;
}

export function progressDownload(id: string, done: number) {
  const t = T().transfers.find((x) => x.id === id);
  if (!t) return;
  const m = dlSpeed.get(id)!;
  const now = performance.now();
  if (now - m.t > 700) {
    const cur = ((done - m.b) * 1000) / (now - m.t);
    m.s = m.s ? m.s * 0.6 + cur * 0.4 : cur;
    m.t = now;
    m.b = done;
  }
  patch(id, { done, speed: m.s });
  if (done >= t.size) finishDownload(id);
}

export function finishDownload(id: string, error?: string) {
  dlSpeed.delete(id);
  finish(id, error ? { status: "error", error } : { status: "done" });
}
