/** Transfer manager: upload queue (split, hash, resume), download tracking and history. */
import { createSHA256 } from "hash-wasm";
import { createStore, del, entries, get, set } from "idb-keyval";
import { create } from "zustand";
import { CHUNK, MAX_PART_MB_PREMIUM, MiB } from "../config";
import { addItem, useLibrary } from "./library";
import { guessMime, normPath } from "./meta";
import { settings } from "./settings";
import { exifTaken, makeThumb } from "./thumbs";
import type { FileMeta, Src } from "./types";
import { MissingChunkError } from "./types";

const uplStore = createStore("nimbus-uploads", "pending");
const histStore = createStore("nimbus-history", "transfers");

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
  useTransfers.setState({ transfers: T().transfers.map((t) => (t.id === id ? { ...t, ...p } : t)) });
}

function finish(id: string, p: Partial<Transfer>) {
  const t = T().transfers.find((x) => x.id === id);
  if (!t) return;
  const done = { ...t, ...p, finished: Date.now(), speed: 0 };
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

export function enqueueUploads(list: File[] | FileList, folder: string, src: Src = "main") {
  for (const file of Array.from(list)) {
    const id = uid();
    files.set(id, file);
    useTransfers.setState({
      transfers: [
        ...T().transfers,
        { id, kind: "upload", name: file.name, size: file.size, done: 0, speed: 0, status: "queued", folder: normPath(folder), src, started: Date.now() },
      ],
    });
  }
  pump();
}

/** Continue an interrupted upload; the file must be the same (name, size, date). */
export function resumePending(p: PendingUpload, file: File): boolean {
  if (file.name !== p.name || file.size !== p.size || file.lastModified !== p.lastModified) return false;
  enqueueUploads([file], p.folder, p.src);
  return true;
}

export function cancelTransfer(id: string) {
  const t = T().transfers.find((x) => x.id === id);
  if (!t) return;
  if (t.status === "queued" || t.status === "paused") finish(id, { status: "canceled" });
  else aborts.get(id)?.abort("cancel");
}

export function pauseTransfer(id: string) {
  aborts.get(id)?.abort("pause");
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
  try {
    await upload(t, file, ctl.signal);
    finish(id, { status: "done", done: t.size });
  } catch (e: any) {
    if (ctl.signal.aborted && ctl.signal.reason === "pause") {
      patch(id, { status: "paused", speed: 0 });
    } else if (ctl.signal.aborted) {
      finish(id, { status: "canceled" });
    } else {
      console.error(e);
      finish(id, { status: "error", error: String(e?.errorMessage || e?.message || e) });
    }
  } finally {
    aborts.delete(id);
    refreshPending();
  }
}

const randomId = () => Math.random().toString(36).slice(2, 12);

async function upload(t: Transfer, file: File, signal: AbortSignal) {
  const backend = useLibrary.getState().backend;
  if (!backend) throw new Error("Not connected");
  if (useLibrary.getState().offline) throw new Error("You're offline. Retry the upload when you're connected.");
  const s = settings();
  const folder = t.folder || "/";
  const src = t.src || "main";
  const fp = fingerprint(file, folder, src);
  const fresh: PendingUpload = {
    fp, name: file.name, size: file.size, lastModified: file.lastModified, folder, src,
    splitMB: Math.max(1, Math.min(MAX_PART_MB_PREMIUM, s.splitMB)), doneSplits: [], hashState: null, created: Date.now(),
  };
  const rec: PendingUpload = (await get(fp, uplStore)) || fresh;
  const splitBytes = rec.splitMB * MiB;
  const nSplit = file.size > splitBytes ? Math.ceil(file.size / splitBytes) : 1;
  if (nSplit > 1 && !rec.group) rec.group = randomId();
  await set(fp, rec, uplStore);

  const hasher = s.verifyHash ? await createSHA256() : null;
  if (hasher) {
    if (rec.hashState) hasher.load(rec.hashState);
    else hasher.init();
  }
  const mime = file.type || guessMime(file.name);
  const thumb = s.makeThumbs && !rec.doneSplits.includes(0) ? await makeThumb(file) : { blob: null, video: null };
  const taken = /\.jpe?g$/i.test(file.name) || file.type === "image/jpeg" ? await exifTaken(file) : undefined;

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

  for (let k = 0; k < nSplit; k++) {
    if (rec.doneSplits.includes(k)) continue;
    const part = file.slice(k * splitBytes, Math.min(file.size, (k + 1) * splitBytes));
    const partName = nSplit > 1 ? `${file.name}.${String(k + 1).padStart(3, "0")}` : file.name;
    // The app may have closed right after this part was stored but before it was recorded.
    const stored = rec.group && useLibrary.getState().items.find(
      (it) => it.src === src && it.meta?.g === rec.group && it.meta?.i === k && it.size === part.size,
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
    const session = await backend.beginUpload(part.size, partName, `${fp}#${k}`);
    const workers = Math.max(1, Math.min(8, s.workers));
    const inflight = new Set<Promise<void>>();
    let partDone = 0;
    const readChunk = async (i: number) =>
      new Uint8Array(await part.slice(i * CHUNK, Math.min(part.size, (i + 1) * CHUNK)).arrayBuffer());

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
      const p = backend.uploadChunk(session, i, bytes).then(() => {
        partDone += bytes.length;
        report(base + partDone);
      });
      inflight.add(p);
      p.finally(() => inflight.delete(p)).catch(() => {});
      if (inflight.size >= workers) await Promise.race(inflight);
    }
    await Promise.all(inflight);
    if (signal.aborted) throw new Error("aborted");

    const last = k === nSplit - 1;
    const meta: FileMeta = { v: 1, p: folder };
    if (nSplit > 1) Object.assign(meta, { n: file.name, g: rec.group, i: k, c: nSplit, t: file.size });
    if (last && hasher) meta.h = hasher.digest("hex");
    if (taken && k === 0) meta.ct = taken;
    const opts = {
      src, name: partName, mime: nSplit > 1 ? "application/octet-stream" : mime, meta, displayName: file.name,
      thumb: k === 0 ? thumb.blob : null, video: k === 0 && nSplit === 1 ? thumb.video : null,
    };
    let raw;
    for (let attempt = 0; ; attempt++) {
      try {
        raw = await backend.finishUpload(session, opts);
        break;
      } catch (e) {
        if (!(e instanceof MissingChunkError) || attempt > 5) throw e;
        await backend.uploadChunk(session, e.index, await readChunk(e.index));
      }
    }
    addItem(raw);
    base += part.size;
    rec.doneSplits.push(k);
    if (hasher && !last) rec.hashState = hasher.save();
    await set(fp, rec, uplStore);
  }
  await del(fp, uplStore);
}

// ---- downloads (served through the service worker) ------------------------

const dlSpeed = new Map<string, { t: number; b: number; s: number }>();

export function startDownload(name: string, size: number, note?: string): string {
  const id = uid();
  useTransfers.setState({
    transfers: [...T().transfers, { id, kind: "download", name, size, done: 0, speed: 0, status: "running", started: Date.now(), note }],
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
