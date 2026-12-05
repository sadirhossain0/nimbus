import { createStore, del, get, keys, set } from "idb-keyval";
import { categoryOf } from "./meta";
import { useLibrary } from "./library";
import { isNetworkOff } from "./offline";
import type { CloudFile } from "./types";
import { NS } from "../config";
import { readAll } from "./reader";

const MAX = 320;

function toJpeg(src: CanvasImageSource, w: number, h: number): Promise<Blob | null> {
  return toJpegAt(src, w, h, MAX, 0.8);
}

function toJpegAt(src: CanvasImageSource, w: number, h: number, max: number, q: number): Promise<Blob | null> {
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext("2d")!.drawImage(src, 0, 0, canvas.width, canvas.height);
  return new Promise((r) => canvas.toBlob((b) => r(b), "image/jpeg", q));
}

function videoInfo(file: Blob | string): Promise<{ blob: Blob | null; video: { duration: number; w: number; h: number } } | null> {
  return new Promise((resolve) => {
    const own = typeof file !== "string";
    const url = own ? URL.createObjectURL(file) : file;
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "metadata";
    v.playsInline = true;
    const done = (r: any) => {
      clearTimeout(timer);
      if (own) URL.revokeObjectURL(url);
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

/** When and where a JPEG photo was taken, from its EXIF data (DateTimeOriginal, GPS). */
export function parseExif(buf: ArrayBuffer): { taken?: number; gps?: [number, number] } {
  try {
    const v = new DataView(buf);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return {};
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
        const out: { taken?: number; gps?: [number, number] } = {};
        const d = exif.find((e) => e.tag === 0x9003) || exif.find((e) => e.tag === 0x9004) || ifd0.find((e) => e.tag === 0x0132);
        const m = d && /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(str(d));
        if (m) out.taken = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
        const gpsPtr = ifd0.find((e) => e.tag === 0x8825);
        if (gpsPtr) {
          const g = ifd(tiff + u32(gpsPtr.at));
          const ref = (tag: number) => { const e = g.find((x) => x.tag === tag); return e ? String.fromCharCode(v.getUint8(e.at)) : ""; };
          const deg = (tag: number) => {
            const e = g.find((x) => x.tag === tag);
            if (!e || e.count < 3) return NaN;
            const p = tiff + u32(e.at);
            const r = (i: number) => { const den = u32(p + i * 8 + 4); return den ? u32(p + i * 8) / den : 0; };
            return r(0) + r(1) / 60 + r(2) / 3600;
          };
          let lat = deg(0x0002), lon = deg(0x0004);
          if (ref(0x0001) === "S") lat = -lat;
          if (ref(0x0003) === "W") lon = -lon;
          // (0, 0) is what cameras write when they had no fix.
          if (isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon)) out.gps = [Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5];
        }
        return out;
      }
      if ((marker & 0xff00) !== 0xff00) return {};
      off += 2 + len;
    }
  } catch {
    /* not a readable JPEG */
  }
  return {};
}

export async function exifInfo(file: Blob) {
  return parseExif(await file.slice(0, 256 * 1024).arrayBuffer());
}

/** When a JPEG photo was taken, from its EXIF data (DateTimeOriginal). */
export async function exifTaken(file: Blob): Promise<number | undefined> {
  return (await exifInfo(file)).taken;
}

/** Thumbnail (and video size/duration) generated on the device before upload. */
export async function makeThumb(file: File): Promise<{ blob: Blob | null; video: { duration: number; w: number; h: number } | null; image?: { w: number; h: number } }> {
  const cat = categoryOf(file.name, file.type);
  // A file read from a backed-up folder on the computer (see backup.ts) isn't a real Blob.
  const local = (file as any).localUrl as string | undefined;
  try {
    if (cat === "photo" && file.size < 50 * 1024 * 1024) {
      const bmp = await createImageBitmap(local ? new Blob([await file.arrayBuffer()], { type: file.type }) : file);
      const blob = await toJpeg(bmp, bmp.width, bmp.height);
      const image = { w: bmp.width, h: bmp.height };
      bmp.close();
      return { blob, video: null, image };
    }
    if (cat === "video") {
      const r = await videoInfo(local || file);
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
  // Message ids only mean something in their own chat: other chats (spaces, shares) get their own keys.
  return `${backend?.kind}:${account?.id}:${p.src === "main" ? backend?.storageId() : p.src}:${p.id}`;
}

// ---- turned pictures (photos rotated in the app; the stored file stays as it is) ----

const turned = new Map<string, string | null>();
const turning = new Map<string, Promise<string | null>>();

/** A copy of an image URL turned clockwise by `rot` degrees (cached). */
export function turnUrl(url: string, rot: number, cacheKey: string): Promise<string | null> {
  const k = `${cacheKey}|${rot}`;
  if (turned.has(k)) return Promise.resolve(turned.get(k)!);
  if (turning.has(k)) return turning.get(k)!;
  const p = (async () => {
    try {
      const bmp = await createImageBitmap(await (await fetch(url)).blob());
      const swap = rot === 90 || rot === 270;
      const c = document.createElement("canvas");
      c.width = swap ? bmp.height : bmp.width;
      c.height = swap ? bmp.width : bmp.height;
      const g = c.getContext("2d")!;
      g.translate(c.width / 2, c.height / 2);
      g.rotate((rot * Math.PI) / 180);
      g.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
      bmp.close();
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
      const out = blob ? URL.createObjectURL(blob) : url;
      turned.set(k, out);
      return out;
    } catch {
      turned.set(k, url);
      return url;
    } finally {
      turning.delete(k);
    }
  })();
  turning.set(k, p);
  return p;
}

const withTurn = (file: CloudFile, url: string | null | undefined): string | null | undefined =>
  url && file.rot ? turned.get(`${url}|${file.rot}`) : url;

export function cachedThumb(file: CloudFile): string | null | undefined {
  return withTurn(file, urls.get(thumbKey(file)));
}

export function thumbUrl(file: CloudFile): Promise<string | null> {
  return baseThumbUrl(file).then((u) => (u && file.rot ? turnUrl(u, file.rot, u) : u));
}

function baseThumbUrl(file: CloudFile): Promise<string | null> {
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
  for (const st of [store, previewStore]) {
    for (const k of await keys(st)) {
      const b: Blob | undefined = await get(k, st);
      total += b?.size || 0;
    }
  }
  return total;
}

export async function clearThumbCache() {
  for (const st of [store, previewStore]) for (const k of await keys(st)) await del(k, st);
  for (const u of [...urls.values(), ...previewUrls.values()]) if (u) URL.revokeObjectURL(u);
  urls.clear();
  previewUrls.clear();
}

// ---- sharper previews for big tiles ------------------------------------------
// Telegram keeps only a small (320 px) thumbnail. Big grid tiles on a computer screen need more,
// so a photo shown large is read once, scaled to 1024 px and kept on this device.

const PREVIEW = 1024;
const previewStore = createStore(`${NS}-previews`, "previews");
const previewUrls = new Map<string, string | null>();
const previewPending = new Map<string, Promise<string | null>>();
let previewActive = 0;
const previewQueue: (() => void)[] = [];

/** Photos worth a sharper preview: not too big to read, and complete. */
export function canPreview(file: CloudFile) {
  // Never for vault files: their pictures must not be stored readable on the device.
  return !file.vault && file.category === "photo" && file.size > 40 * 1024 && file.size < 25 * 1024 * 1024 && !file.missing.length;
}

export function cachedPreview(file: CloudFile): string | null | undefined {
  return withTurn(file, previewUrls.get(thumbKey(file)));
}

/** `wanted` is asked again right before the photo is read, so pictures scrolled past cost nothing. */
export function previewUrl(file: CloudFile, wanted?: () => boolean): Promise<string | null> {
  return basePreviewUrl(file, wanted).then((u) => (u && file.rot ? turnUrl(u, file.rot, u) : u));
}

function basePreviewUrl(file: CloudFile, wanted?: () => boolean): Promise<string | null> {
  if (!canPreview(file)) return Promise.resolve(null);
  const key = thumbKey(file);
  if (previewUrls.has(key)) return Promise.resolve(previewUrls.get(key)!);
  if (previewPending.has(key)) return previewPending.get(key)!;
  const p = (async () => {
    let blob: Blob | null = (await get(key, previewStore).catch(() => null)) || null;
    if (!blob) {
      if (isNetworkOff()) {
        previewPending.delete(key);
        return null;
      }
      if (previewActive >= 2) await new Promise<void>((r) => previewQueue.push(r));
      if (wanted && !wanted()) {
        previewQueue.shift()?.();
        previewPending.delete(key);
        return null;
      }
      previewActive++;
      try {
        const bmp = await createImageBitmap(await readAll(file));
        blob = await toJpegAt(bmp, bmp.width, bmp.height, PREVIEW, 0.82);
        bmp.close();
        if (blob) await set(key, blob, previewStore).catch(() => {});
      } catch {
        blob = null;
      } finally {
        previewActive--;
        previewQueue.shift()?.();
      }
    }
    const url = blob ? URL.createObjectURL(blob) : null;
    previewUrls.set(key, url);
    previewPending.delete(key);
    return url;
  })();
  previewPending.set(key, p);
  return p;
}
