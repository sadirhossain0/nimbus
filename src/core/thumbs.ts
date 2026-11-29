import { createStore, del, get, keys, set } from "idb-keyval";
import { categoryOf } from "./meta";
import { useLibrary } from "./library";
import { isNetworkOff } from "./offline";
import type { CloudFile } from "./types";
import { NS } from "../config";

const MAX = 320;

function toJpeg(src: CanvasImageSource, w: number, h: number): Promise<Blob | null> {
  const scale = Math.min(1, MAX / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext("2d")!.drawImage(src, 0, 0, canvas.width, canvas.height);
  return new Promise((r) => canvas.toBlob((b) => r(b), "image/jpeg", 0.8));
}

function videoInfo(file: Blob): Promise<{ blob: Blob | null; video: { duration: number; w: number; h: number } } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "metadata";
    v.playsInline = true;
    const done = (r: any) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      v.removeAttribute("src");
      resolve(r);
    };
    const timer = setTimeout(() => done(null), 10000);
    v.onerror = () => done(null);
    v.onloadedmetadata = () => {
      const d = isFinite(v.duration) ? v.duration : 0;
      v.currentTime = Math.min(d * 0.1, 3);
    };
    v.onseeked = async () => {
      const info = { duration: Math.round(v.duration || 0), w: v.videoWidth, h: v.videoHeight };
      const blob = v.videoWidth ? await toJpeg(v, v.videoWidth, v.videoHeight) : null;
      done({ blob, video: info });
    };
    v.src = url;
  });
}

/** When a JPEG photo was taken, from its EXIF data (DateTimeOriginal). */
export async function exifTaken(file: Blob): Promise<number | undefined> {
  try {
    const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return;
    let off = 2;
    while (off + 10 < v.byteLength) {
      const marker = v.getUint16(off);
      const len = v.getUint16(off + 2);
      if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) {
        const tiff = off + 10;
        const le = v.getUint16(tiff) === 0x4949;
        const u16 = (o: number) => v.getUint16(o, le);
        const u32 = (o: number) => v.getUint32(o, le);
        const ifd = (start: number) =>
          Array.from({ length: u16(start) }, (_, i) => {
            const e = start + 2 + i * 12;
            return { tag: u16(e), count: u32(e + 4), at: e + 8 };
          });
        const str = (e: { count: number; at: number }) => {
          const p = e.count > 4 ? tiff + u32(e.at) : e.at;
          let s = "";
          for (let i = 0; i < e.count - 1; i++) s += String.fromCharCode(v.getUint8(p + i));
          return s;
        };
        const ifd0 = ifd(tiff + u32(tiff + 4));
        const exifPtr = ifd0.find((e) => e.tag === 0x8769);
        const exif = exifPtr ? ifd(tiff + u32(exifPtr.at)) : [];
        const d = exif.find((e) => e.tag === 0x9003) || exif.find((e) => e.tag === 0x9004) || ifd0.find((e) => e.tag === 0x0132);
        const m = d && /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(str(d));
        if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
        return;
      }
      if ((marker & 0xff00) !== 0xff00) return;
      off += 2 + len;
    }
  } catch {
    /* not a readable JPEG */
  }
  return;
}

/** Thumbnail (and video size/duration) generated on the device before upload. */
export async function makeThumb(file: File): Promise<{ blob: Blob | null; video: { duration: number; w: number; h: number } | null }> {
  const cat = categoryOf(file.name, file.type);
  try {
    if (cat === "photo" && file.size < 50 * 1024 * 1024) {
      const bmp = await createImageBitmap(file);
      const blob = await toJpeg(bmp, bmp.width, bmp.height);
      bmp.close();
      return { blob, video: null };
    }
    if (cat === "video") {
      const r = await videoInfo(file);
      if (r) return r;
    }
  } catch {
    /* unsupported format: upload without a thumbnail */
  }
  return { blob: null, video: null };
}

// ---- cached thumbnails for the library -------------------------------------

const store = createStore(`${NS}-thumbs`, "thumbs");
const urls = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();
let active = 0;
const queue: (() => void)[] = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= 3) await new Promise<void>((r) => queue.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}

export function thumbKey(file: CloudFile) {
  const p = file.parts[0];
  const { backend, account } = useLibrary.getState();
  return `${backend?.kind}:${account?.id}:${p.src === "saved" ? "saved" : backend?.storageId()}:${p.id}`;
}

export function cachedThumb(file: CloudFile): string | null | undefined {
  return urls.get(thumbKey(file));
}

export function thumbUrl(file: CloudFile): Promise<string | null> {
  const part = file.parts[0];
  if (!part?.hasThumb) return Promise.resolve(null);
  const key = thumbKey(file);
  if (urls.has(key)) return Promise.resolve(urls.get(key)!);
  if (pending.has(key)) return pending.get(key)!;
  const p = (async () => {
    let blob: Blob | null = await get(key, store);
    if (!blob && isNetworkOff()) {
      // Try again once the connection is back; don't remember "no thumbnail".
      pending.delete(key);
      return null;
    }
    if (!blob) {
      const backend = useLibrary.getState().backend;
      blob = backend ? await slot(() => backend.thumbnail(part)).catch(() => null) : null;
      if (blob) await set(key, blob, store).catch(() => {});
    }
    const url = blob ? URL.createObjectURL(blob) : null;
    urls.set(key, url);
    pending.delete(key);
    return url;
  })();
  pending.set(key, p);
  return p;
}

export async function thumbCacheSize() {
  let total = 0;
  for (const k of await keys(store)) {
    const b: Blob | undefined = await get(k, store);
    total += b?.size || 0;
  }
  return total;
}

export async function clearThumbCache() {
  for (const k of await keys(store)) await del(k, store);
  for (const u of urls.values()) if (u) URL.revokeObjectURL(u);
  urls.clear();
}
