/** Page side of streaming: answers the service worker's byte-range requests. */
import { plainText } from "./plainError";
import { isAndroidApp, native, nativeSave, nativeSaveBlob, nativeSharedFiles } from "./android";
import { useLibrary } from "./library";
import { prefetch, readAll, readRange } from "./reader";
import { finishDownload, progressDownload, startDownload, useTransfers } from "./transfers";
import type { CloudFile } from "./types";
import { NS } from "../config";

let swActive = false;
const extra = new Map<string, CloudFile>();

export const streamingAvailable = () => swActive;

/** Make a non-library file (e.g. an entry inside an archive) streamable. */
export function registerTempFile(file: CloudFile) {
  extra.set(file.key, file);
}

let resolver: ((key: string) => CloudFile | undefined) | null = null;
/** Let another app (Nimbus TV) decide which file a stream key means. */
export function setFileResolver(fn: (key: string) => CloudFile | undefined) {
  resolver = fn;
}

/** The file a stream key stands for (the native player asks for bytes by key). */
export const fileForKey = (key: string) => findFile(key);

function findFile(key: string): CloudFile | undefined {
  const s = useLibrary.getState();
  return extra.get(key) || resolver?.(key) || s.files.find((f) => f.key === key) || s.vaultFiles.find((f) => f.key === key);
}

let initPromise: Promise<boolean> | null = null;

export function initServiceWorker(): Promise<boolean> {
  return (initPromise ||= setupServiceWorker());
}

async function setupServiceWorker(): Promise<boolean> {
  if (!("serviceWorker" in navigator)) return false;
  try {
    navigator.serviceWorker.addEventListener("message", onMessage);
    // If the worker takes control late (slow first start), switch to streaming then.
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      swActive = !!navigator.serviceWorker.controller;
    });
    // Nimbus keeps its original worker URL; other apps name their own caches.
    const reg = await navigator.serviceWorker.register(NS === "nimbus" ? "./sw.js" : `./sw.js?ns=${NS}`, { scope: "./" });
    await navigator.serviceWorker.ready;
    // Under another app's scope (Nimbus TV at /nimbus/tv/), that app's worker may control the page
    // until ours takes over: only stream through our own.
    const ours = () => {
      const c = navigator.serviceWorker.controller;
      const w = reg.active || reg.waiting || reg.installing;
      return !!c && (!w || c.scriptURL === w.scriptURL);
    };
    if (!ours()) {
      await new Promise<void>((r) => {
        const on = () => ours() && (navigator.serviceWorker.removeEventListener("controllerchange", on), r());
        navigator.serviceWorker.addEventListener("controllerchange", on);
        setTimeout(r, 6000);
      });
    }
    swActive = ours();
    // Keep the worker alive while transfers are running.
    setInterval(() => {
      if (useTransfers.getState().transfers.some((t) => t.kind === "download" && t.status === "running")) {
        navigator.serviceWorker.controller?.postMessage({ type: "ping" });
      }
    }, 15000);
  } catch (e) {
    console.warn("Service worker unavailable", e);
    swActive = false;
  }
  return swActive;
}

async function onMessage(e: MessageEvent) {
  const d = e.data || {};
  if (d.type === "dl-cancel") return finishDownload(d.dl, "Canceled");
  if (d.type === "dl-error") return finishDownload(d.dl, d.error);
  if (d.type !== "range") return;
  const port = e.ports[0];
  const file = findFile(d.key);
  if (!file) {
    port.postMessage({ ok: false, error: "File not found" });
    return;
  }
  try {
    const data = await readRange(file, d.start, d.end);
    port.postMessage({ ok: true, data: data.buffer }, [data.buffer]);
    if (d.dl) progressDownload(d.dl, d.end);
    else prefetch(file, d.end);
  } catch (err: any) {
    port.postMessage({ ok: false, error: String(err?.message || err) });
  }
}

export function streamUrl(file: CloudFile, download?: string) {
  const q = new URLSearchParams({ size: String(file.size), mime: file.mime, name: file.name });
  if (download) q.set("dl", download);
  return new URL(`./__stream/${encodeURIComponent(file.key)}?${q}`, location.href).href;
}

export function saveBlob(blob: Blob, name: string) {
  if (isAndroidApp) {
    nativeSaveBlob(blob, name)
      .then(() => native!.toast(`Saved to ${native!.downloadsLocation()}`))
      .catch((e) => native!.toast(plainText(e)));
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Save a cloud file to the device. Large files stream straight to disk via the service worker. */
export async function downloadFile(file: CloudFile): Promise<string | undefined> {
  if (isAndroidApp) {
    // Inside the APK: write straight to Downloads/Nimbus, piece by piece.
    const id = startDownload(file.name, file.size, undefined, file.vault);
    try {
      const uri = await nativeSave(file.name, file.mime, file.size, (a, b) => readRange(file, a, b), (n) => progressDownload(id, n));
      finishDownload(id);
      native!.toast(`Saved to ${native!.downloadsLocation()}`);
      return uri;
    } catch (e: any) {
      finishDownload(id, plainText(e));
      native!.toast(`Download failed: ${e?.message || e}`);
      return undefined;
    }
  }
  if (swActive) {
    const id = startDownload(file.name, file.size, undefined, file.vault);
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    frame.src = streamUrl(file, id);
    document.body.appendChild(frame);
    setTimeout(() => frame.remove(), 10 * 60 * 1000);
    return;
  }
  const id = startDownload(file.name, file.size, undefined, file.vault);
  try {
    const blob = await readAll(file, (n) => progressDownload(id, n));
    saveBlob(blob, file.name);
    finishDownload(id);
  } catch (e: any) {
    finishDownload(id, plainText(e));
  }
}

export async function shareFile(file: CloudFile) {
  if (isAndroidApp) {
    const uri = await downloadFile(file);
    if (uri) native!.share(uri, file.mime);
    return;
  }
  const blob = await readAll(file);
  const f = new File([blob], file.name, { type: file.mime });
  if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f], title: file.name });
  else saveBlob(blob, file.name);
}

/** Files shared to the app from Android's share sheet. */
/**
 * Files shared to the app. On Android, "Save to Nimbus" sets pick (ask for a folder) and "Quick Save"
 * doesn't; the installed web app has one share entry, so there pick is undefined (ask which).
 */
export async function takeSharedFiles(): Promise<{ files: File[]; pick?: boolean }> {
  if (isAndroidApp) return nativeSharedFiles();
  if (!("caches" in window)) return { files: [] };
  const cache = await caches.open(`${NS}-shared`);
  const out: File[] = [];
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    if (res) {
      const name = decodeURIComponent(res.headers.get("X-Name") || "shared-file");
      const type = res.headers.get("Content-Type") || "";
      const lastModified = Number(res.headers.get("X-Modified")) || Date.now();
      out.push(new File([await res.blob()], name, { type, lastModified }));
    }
    await cache.delete(req);
  }
  return { files: out };
}
