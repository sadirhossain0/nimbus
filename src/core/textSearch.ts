// Search the words inside photos and PDFs ("invoice 2024", "wifi password", "boarding pass").
// Opt-in, and worked out on this device only:
// - PDFs: the text a PDF already carries is read with the PDF viewer's own library. Nothing to download.
//   Scanned pages carry none: they're read as pictures, like photos.
// - Photos: Tesseract (Apache-2.0) reads the text. Its engine and language data are downloaded once from
//   pinned addresses, checked against known SHA-256 fingerprints, and kept on this device.
// The text found is kept on this device (IndexedDB), never in a backup, and wiped on sign-out.
// Vault files, trashed files and other people's chats are never read.
import { plainText } from "./plainError";
import { clear, createStore, del, entries, get, set } from "idb-keyval";
import { create } from "zustand";
import { FLAVOR, NS } from "../config";
import { useLibrary } from "./library";
import { isNetworkOff } from "./offline";
import { engineUrl, enginesBundled } from "./engines";
import { fetchChecked } from "./ortRuntime";
import { readAll } from "./reader";
import { onLogout } from "./session";
import { isMetered, netInfo } from "./network";
import { thumbKey } from "./thumbs";
import { onUploaded, useTransfers } from "./transfers";
import type { CloudFile } from "./types";

// ---- what is downloaded, pinned ----

const CDN = "https://cdn.jsdelivr.net/npm/";
/** Tesseract's engine (WebAssembly inside a script), two builds: with and without SIMD. Apache-2.0. */
const CORE = {
  simd: { path: "tesseract.js-core@7.0.0/tesseract-core-simd-lstm.wasm.js", sha: "c58b46a4c796c0b8afccf77591d5b875b6896b45d402bbce8caa6f5362447b38", size: 3899472 },
  plain: { path: "tesseract.js-core@7.0.0/tesseract-core-lstm.wasm.js", sha: "eef5f8b2f8e20e150680b20adaec4a60babafee3adbe8a94583c81fee46e8680", size: 3896484 },
};
/** Language data (tessdata "best", integer build; Apache-2.0), gzip-compressed. */
export const LANGS = {
  eng: { label: "English", path: "@tesseract.js-data/eng@1.0.0/4.0.0_best_int/eng.traineddata.gz", sha: "45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91", size: 2952873 },
  ben: { label: "Bangla", path: "@tesseract.js-data/ben@1.0.0/4.0.0_best_int/ben.traineddata.gz", sha: "a7c1fd170b796d6b8d01b401d4bfcc54409f47b313a200e9e3756ce20d742725", size: 1373429 },
} as const;
export type Lang = keyof typeof LANGS;

const INDEX_VERSION = "text/1";
/** Bigger files are skipped: downloading them costs too much for a few words. */
const MAX_PHOTO = 25e6;
const MAX_PDF = 60e6;
const PDF_PAGES = 40;
/** Scanned pages read per PDF (each takes a second or more). */
const SCAN_PAGES = 12;
const MAX_TEXT = { photo: 4000, pdf: 20000 };
/** Photos are made smaller before reading: enough for text, quick to read. */
const MAX_SIDE = 2000;

// Tests point this at a local copy.
const cdn = () => localStorage.getItem(`${NS}-ocr-host`) || CDN;

const textStore = createStore(`${NS}-ocr`, "text");
const engineStore = createStore(`${NS}-ocr-engine`, "files");
const PREFS = `${NS}-ocr`;

/** e: couldn't be read. o: a PDF whose pages without text were read as pictures. */
type Entry = { t: string; e?: 1; o?: 1 };
export type TextPhase = "off" | "download" | "index" | "ready" | "error";

function readPrefs(): { on: boolean; langs: Lang[]; mobile: boolean } {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) || "{}");
    const langs = (Array.isArray(p.langs) ? p.langs : []).filter((l: string) => l in LANGS);
    return { on: !!p.on, langs: langs.length ? langs : ["eng"], mobile: !!p.mobile };
  } catch {
    return { on: false, langs: ["eng"], mobile: false };
  }
}

