/** Reads byte ranges of a (possibly split) cloud file, chunk by chunk, with a small cache. */
import { CHUNK, MiB } from "../config";
import { NOT_OFFLINE, hasOfflinePart, isNetworkOff, offlineChunk } from "./offline";
import { settings } from "./settings";
import { DAMAGED, PIECE_PLAIN, type FileCipher, ctr, fileCipher, openPiece } from "./vaultCrypto";
import type { Backend, CloudFile, RawItem } from "./types";

let backend: Backend | null = null;
export function setReaderBackend(b: Backend | null) {
  backend = b;
  cache.clear();
  resetWarm();
}

const cache = new Map<string, Uint8Array>();
const inflight = new Map<string, Promise<Uint8Array>>();
let cacheBytes = 0;

function remember(key: string, data: Uint8Array) {
  if (cache.has(key)) return;
  cache.set(key, data);
  cacheBytes += data.length;
  const limit = Math.max(8, settings().cacheMB) * MiB;
  for (const [k, v] of cache) {
    if (cacheBytes <= limit) break;
    cache.delete(k);
    cacheBytes -= v.length;
  }
}

function forget(key: string) {
  const v = cache.get(key);
  if (v && cache.delete(key)) cacheBytes -= v.length;
}

export function clearChunkCache() {
  cache.clear();
  cacheBytes = 0;
}

export function chunkCacheSize() {
  return cacheBytes;
}

const ck = (item: RawItem, i: number) => `${item.src}:${item.id}:${i}`;

/** Fetch chunks [first, first+count) of one stored part, using the cache and batching misses. */
async function chunks(item: RawItem, first: number, count: number, keep = true): Promise<Uint8Array[]> {
  const out: Uint8Array[] = new Array(count);
  let i = 0;
  while (i < count) {
    const key = ck(item, first + i);
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key); // refresh LRU position
      cache.set(key, hit);
      out[i++] = hit;
      continue;
    }
    if (inflight.has(key)) {
      out[i++] = await inflight.get(key)!;
      continue;
    }
    if (hasOfflinePart(item)) {
      const local = await offlineChunk(item, first + i);
      if (local) {
        out[i++] = local;
        continue;
      }
    }
    if (isNetworkOff()) throw new Error(NOT_OFFLINE);
    // Batch a run of consecutive misses into one request.
    let run = 1;
    while (i + run < count && run < 8 && !cache.has(ck(item, first + i + run)) && !inflight.has(ck(item, first + i + run))) run++;
    const start = first + i;
    const batch = backend!.readChunks(item, start, run);
    for (let j = 0; j < run; j++) {
      const k = ck(item, start + j);
      const p = batch.then((arr) => {
        if (!arr[j]) throw new Error("Unexpected end of file");
        return arr[j];
      });
      inflight.set(k, p);
      p.then((d) => keep && remember(k, d), () => {}).finally(() => inflight.delete(k));
    }
    const arr = await batch;
    for (let j = 0; j < run; j++) out[i + j] = arr[j];
    i += run;
  }
  return out;
}

/** Bytes [start, end) of a logical file. Split files are read across their parts. */
export async function readRange(file: CloudFile, start: number, end: number, keep = true): Promise<Uint8Array> {
  if (!backend) throw new Error("Not connected");
  end = Math.min(end, file.size);
  if (end <= start) return new Uint8Array();
  if (file.missing.length) {
    throw new Error(`Part ${file.missing[0] + 1} of ${file.partCount} is missing in Telegram.`);
  }
  // Vault files are stored encrypted (cache and offline copies too) and decrypted here.
  const cipher = file.vault ? await fileCipher(file.parts[0].meta!.vk!) : null;
  if (cipher?.v === 2) return readSealed(file, cipher, start, end, keep);
  const out = new Uint8Array(end - start);
  let partStart = 0;
  for (const part of file.parts) {
    const partEnd = partStart + part.size;
    const a = Math.max(start, partStart);
    const b = Math.min(end, partEnd);
    if (a < b) {
      const la = a - partStart;
      const lb = b - partStart;
      const first = Math.floor(la / CHUNK);
      const last = Math.floor((lb - 1) / CHUNK);
      const data = await chunks(part, first, last - first + 1, keep);
      let pos = a - start;
      for (let c = first; c <= last; c++) {
        const chunk = cipher ? await ctr(cipher, partStart + c * CHUNK, data[c - first]) : data[c - first];
        const cs = c * CHUNK;
        const from = Math.max(la, cs) - cs;
        const to = Math.min(lb, cs + chunk.length) - cs;
        out.set(chunk.subarray(from, to), pos);
        pos += to - from;
      }
    }
    partStart = partEnd;
    if (partStart >= end) break;
  }
  return out;
}

/** Bytes [start, end) of a version-2 vault file: whole pieces are fetched, checked and opened.
 *  Each stored chunk is one sealed piece; piece numbers run on across the file's parts. */
async function readSealed(file: CloudFile, cipher: FileCipher, start: number, end: number, keep: boolean) {
  const out = new Uint8Array(end - start);
  const g0 = Math.floor(start / PIECE_PLAIN);
  const g1 = Math.floor((end - 1) / PIECE_PLAIN);
  let pos = 0;
  let base = 0; // first piece number of this part
  for (const part of file.parts) {
    const count = Math.ceil(part.size / CHUNK);
    const a = Math.max(g0, base);
    const b = Math.min(g1, base + count - 1);
    if (a <= b) {
      const data = await chunks(part, a - base, b - a + 1, keep);
      for (let g = a; g <= b; g++) {
        let piece: Uint8Array;
        try {
          piece = await openPiece(cipher, g, file.size, data[g - a]);
        } catch (e) {
          // Don't keep bytes that failed the check; a later read fetches them again.
          forget(ck(part, g - base));
          throw e;
        }
        const ps = g * PIECE_PLAIN;
        const from = Math.max(start, ps) - ps;
        const to = Math.min(end, ps + piece.length) - ps;
        if (to <= from) throw new Error(DAMAGED);
        out.set(piece.subarray(from, to), pos);
        pos += to - from;
      }
    }
    base += count;
    if (base > g1) break;
  }
  if (pos !== out.length) throw new Error(DAMAGED);
  return out;
}

