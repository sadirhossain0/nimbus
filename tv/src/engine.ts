/**
 * The artwork engine. From a video (a file on this device, or one already in Telegram) it makes:
 *  - a thumbnail (landscape card) and a backdrop (hero banner), avoiding black frames,
 *  - trickplay sheets: small frames every few seconds, shown above the seek bar,
 * and stores them in Telegram next to the video (folder /.art), linked by the video's id.
 * Videos the browser can't decode get no frames; the app then uses Telegram's thumbnail or a title card.
 */
import { uploadSmall } from "@core/library";
import { streamUrl } from "@core/stream";
import type { CloudFile, FileMeta } from "@core/types";
import { ART_FOLDER } from "./model";

export interface EngineResult {
  duration: number;
  width: number;
  height: number;
  thumb?: Blob;
  backdrop?: Blob;
  sheets: Blob[];
  tile?: { tw: number; th: number; cols: number; rows: number; iv: number; n: number };
}

const COLS = 10;
const ROWS = 10;

function loadVideo(src: string, timeout = 25000): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.playsInline = true;
    const done = (fn: () => void) => {
      clearTimeout(timer);
      v.onloadeddata = v.onerror = null;
      fn();
    };
    const timer = setTimeout(() => done(() => reject(new Error("The video took too long to open."))), timeout);
    v.onloadeddata = () => done(() => (v.videoWidth ? resolve(v) : reject(new Error("This video's picture can't be decoded here."))));
    v.onerror = () => done(() => reject(new Error("This video's format can't be decoded here.")));
    v.src = src;
  });
}

function seek(v: HTMLVideoElement, t: number, timeout = 15000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      v.onseeked = null;
      reject(new Error("Seeking timed out"));
    }, timeout);
    v.onseeked = () => {
      clearTimeout(timer);
      v.onseeked = null;
      resolve();
    };
    v.currentTime = Math.max(0, Math.min(t, (v.duration || t) - 0.05));
  });
}

function frame(v: HTMLVideoElement, w: number) {
  const h = Math.round((w * v.videoHeight) / v.videoWidth);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")!.drawImage(v, 0, 0, w, h);
  return c;
}

/** Mostly black or mostly white frames (fades, credits) make poor posters. */
function interesting(c: HTMLCanvasElement) {
  const s = document.createElement("canvas");
  s.width = 32;
  s.height = 18;
  const g = s.getContext("2d")!;
  g.drawImage(c, 0, 0, 32, 18);
  const d = g.getImageData(0, 0, 32, 18).data;
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    sum += l;
    sq += l * l;
  }
  const n = d.length / 4;
  const mean = sum / n;
  const sd = Math.sqrt(Math.max(0, sq / n - mean * mean));
  return mean > 24 && mean < 235 && sd > 12;
}

const jpeg = (c: HTMLCanvasElement, q: number) => new Promise<Blob>((r, j) => c.toBlob((b) => (b ? r(b) : j(new Error("encode"))), "image/jpeg", q));

async function bestFrame(v: HTMLVideoElement, times: number[], w: number) {
  let fallback: HTMLCanvasElement | null = null;
  for (const t of times) {
    await seek(v, t);
    const c = frame(v, w);
    if (interesting(c)) return c;
    fallback ||= c;
  }
  return fallback!;
}

/**
 * Analyse a video. `local` is a File on this device (fast: every 10 s); otherwise the video
 * streams from Telegram and only about 60 preview frames are taken.
 */
export async function analyze(src: File | CloudFile, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<EngineResult> {
  const local = src instanceof File;
  const url = local ? URL.createObjectURL(src) : streamUrl(src as CloudFile);
  const v = await loadVideo(url);
  try {
    const d = v.duration;
    if (!isFinite(d) || d <= 0) throw new Error("Unknown video length");
    const out: EngineResult = { duration: d, width: v.videoWidth, height: v.videoHeight, sheets: [] };
    const at = (f: number) => Math.min(d - 0.1, Math.max(0.5, d * f));
    out.thumb = await jpeg(await bestFrame(v, [at(0.12), at(0.2), at(0.3), at(0.45)], 480), 0.82);
    out.backdrop = await jpeg(await bestFrame(v, [at(0.33), at(0.5), at(0.25), at(0.6)], 1280), 0.8);
    onProgress?.(0.05);

    // Trickplay: Jellyfin-style 10 s steps for local files; at most ~100 frames when streaming.
    // Streaming costs data: about 60 frames for videos already in Telegram.
    let iv = local ? Math.min(10, Math.max(1, d / 60)) : Math.max(10, d / 60);
    iv = Math.round(iv * 10) / 10;
    const n = Math.max(1, Math.floor(d / iv) + 1);
    const tw = 240;
    const th = Math.round((tw * v.videoHeight) / v.videoWidth);
    const per = COLS * ROWS;
    let sheet: HTMLCanvasElement | null = null;
    for (let k = 0; k < n; k++) {
      if (signal?.aborted) throw new Error("aborted");
      const slotIdx = k % per;
      if (slotIdx === 0) {
        if (sheet) out.sheets.push(await jpeg(sheet, 0.6));
        const left = Math.min(per, n - k);
        sheet = document.createElement("canvas");
        sheet.width = tw * Math.min(COLS, left);
        sheet.height = th * Math.ceil(left / COLS);
      }
      await seek(v, k * iv);
      sheet!.getContext("2d")!.drawImage(v, (slotIdx % COLS) * tw, Math.floor(slotIdx / COLS) * th, tw, th);
      onProgress?.(0.05 + (0.95 * (k + 1)) / n);
    }
    if (sheet) out.sheets.push(await jpeg(sheet, 0.6));
    out.tile = { tw, th, cols: COLS, rows: ROWS, iv, n };
    return out;
  } finally {
    v.removeAttribute("src");
    v.load();
    if (local) URL.revokeObjectURL(url);
  }
}

const safe = (s: string) => s.replace(/[^a-z0-9]+/gi, "-").slice(0, 40);

/** Store the engine's pictures in Telegram, linked to the video by `ref` (md.id or file key). */
export async function saveArt(ref: string, r: EngineResult) {
  const base = safe(ref);
  const meta = (as: FileMeta["as"]): FileMeta => ({ v: 1, p: ART_FOLDER, as });
  if (r.thumb) await uploadSmall(r.thumb, `${base}.thumb.jpg`, "image/jpeg", meta({ of: ref, k: "thumb" }));
  if (r.backdrop) await uploadSmall(r.backdrop, `${base}.backdrop.jpg`, "image/jpeg", meta({ of: ref, k: "backdrop" }));
  for (let i = 0; i < r.sheets.length; i++) {
    const t = r.tile!;
    await uploadSmall(r.sheets[i], `${base}.trick${i}.jpg`, "image/jpeg", meta({ of: ref, k: "trick", i, iv: t.iv, tw: t.tw, th: t.th, cols: t.cols, rows: t.rows, n: t.n }));
  }
}