export const useTextSearch = create<{
  on: boolean;
  langs: Lang[];
  /** Also download files to read them while on mobile data. */
  mobile: boolean;
  /** Waiting for Wi-Fi (on mobile data, or Data Saver is on). */
  waitingWifi: boolean;
  phase: TextPhase;
  got: number;
  size: number;
  done: number;
  total: number;
  /** Photos can't be read (the engine didn't download); PDFs still are. */
  photoError: string;
  error: string;
}>(() => ({ ...readPrefs(), waitingWifi: false, phase: "off", got: 0, size: 0, done: 0, total: 0, photoError: "", error: "" }));

const metered = () => isMetered(netInfo());

export const textSearchAvailable = () => FLAVOR === "nimbus" && typeof WebAssembly === "object" && typeof Worker === "function" && typeof indexedDB === "object";

const isPdf = (f: CloudFile) => f.mime === "application/pdf" || /\.pdf$/i.test(f.name);
/** Photo types the browser can open (HEIC can't be, in most of them). */
const isPhoto = (f: CloudFile) => f.category === "photo" && /^image\/(jpeg|png|webp|gif|bmp|avif)$/.test(f.mime);

/** Files that can be read: your own, in the library, not in the vault or trash, not too big. */
export const readable = (f: CloudFile) =>
  !f.trashed && !f.vault && !f.old && !f.missing.length && (f.src === "main" || f.src === "saved") &&
  ((isPdf(f) && f.size <= MAX_PDF) || (isPhoto(f) && f.size <= MAX_PHOTO));

// ---- the engine (photos) ----

let ocr: Worker | null = null;
let seq = 0;
/** The reader's worker stopped (out of memory, for one): it's started again before the next photo. */
let crashed = false;
class Crash extends Error {}
/** Photos read by this worker; it's started fresh now and then so its memory doesn't creep up. */
let readCount = 0;
const RECYCLE = 150;
const waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();

/** Runs in a plain worker started from the checked engine: Tesseract's own API, nothing else. */
function workerMain() {
  let M: any = null;
  let api: any = null;
  self.onmessage = async (e: MessageEvent) => {
    const d = e.data;
    try {
      if (d.op === "init") {
        M = await (self as any).TesseractCore({ TesseractProgress() {} });
        for (const l of d.langs) M.FS.writeFile(`${l.code}.traineddata`, l.data);
        api = new M.TessBaseAPI();
        if (api.Init(null, d.langs.map((l: any) => l.code).join("+"), 1)) throw new Error("The text reader couldn't start.");
        api.SetVariable("user_defined_dpi", "150");
        // automatic layout: reads receipts and screenshots well, and finds nothing in a photo with no writing
        api.SetPageSegMode(3);
        (self as any).postMessage({ id: d.id, ok: true });
      } else if (d.op === "read") {
        M.FS.writeFile("/input", d.png);
        if (api.SetImageFile(1, 0) === 1) throw new Error("The picture couldn't be read.");
        api.Recognize(null);
        const conf = api.MeanTextConf();
        const text = api.GetUTF8Text();
        api.Clear();
        (self as any).postMessage({ id: d.id, ok: { text, conf } });
      }
    } catch (err: any) {
      (self as any).postMessage({ id: d.id, error: String(err?.message || err) });
    }
  };
}

function call<T>(msg: any, transfer: Transferable[] = []): Promise<T> {
  const id = ++seq;
  return new Promise<T>((ok, no) => {
    waiting.set(id, { ok, no });
    ocr!.postMessage({ ...msg, id }, transfer);
  });
}

const simdOk = () => {
  try {
    // the smallest module that uses a SIMD instruction
    return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  } catch {
    return false;
  }
};

