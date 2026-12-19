/**
 * Offline copies: chosen files are saved on this device in CHUNK-sized pieces, so they open
 * (and stream) without internet. Pieces are stored exactly as read from storage, keyed by
 * account + storage location + message, so copies from different storages never mix.
 */
import { clear, createStore, del, delMany, get, getMany, keys, set, setMany } from "idb-keyval";
import { create } from "zustand";
import { CHUNK, NS } from "../config";
import type { Backend, CloudFile, RawItem } from "./types";

const store = createStore(`${NS}-offline`, "chunks");

interface OfflineMeta {
  key: string;
  name: string;
  size: number;
  parts: { src: string; id: number; size: number }[];
  savedAt: number;
}

export const useOffline = create<{ keys: Set<string>; sizes: Map<string, number>; saving: Record<string, number> }>(() => ({
  keys: new Set(),
  sizes: new Map(),
  saving: {},
}));

let scope = "";
let networkOff = false;

/** While offline, reads of files that aren't kept offline fail at once with a clear message. */
export const setNetworkOff = (off: boolean) => {
  networkOff = off;
};
export const isNetworkOff = () => networkOff;
export const NOT_OFFLINE = "You're offline, and this file isn't kept on this device. Connect to the internet to open it.";
let partSet = new Set<string>();
const metas = new Map<string, OfflineMeta>();

const pk = (p: { src: string; id: number }) => `${p.src}:${p.id}`;
const chunkKey = (p: { src: string; id: number }, i: number) => `${scope}|c|${p.src}:${p.id}:${i}`;
const metaKey = (fileKey: string) => `${scope}|m|${fileKey}`;
const chunkCount = (size: number) => Math.max(1, Math.ceil(size / CHUNK));

export const isOffline = (fileKey: string) => useOffline.getState().keys.has(fileKey);

function publish() {
  useOffline.setState({ keys: new Set(metas.keys()), sizes: new Map([...metas].map(([k, m]) => [k, m.size])) });
}

/** Load the list of offline files for this account/storage. Call before the first read. */
export async function loadOffline(newScope: string) {
  scope = newScope;
  partSet = new Set();
  metas.clear();
  for (const k of await keys(store)) {
    if (typeof k !== "string" || !k.startsWith(`${scope}|m|`)) continue;
    const m: OfflineMeta | undefined = await get(k, store);
    if (!m) continue;
    metas.set(m.key, m);
    m.parts.forEach((p) => partSet.add(pk(p)));
  }
  publish();
}

export const hasOfflinePart = (item: RawItem) => partSet.has(pk(item));

export async function offlineChunk(item: RawItem, i: number): Promise<Uint8Array | undefined> {
  return get(chunkKey(item, i), store);
}

export function offlineBytes() {
  let n = 0;
  for (const m of metas.values()) n += m.size;
  return n;
}

/** Copy every part of a file onto this device. */
/** Bytes of chunk i of a piece (all are CHUNK long but the last). */
const chunkLen = (size: number, i: number) => Math.max(0, Math.min(CHUNK, size - i * CHUNK));

export interface OfflineOpts {
  /**
   * Keep what was saved when it fails or is stopped, so the next try goes on from there (Nimbus TV
   * downloads). Then `dropPartial` removes what was saved of a download that won't be tried again.
   */
  resume?: boolean;
  /** Stop between pieces (throws an AbortError). */
  signal?: AbortSignal;
}

/** A download that won't be tried again: remove the pieces saved so far (not a finished offline copy). */
export async function dropPartial(file: CloudFile) {
  if (metas.has(file.key)) return;
  await dropChunks(file.parts.filter((p) => !partSet.has(pk(p))));
}

