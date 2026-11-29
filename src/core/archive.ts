/** ZIP (random access, no full download) and RAR (in memory) browsing, extraction and ZIP creation. */
import { BlobWriter, configure, Reader, ZipReader, ZipWriter, BlobReader, type Entry } from "@zip.js/zip.js";
import { extOf } from "./meta";
import { readAll, readRange } from "./reader";
import type { CloudFile } from "./types";

configure({ useWebWorkers: false });

export const RAR_MAX = 1024 * 1024 * 1024;

export interface ArchiveEntry {
  path: string;
  size: number;
  dir: boolean;
  encrypted: boolean;
}

export interface ArchiveSession {
  type: "zip" | "rar";
  file: CloudFile;
  entries: ArchiveEntry[];
  encrypted: boolean;
  zip?: Map<string, Entry>;
  rarData?: ArrayBuffer;
}

export class PasswordError extends Error {}

export const archiveType = (name: string): "zip" | "rar" | null => {
  const e = extOf(name);
  return e === "zip" || e === "cbz" ? "zip" : e === "rar" || e === "cbr" ? "rar" : null;
};

class CloudReader extends Reader<CloudFile> {
  constructor(private file: CloudFile) {
    super(file);
  }
  async init() {
    this.size = this.file.size;
  }
  async readUint8Array(index: number, length: number) {
    return readRange(this.file, index, index + length);
  }
}

let wasm: Promise<ArrayBuffer> | null = null;
async function unrar() {
  const mod = await import("node-unrar-js");
  const wasmUrl = (await import("node-unrar-js/esm/js/unrar.wasm?url")).default;
  wasm ||= fetch(wasmUrl).then((r) => r.arrayBuffer());
  return { mod, wasmBinary: await wasm };
}

export async function openArchive(file: CloudFile, onProgress?: (n: number) => void): Promise<ArchiveSession> {
  const type = archiveType(file.name);
  if (type === "zip") {
    const reader = new ZipReader(new CloudReader(file));
    const list = await reader.getEntries();
    const zip = new Map<string, Entry>();
    const entries = list.map((e) => {
      zip.set(e.filename, e);
      return { path: e.filename, size: e.uncompressedSize, dir: e.directory, encrypted: !!e.encrypted };
    });
    return { type, file, entries, zip, encrypted: entries.some((e) => e.encrypted) };
  }
  if (type === "rar") {
    if (file.size > RAR_MAX) throw new Error("RAR files over 1 GB can't be opened on the phone. Download it instead.");
    const rarData = await (await readAll(file, onProgress)).arrayBuffer();
    const { mod, wasmBinary } = await unrar();
    const ex = await mod.createExtractorFromData({ wasmBinary, data: rarData.slice(0) });
    let headers: any[];
    try {
      headers = [...ex.getFileList().fileHeaders];
    } catch (e: any) {
      if (/password/i.test(String(e?.reason || e?.message))) {
        return { type, file, entries: [], encrypted: true, rarData };
      }
      throw e;
    }
    const entries = headers.map((h) => ({ path: h.name, size: h.unpSize, dir: h.flags.directory, encrypted: h.flags.encrypted }));
    return { type, file, entries, rarData, encrypted: entries.some((e) => e.encrypted) };
  }
  throw new Error("Only ZIP and RAR archives can be opened.");
}

/** RAR archives with encrypted headers can only be listed after the password is known. */
export async function unlockRar(s: ArchiveSession, password: string) {
  const { mod, wasmBinary } = await unrar();
  const ex = await mod.createExtractorFromData({ wasmBinary, data: s.rarData!.slice(0), password });
  try {
    const headers = [...ex.getFileList().fileHeaders];
    s.entries = headers.map((h) => ({ path: h.name, size: h.unpSize, dir: h.flags.directory, encrypted: h.flags.encrypted }));
  } catch {
    throw new PasswordError("Wrong password");
  }
}

/** Extract some (or all) entries. */
export async function extract(
  s: ArchiveSession,
  paths: string[] | null,
  password?: string,
  onEach?: (path: string) => void,
): Promise<{ path: string; blob: Blob }[]> {
  const want = (paths || s.entries.filter((e) => !e.dir).map((e) => e.path)).filter(
    (p) => !s.entries.find((e) => e.path === p)?.dir,
  );
  const out: { path: string; blob: Blob }[] = [];
  if (s.encrypted && !password && want.some((p) => s.entries.find((e) => e.path === p)?.encrypted)) {
    throw new PasswordError("This archive needs a password");
  }
  if (s.type === "zip") {
    for (const p of want) {
      const entry = s.zip!.get(p) as any;
      onEach?.(p);
      try {
        out.push({ path: p, blob: await entry.getData(new BlobWriter(), { password }) });
      } catch (e: any) {
        if (/password|encrypted/i.test(String(e?.message))) throw new PasswordError(password ? "Wrong password" : "This archive needs a password");
        throw e;
      }
    }
    return out;
  }
  const { mod, wasmBinary } = await unrar();
  const ex = await mod.createExtractorFromData({ wasmBinary, data: s.rarData!.slice(0), password });
  try {
    const res = ex.extract({ files: want });
    for (const f of res.files) {
      onEach?.(f.fileHeader.name);
      if (f.extraction && !f.fileHeader.flags.directory) out.push({ path: f.fileHeader.name, blob: new Blob([f.extraction as any]) });
    }
  } catch (e: any) {
    const reason = String(e?.reason || e?.message);
    if (/PASSWORD/i.test(reason)) throw new PasswordError(password ? "Wrong password" : "This archive needs a password");
    throw e;
  }
  return out;
}

/** Build a ZIP (optionally AES-256 password protected). */
export async function createZip(items: { path: string; blob: Blob }[], password?: string, onEach?: (p: string) => void) {
  const writer = new ZipWriter(new BlobWriter("application/zip"), password ? { password, encryptionStrength: 3 } : {});
  for (const it of items) {
    onEach?.(it.path);
    await writer.add(it.path, new BlobReader(it.blob), { level: /\.(jpe?g|png|mp4|mkv|mp3|zip|rar|7z|gz|webm|m4a)$/i.test(it.path) ? 0 : 6 });
  }
  return writer.close();
}