/** A pinned file: from this device if kept, else downloaded, checked and kept. */
async function pinned(name: string, f: { path: string; sha: string; size: number }, progress: (got: number) => void): Promise<ArrayBuffer> {
  // Inside the app: read from there, nothing kept twice.
  if (!localStorage.getItem(`${NS}-ocr-host`) && (await enginesBundled())) {
    return fetchChecked(engineUrl("npm/" + f.path), f.sha, (got) => progress(got), f.size);
  }
  const kept = await get<{ sha: string; bytes: ArrayBuffer }>(name, engineStore).catch(() => undefined);
  if (kept?.sha === f.sha) return progress(f.size), kept.bytes;
  const bytes = await fetchChecked(cdn() + f.path, f.sha, (got) => progress(got), f.size);
  await set(name, { sha: f.sha, bytes }, engineStore).catch(() => {});
  return bytes;
}

async function gunzip(buf: ArrayBuffer): Promise<Uint8Array> {
  const out = new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip")));
  return new Uint8Array(await out.arrayBuffer());
}

async function startEngine(my: number) {
  const { langs } = useTextSearch.getState();
  const core = simdOk() ? CORE.simd : CORE.plain;
  const parts: { name: string; f: { path: string; sha: string; size: number } }[] = [{ name: "core", f: core }, ...langs.map((l) => ({ name: l, f: LANGS[l] }))];
  const got = new Map<string, number>();
  const size = parts.reduce((s, p) => s + p.f.size, 0);
  const tick = () => useTextSearch.setState({ got: [...got.values()].reduce((a, b) => a + b, 0), size });
  const bytes = await Promise.all(parts.map((p) => pinned(p.name, p.f, (n) => (got.set(p.name, n), tick()))));
  if (my !== gen) return;
  const coreUrl = URL.createObjectURL(new Blob([bytes[0]], { type: "text/javascript" }));
  const src = `importScripts(${JSON.stringify(coreUrl)});(${workerMain.toString()})();`;
  const mainUrl = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
  const w = new Worker(mainUrl);
  w.onmessage = (e) => {
    const h = waiting.get(e.data.id);
    if (!h) return;
    waiting.delete(e.data.id);
    e.data.error ? h.no(new Error(e.data.error)) : h.ok(e.data.ok);
  };
  w.onerror = (e) => {
    e.preventDefault?.();
    crashed = true;
    for (const h of waiting.values()) h.no(new Crash(e.message || "The text reader stopped."));
    waiting.clear();
  };
  ocr = w;
  crashed = false;
  readCount = 0;
  const data = await Promise.all(langs.map(async (l, i) => ({ code: l, data: await gunzip(bytes[i + 1]) })));
  await call({ op: "init", langs: data }, data.map((d) => d.data.buffer));
  URL.revokeObjectURL(mainUrl);
  URL.revokeObjectURL(coreUrl);
}

// ---- reading one file ----

/** Keeps letters, numbers and the line breaks between them; drops what OCR makes of patterns and noise. */
function tidy(raw: string, max: number) {
  const lines = raw.split(/\n+/).map((l) =>
    l.split(/\s+/).filter((w) => {
      // letters, numbers and the marks that are part of letters (Bangla vowel signs, accents)
      const n = (w.match(/[\p{L}\p{N}\p{M}]/gu) || []).length;
      return n >= 2 && n >= w.length / 2;
    }).join(" "),
  );
  return lines.filter(Boolean).join("\n").slice(0, max);
}

async function readPhoto(blob: Blob): Promise<string> {
  if (!ocr) throw new Error("no engine");
  const img = await createImageBitmap(blob, { imageOrientation: "from-image" } as any);
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  g.drawImage(img, 0, 0, w, h);
  img.close();
  return readCanvas(canvas);
}

async function readCanvas(canvas: OffscreenCanvas): Promise<string> {
  const png = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
  const { text, conf } = await call<{ text: string; conf: number }>({ op: "read", png }, [png.buffer]);
  readCount++;
  // a photo with no writing in it gives a few guesses with low confidence
  return conf < 45 ? "" : tidy(text, MAX_TEXT.photo);
}