export async function makeOffline(backend: Backend, file: CloudFile, onProgress?: (done: number) => void, opts: OfflineOpts = {}) {
  if (metas.has(file.key)) return;
  if (networkOff) throw new Error("You're offline. Connect to the internet to keep files offline.");
  if (file.missing.length) throw new Error("Some parts of this file are missing in Telegram.");
  navigator.storage?.persist?.().catch(() => {});
  const parts = [...file.parts];
  let done = 0;
  useOffline.setState((s) => ({ saving: { ...s.saving, [file.key]: 0 } }));
  try {
    for (const part of parts) {
      const n = chunkCount(part.size);
      for (let i = 0; i < n; i += 8) {
        const count = Math.min(8, n - i);
        if (opts.signal?.aborted) throw new DOMException("Stopped", "AbortError");
        if (opts.resume) {
          // Saved by an earlier try: skip it.
          const have = await getMany(Array.from({ length: count }, (_, j) => chunkKey(part, i + j)), store);
          if (have.every((c) => c)) {
            for (let j = 0; j < count; j++) done += chunkLen(part.size, i + j);
            onProgress?.(done);
            useOffline.setState((s) => ({ saving: { ...s.saving, [file.key]: file.size ? Math.min(1, done / file.size) : 1 } }));
            continue;
          }
        }
        const arr = await backend.readChunks(part, i, count);
        if (!arr.length) throw new Error("Couldn't read the file from storage.");
        await setMany(arr.map((c, j) => [chunkKey(part, i + j), c] as [string, Uint8Array]), store);
        done += arr.reduce((s, c) => s + c.length, 0);
        onProgress?.(done);
        useOffline.setState((s) => ({ saving: { ...s.saving, [file.key]: file.size ? Math.min(1, done / file.size) : 1 } }));
      }
    }
    // Vault files: nothing readable goes to disk (the pieces stay encrypted, the name isn't kept).
    const meta: OfflineMeta = { key: file.key, name: file.vault ? "" : file.name, size: file.size, parts: parts.map((p) => ({ src: p.src, id: p.id, size: p.size })), savedAt: Date.now() };
    await set(metaKey(file.key), meta, store);
    metas.set(file.key, meta);
    parts.forEach((p) => partSet.add(pk(p)));
    publish();
  } catch (e: any) {
    // Pieces another offline copy uses stay; with `resume` the new ones stay too, for the next try.
    if (!opts.resume) await dropChunks(parts.filter((p) => !partSet.has(pk(p)))).catch(() => {});
    if (e?.name === "QuotaExceededError" || /quota/i.test(String(e?.message))) {
      throw new Error("Not enough free space on this device to keep this file offline.");
    }
    throw e;
  } finally {
    useOffline.setState((s) => {
      const saving = { ...s.saving };
      delete saving[file.key];
      return { saving };
    });
  }
}

async function dropChunks(parts: { src: string; id: number; size: number }[]) {
  for (const p of parts) {
    const ks = Array.from({ length: chunkCount(p.size) }, (_, i) => chunkKey(p, i));
    for (let i = 0; i < ks.length; i += 500) await delMany(ks.slice(i, i + 500), store);
    partSet.delete(pk(p));
  }
}

export async function removeOffline(fileKey: string) {
  const m = metas.get(fileKey);
  if (!m) return;
  await dropChunks(m.parts);
  await del(metaKey(fileKey), store);
  metas.delete(fileKey);
  publish();
}

/** Drop copies whose messages are gone (deleted here, in Telegram, or replaced). */
export async function reconcileOffline(items: RawItem[], which: "own" | "shared" = "own") {
  const live = new Set(items.map((i) => pk(i)));
  for (const [k, m] of [...metas]) {
    // Files shared with you (Nimbus TV) aren't in your storage's list: they're checked against their share's.
    const shared = m.parts.some((p) => p.src.startsWith("share:"));
    if (shared !== (which === "shared")) continue;
    if (m.parts.some((p) => !live.has(pk(p)))) await removeOffline(k);
  }
}

export async function clearAllOffline() {
  for (const k of [...metas.keys()]) await removeOffline(k);
}

/** Logout: remove every offline copy on this device, for every account. */
export async function wipeOffline() {
  await clear(store);
  partSet = new Set();
  metas.clear();
  publish();
}