/** Warm the cache with the next bytes after `pos` (smooth video/audio streaming). */
export function prefetch(file: CloudFile, pos: number, bytes = 2 * CHUNK) {
  if (pos >= file.size) return;
  readRange(file, pos, Math.min(file.size, pos + bytes)).catch(() => {});
}

// ---- warming ahead of a play ---------------------------------------------------------------------

/** Fetched per request while warming, so a real read (or a cancel) never waits long behind one. */
const WARM_RUN = 2 * CHUNK;
/** Chunks fetched ahead per rolling minute: background guesses stop at the first number, so the
 *  rest is kept for what someone has just picked (`urgent`). */
const WARM_PER_MINUTE = 24;
const WARM_PER_MINUTE_URGENT = 48;
/** A run slower than this means Telegram is struggling: leave it alone for a while. */
const WARM_SLOW_MS = 8000;
const WARM_BACK_OFF = 5 * 60_000;
let warmQuietUntil = 0;
let warmSpent: number[] = [];

/** Chunks of [start, end) that would have to come from Telegram (not cached, coming or kept offline). */
function missingChunks(file: CloudFile, start: number, end: number) {
  let n = 0;
  let partStart = 0;
  for (const part of file.parts) {
    const a = Math.max(start, partStart);
    const b = Math.min(end, partStart + part.size);
    if (a < b && !hasOfflinePart(part)) {
      for (let c = Math.floor((a - partStart) / CHUNK); c <= Math.floor((b - partStart - 1) / CHUNK); c++) {
        const k = ck(part, c);
        if (!cache.has(k) && !inflight.has(k)) n++;
      }
    }
    partStart += part.size;
  }
  return n;
}

/** Bytes [start, end) are already on hand (cached, coming or kept offline). */
export function isWarm(file: CloudFile, start: number, end: number) {
  return missingChunks(file, start, Math.min(end, file.size)) === 0;
}

export interface WarmOptions {
  /** Stop between requests once this aborts. */
  signal?: AbortSignal;
  /** Most bytes fetched for this call (also never more than half the cache). */
  budget?: number;
  /** Someone picked this (a title page, the next episode): may use the share kept back from guesses. */
  urgent?: boolean;
}

/**
 * Brings byte ranges of a file into the cache before it plays (its start, its index, where you
 * left off), two chunks per request, in the order given. Stops early, returning false, when
 * cancelled, over budget, offline, or after Telegram was slow or said to wait (then it stays
 * quiet for a few minutes). Private-vault files are never fetched ahead.
 */
export async function warm(file: CloudFile, ranges: [number, number][], opts: WarmOptions = {}): Promise<boolean> {
  if (!backend || file.vault || file.missing.length || isNetworkOff()) return false;
  let left = Math.min(opts.budget ?? 16 * MiB, (Math.max(8, settings().cacheMB) * MiB) / 2);
  for (const [s, e] of ranges) {
    let pos = Math.max(0, Math.floor(s / CHUNK) * CHUNK);
    const end = Math.min(file.size, e);
    while (pos < end) {
      if (opts.signal?.aborted || Date.now() < warmQuietUntil || isNetworkOff()) return false;
      const to = Math.min(end, pos + WARM_RUN);
      const need = missingChunks(file, pos, to);
      if (need) {
        const now = Date.now();
        warmSpent = warmSpent.filter((t) => now - t < 60_000);
        const cap = opts.urgent ? WARM_PER_MINUTE_URGENT : WARM_PER_MINUTE;
        if (need * CHUNK > left || warmSpent.length + need > cap) return false;
        for (let i = 0; i < need; i++) warmSpent.push(now);
        left -= need * CHUNK;
        try {
          await readRange(file, pos, to);
        } catch (err: any) {
          const wait = /FLOOD_WAIT_(\d+)|wait of (\d+) seconds/i.exec(String(err?.errorMessage || err?.message || err));
          warmQuietUntil = Date.now() + Math.max(WARM_BACK_OFF, wait ? Number(wait[1] || wait[2]) * 1000 : 0);
          return false;
        }
        if (Date.now() - now > WARM_SLOW_MS) {
          warmQuietUntil = Date.now() + WARM_BACK_OFF;
          return false;
        }
      }
      pos = to;
    }
  }
  return true;
}

/** Forget the warming budget and any back-off (tests, or after signing in again). */
export function resetWarm() {
  warmQuietUntil = 0;
  warmSpent = [];
}

/** Whole file as a Blob (used for small files, archives, PDFs). `keep: false` leaves the chunk cache as it was. */
export async function readAll(file: CloudFile, onProgress?: (done: number) => void, keep = true): Promise<Blob> {
  const parts: Uint8Array[] = [];
  const step = 8 * CHUNK;
  for (let pos = 0; pos < file.size; pos += step) {
    parts.push(await readRange(file, pos, Math.min(file.size, pos + step), keep));
    onProgress?.(Math.min(file.size, pos + step));
  }
  return new Blob(parts, { type: file.mime });
}