let pdfjs: any = null;
async function readPdf(blob: Blob): Promise<string> {
  if (!pdfjs) {
    pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc ||= (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  }
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise;
  try {
    let out = "";
    let scans = 0;
    for (let i = 1; i <= Math.min(doc.numPages, PDF_PAGES) && out.length < MAX_TEXT.pdf; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const text = tc.items.map((it: any) => (it.str || "") + (it.hasEOL ? "\n" : " ")).join("");
      out += text + "\n";
      if (!text.trim() && ocr && scans < SCAN_PAGES) {
        scans++;
        const v = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(4, MAX_SIDE / Math.max(v.width, v.height)) });
        const canvas = new OffscreenCanvas(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
        await page.render({ canvasContext: canvas.getContext("2d") as any, viewport, background: "#fff" }).promise;
        out += (await readCanvas(canvas)) + "\n";
      }
      page.cleanup();
    }
    return out.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim().slice(0, MAX_TEXT.pdf);
  } finally {
    await doc.destroy();
  }
}

// ---- index ----

const texts = new Map<string, Entry>();
let loaded = false;
let gen = 0;
let starting: Promise<void> | null = null;
const failed = new Set<string>();
const crashes = new Map<string, number>();
/** Files just uploaded from this device: read from here instead of downloading them again. */
const fresh = new Map<string, Blob>();
const FRESH_MAX = 30;

