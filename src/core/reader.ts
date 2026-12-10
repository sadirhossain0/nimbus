/** Reads byte ranges of a (possibly split) cloud file, chunk by chunk, with a small cache. */
import { CHUNK, MiB } from "../config";
import { NOT_OFFLINE, hasOfflinePart, isNetworkOff, offlineChunk } from "./offline";
import { settings } from "./settings";
import { ctr, fileCipher } from "./vaultCrypto";
import type { Backend, CloudFile, RawItem } from "./types";

let backend: Backend | null = null;
export function setReaderBackend(b: Backend | null) {
  backend = b;
  cache.clear();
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
  const out = new Uint8Array(end - start);
  // Vault files are stored encrypted (cache and offline copies too) and decrypted here.
  const cipher = file.vault ? await fileCipher(file.parts[0].meta!.vk!) : null;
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

/** Warm the cache with the next bytes after `pos` (smooth video/audio streaming). */
export function prefetch(file: CloudFile, pos: number, bytes = 2 * CHUNK) {
  if (pos >= file.size) return;
  readRange(file, pos, Math.min(file.size, pos + bytes)).catch(() => {});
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
