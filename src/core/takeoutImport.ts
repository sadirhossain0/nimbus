/**
 * Import from Google Photos: reads the ZIPs of a Google Takeout export picked on this device and
 * uploads what's in them, with dates, places, albums, favourites and descriptions (takeout.ts).
 * A few files at a time, so an export of tens of thousands doesn't fill the queue or the memory.
 * Doing it again skips what's already in Nimbus, so an import that was stopped can be carried on.
 */
import { configure, BlobReader, BlobWriter, TextWriter, ZipReader, type FileEntry } from "@zip.js/zip.js";
import { create } from "zustand";
import { useLibrary } from "./library";
import { fileMime, joinPath } from "./meta";
import { plainText } from "./plainError";
import { jsonsToRead, sortOut, whenTaken, type Entry, type Found, type Item, type Sidecar } from "./takeout";
import { exifInfo } from "./thumbs";
import { cancelTransfer, enqueueUploads } from "./transfers";
import type { FileMeta } from "./types";

configure({ useWebWorkers: false });

export interface ZipEntry extends Entry {
  zip: File;
  z: FileEntry;
}
export const ROOT = "/Google Photos";

/** Opens the ZIPs and says what's in them. */
export async function readTakeout(zips: File[], onProgress?: (share: number) => void): Promise<Found<ZipEntry>> {
  const entries: ZipEntry[] = [];
  for (const zip of zips) {
    try {
      for (const z of await new ZipReader(new BlobReader(zip)).getEntries()) {
        if (!z.directory) entries.push({ path: z.filename.replace(/\\/g, "/"), size: z.uncompressedSize, crc: z.signature >>> 0, zip, z: z as FileEntry });
      }
    } catch (e) {
      throw new Error(`${zip.name} can't be opened: ${/^File format|central directory|split/i.test(plainText(e)) ? "it isn't a complete ZIP file. Download it again from Google" : plainText(e)}.`);
    }
  }
  const read = jsonsToRead(entries);
  const jsons = new Map<string, Sidecar>();
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < read.length) {
      const e = read[next++];
      try {
        const j = JSON.parse(await e.z.getData(new TextWriter()));
        if (j && typeof j === "object") jsons.set(e.path, j);
      } catch {
        /* not one of Google's */
      }
      if (next % 200 === 0) onProgress?.(next / read.length);
    }
  }));
  const found = sortOut(entries, jsons);
  if (!found.items.length && !found.trashed && !found.locked) throw new Error("There are no Google Photos pictures in here. Choose the ZIP files you got from Google Takeout, all of them together.");
  return found;
}

/** An entry as a file. Stored ones (as Google's pictures usually are) are read straight from the ZIP. */
export async function entryFile(e: ZipEntry, name: string, date: number): Promise<File> {
  const type = fileMime(new File([], name));
  if (e.z.compressionMethod === 0 && !e.z.encrypted) {
    const head = new DataView(await e.zip.slice(e.z.offset, e.z.offset + 30).arrayBuffer());
    if (head.byteLength === 30 && head.getUint32(0, true) === 0x04034b50) {
      const from = e.z.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
      return new File([e.zip.slice(from, from + e.size)], name, { type, lastModified: date });
    }
  }
  return new File([await e.z.getData(new BlobWriter(type))], name, { type, lastModified: date });
}

export const folderOf = (it: Item) => joinPath(ROOT, it.album || it.year || "No date");
const same = (name: string, size: number) => `${name.toLowerCase()}|${size}`;

/** What isn't in Nimbus yet (by name and size, wherever it is). */
export function missing<E extends Entry>(items: Item<E>[]): Item<E>[] {
  const have = new Set(useLibrary.getState().files.filter((f) => !f.trashed).map((f) => same(f.name, f.size)));
  return items.filter((i) => !have.has(same(i.name, i.entry.size)));
}

export interface ImportState {
  state: "idle" | "running" | "done" | "stopped";
  total: number;
  done: number;
  failed: number;
  why: string;
}
export const useTakeout = create<ImportState>(() => ({ state: "idle", total: 0, done: 0, failed: 0, why: "" }));
const AT_ONCE = 6;
const active = new Set<string>();

export function stopTakeout() {
  if (useTakeout.getState().state !== "running") return;
  useTakeout.setState({ state: "stopped" });
  for (const id of active) cancelTransfer(id);
}

async function one(it: Item<ZipEntry>) {
  let file = await entryFile(it.entry, it.name, it.taken || it.entry.z.lastModDate.getTime());
  const camera = file.type === "image/jpeg" ? (await exifInfo(file)).taken : undefined;
  const ct = whenTaken(it.taken, camera);
  const extra: Partial<FileMeta> = {};
  if (ct !== undefined) extra.ct = ct;
  if (it.gps) extra.gp = it.gps;
  if (it.note) extra.nt = it.note;
  if (it.fav) extra.f = 1;
  const tags = it.more.map((a) => a.toLowerCase().replace(/[#,]/g, "").trim().slice(0, 40)).filter(Boolean).slice(0, 5);
  if (tags.length) extra.tg = tags;
  if (useTakeout.getState().state !== "running") return;
  await new Promise<void>((ok, no) => {
    const [id] = enqueueUploads([file], folderOf(it), "main", false, {
      extra: () => extra,
      onDone: () => (active.delete(id), ok()),
      onFail: (_f, error) => (active.delete(id), no(new Error(error))),
    });
    active.add(id);
  });
}

export async function runTakeout(items: Item<ZipEntry>[]) {
  if (useTakeout.getState().state === "running") return;
  useTakeout.setState({ state: "running", total: items.length, done: 0, failed: 0, why: "" });
  const going = () => useTakeout.getState().state === "running";
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < items.length && going()) {
      const it = items[next++];
      try {
        await one(it);
        if (going()) useTakeout.setState((s) => ({ done: s.done + 1 }));
      } catch (e) {
        if (going()) useTakeout.setState((s) => ({ failed: s.failed + 1, why: s.why || plainText(e) }));
      }
    }
  }));
  if (going()) useTakeout.setState({ state: "done" });
}