async function loadIndex() {
  if (loaded) return;
  const meta = await get<string>("_meta", textStore).catch(() => undefined);
  if (meta !== INDEX_VERSION) {
    await clear(textStore).catch(() => {});
    await set("_meta", INDEX_VERSION, textStore).catch(() => {});
  } else {
    for (const [k, v] of await entries<string, Entry>(textStore).catch(() => [] as [string, Entry][])) if (k !== "_meta") texts.set(k, v);
  }
  loaded = true;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A PDF without a word in it that hasn't been read as pictures yet (a scan). */
const unread = (e: Entry) => !e.t && !e.e && !e.o;

function todo() {
  const files = useLibrary.getState().files.filter(readable);
  const canPhotos = !!ocr;
  const need = files.filter((f) => (!texts.has(thumbKey(f)) || (canPhotos && isPdf(f) && unread(texts.get(thumbKey(f))!))) && !failed.has(thumbKey(f)) && (canPhotos || isPdf(f)));
  return { files, need };
}

/** Forget files that are gone, trashed or moved to the vault. */
async function prune() {
  const { backend, account, files } = useLibrary.getState();
  if (!backend || !account || !files.length) return; // not loaded yet: keep everything
  const mine = `${backend.kind}:${account.id}:`;
  const keep = new Set(files.filter(readable).map(thumbKey));
  for (const k of [...texts.keys()]) {
    if (k.startsWith(mine) && !keep.has(k)) {
      texts.delete(k);
      await del(k, textStore).catch(() => {});
    }
  }
}

/** The person's own uploads and downloads go first. */
const busy = () => useTransfers.getState().transfers.some((t) => t.status === "running" || t.status === "queued");

async function indexLoop(my: number) {
  let pruned: unknown = null;
  while (my === gen) {
    const lib = useLibrary.getState();
    const { files, need } = todo();
    useTextSearch.setState({ phase: need.length ? "index" : "ready", done: files.length - need.length, total: files.length });
    if (lib.files !== pruned && !lib.syncing && lib.account) {
      pruned = lib.files;
      await prune();
    }
    if (ocr && (crashed || readCount >= RECYCLE)) {
      // a fresh worker: after a crash, or now and then to keep its memory in check
      stopEngine();
      try {
        await startEngine(my);
      } catch (e: any) {
        if (my !== gen) return;
        stopEngine();
        useTextSearch.setState({ photoError: `Text in photos can't be read right now: ${plainText(e)} PDFs are still searched.` });
      }
      continue;
    }
    const wifiWait = metered() && !useTextSearch.getState().mobile;
    if (useTextSearch.getState().waitingWifi !== wifiWait) useTextSearch.setState({ waitingWifi: wifiWait });
    // just uploaded first (no download needed), then newest
    const f = need.find((x) => fresh.has(x.key)) || (wifiWait ? undefined : need.sort((a, b) => b.date - a.date)[0]);
    if (!f || isNetworkOff() || !lib.account || busy()) {
      await sleep(3000);
      continue;
    }
    const key = thumbKey(f);
    const t0 = performance.now();
    // 1. the file's bytes: trouble here is the connection's, so it's tried again later
    let blob: Blob;
    try {
      blob = fresh.get(f.key) || (await readAll(f, undefined, false));
    } catch (err: any) {
      if (my !== gen) return;
      const m = String(err?.message || err);
      const flood = m.match(/FLOOD_WAIT_(\d+)|wait of (\d+)/i);
      // Telegram asked to slow down: wait as long as it says; otherwise a minute, then later files first
      await sleep(flood ? Math.min(600, Number(flood[1] || flood[2]) + 5) * 1000 : 60000);
      continue;
    }
    fresh.delete(f.key);
    // 2. reading it: a file that can't be read (damaged, password-protected) isn't tried again
    try {
      const pictures = !!ocr;
      const t = isPdf(f) ? await readPdf(blob) : await readPhoto(blob);
      if (my !== gen) return;
      const e: Entry = isPdf(f) && pictures ? { t, o: 1 } : { t };
      texts.set(key, e);
      await set(key, e, textStore).catch(() => {});
    } catch (err: any) {
      if (my !== gen) return;
      if ((err instanceof Crash || /stopped|no engine/.test(String(err?.message))) && (crashes.get(key) || 0) < 2) {
        // the reader, not the file: read it again with a fresh reader (twice at most)
        crashes.set(key, (crashes.get(key) || 0) + 1);
        crashed = true;
        continue;
      }
      failed.add(key);
      const e: Entry = { t: "", e: 1 };
      texts.set(key, e);
      await set(key, e, textStore).catch(() => {});
    }
    // gentle on the device and on Telegram
    await sleep(Math.min(3000, Math.max(250, performance.now() - t0)));
  }
}

function savePrefs(p: { on?: boolean; langs?: Lang[]; mobile?: boolean }) {
  const { on, langs, mobile } = useTextSearch.getState();
  const next = { on, langs, mobile, ...p };
  try {
    localStorage.setItem(PREFS, JSON.stringify(next));
  } catch {
    /* private mode */
  }
  useTextSearch.setState(next);
}

/** Start (or resume) if it's turned on. Safe to call often. */
export function startTextSearch(): Promise<void> {
  if (!textSearchAvailable() || !useTextSearch.getState().on) return Promise.resolve();
  if (starting) return starting;
  const my = ++gen;
  starting = (async () => {
    useTextSearch.setState({ phase: "download", got: 0, size: 0, error: "", photoError: "" });
    try {
      await loadIndex();
    } catch (e: any) {
      starting = null;
      useTextSearch.setState({ phase: "error", error: plainText(e) });
      return;
    }
    try {
      await startEngine(my);
    } catch (e: any) {
      if (my !== gen) return;
      stopEngine();
      useTextSearch.setState({
        photoError: isNetworkOff() ? "You're offline. Text in photos is read once you're back online; PDFs are searched already." : `Text in photos can't be read right now: ${plainText(e)} PDFs are still searched.`,
      });
    }
    if (my !== gen) return;
    useTextSearch.setState({ phase: "index" });
    void indexLoop(my);
  })();
  return starting;
}

function stopEngine() {
  ocr?.terminate();
  ocr = null;
  for (const h of waiting.values()) h.no(new Error("stopped"));
  waiting.clear();
}

function stop() {
  gen++;
  stopEngine();
  starting = null;
  fresh.clear();
}

export async function setTextSearch(on: boolean) {
  savePrefs({ on });
  if (on) {
    failed.clear();
    await startTextSearch();
  } else {
    // Off: what was found is deleted too, so nothing about the files stays behind.
    stop();
    await forget();
    useTextSearch.setState({ phase: "off", done: 0, total: 0 });
  }
}

/** Also download files to read them on mobile data. */
export const setTextMobile = (mobile: boolean) => savePrefs({ mobile });

/** Choose the languages read in photos. Photos read before are read again. */
export async function setTextLangs(langs: Lang[]) {
  if (!langs.length) return;
  savePrefs({ langs });
  if (!useTextSearch.getState().on) return;
  stop();
  const pdfs = new Set(useLibrary.getState().files.filter((f) => readable(f) && isPdf(f)).map(thumbKey));
  for (const k of [...texts.keys()]) {
    if (!pdfs.has(k)) {
      texts.delete(k);
      await del(k, textStore).catch(() => {});
    }
  }
  failed.clear();
  await startTextSearch();
}

async function forget() {
  texts.clear();
  loaded = false;
  failed.clear();
  await clear(textStore).catch(() => {});
}

/** Turn it off and delete the engine, the language data and the text found from this device. */
export async function removeTextSearch() {
  savePrefs({ on: false });
  stop();
  await forget();
  await clear(engineStore).catch(() => {});
  useTextSearch.setState({ phase: "off", done: 0, total: 0, got: 0, size: 0, error: "", photoError: "" });
}

/** On sign-out: this device keeps nothing about the account's files. */
export async function wipeTextIndex() {
  stop();
  await forget();
  if (useTextSearch.getState().on) useTextSearch.setState({ phase: "off" });
}

// ---- search ----

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

export type TextHit = { file: CloudFile; snippet: [string, string, string] };

/** Ready to answer searches (the index may still be growing). */
export const canSearchText = () => {
  const s = useTextSearch.getState();
  return s.on && (s.phase === "index" || s.phase === "ready") && texts.size > 0;
};

/** Files among `files` whose text has every one of `words`, with the line around the first one. */
export function searchText(words: string, files: CloudFile[], max = 60): TextHit[] {
  const q = fold(words).split(/\s+/).filter((w) => w.length >= 2);
  if (!q.length || !canSearchText()) return [];
  const out: TextHit[] = [];
  for (const f of files) {
    if (!readable(f)) continue;
    const e = texts.get(thumbKey(f));
    if (!e?.t) continue;
    const low = fold(e.t);
    if (!q.every((w) => low.includes(w))) continue;
    // fold() keeps the length for most text, so the place found in it matches the original
    const at = low.indexOf(q[0]);
    const same = low.length === e.t.length;
    const src = same ? e.t : low;
    const a = Math.max(0, src.lastIndexOf("\n", at) + 1, at - 50);
    const endLine = src.indexOf("\n", at + q[0].length);
    const b = Math.min(endLine < 0 ? src.length : endLine, at + q[0].length + 60);
    out.push({ file: f, snippet: [(a > 0 ? "…" : "") + src.slice(a, at), src.slice(at, at + q[0].length), src.slice(at + q[0].length, b) + (b < src.length ? "…" : "")] });
    if (out.length >= max) break;
  }
  return out.sort((x, y) => y.file.date - x.file.date);
}

/** At startup, and again whenever someone signs in. */
export function initTextSearch() {
  if (!textSearchAvailable()) return;
  onLogout(wipeTextIndex);
  onUploaded((file, key) => {
    if (!useTextSearch.getState().on || !key) return;
    if (!/^image\/|^application\/pdf$/.test(file.type) && !/\.pdf$/i.test(file.name)) return;
    fresh.set(key, file);
    while (fresh.size > FRESH_MAX) fresh.delete(fresh.keys().next().value!);
  });
  void startTextSearch();
  useLibrary.subscribe((s, p) => {
    if (s.account && s.account.id !== p.account?.id) void startTextSearch();
  });
}
