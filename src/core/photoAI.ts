// Photo search by content ("beach", "dog", "birthday cake"), on this device.
// Opt-in: the first time it's turned on, the CLIP model (about 150 MB) and its runtime are downloaded once.
// Then each photo's thumbnail is turned into 512 numbers and kept on this device only (IndexedDB).
// Searching turns the words into numbers the same way and ranks photos by how close they are.
// Nothing about the photos or the searches leaves the device.
import { clear, createStore, del, entries, get, set } from "idb-keyval";
import { create } from "zustand";
import { FLAVOR, NS } from "../config";
import { useLibrary } from "./library";
import { isNetworkOff } from "./offline";
import { onLogout } from "./session";
import { thumbKey, thumbUrl } from "./thumbs";
import type { CloudFile } from "./types";

export const AI_MODEL = "Xenova/clip-vit-base-patch32"; // OpenAI CLIP ViT-B/32, MIT licence
const AI_REVISION = "6b7c523703ae26e39be4b03774966f8571c7f523";
const RUNTIME = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/ort-wasm-simd-threaded.jsep.wasm";
const RUNTIME_SHA256 = "c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39";
const INDEX_VERSION = `${AI_MODEL}@${AI_REVISION}/q8/1`;
/** About how much is downloaded the first time (model parts + runtime). */
export const DOWNLOAD_MB = 170;

// Tests point these at local copies.
const host = () => localStorage.getItem(`${NS}-photoai-host`) || "https://huggingface.co/";
const runtimeUrl = () => localStorage.getItem(`${NS}-photoai-runtime`) || RUNTIME;

const vecStore = createStore(`${NS}-photoai`, "vecs");
const rtStore = createStore(`${NS}-photoai-runtime`, "runtime");
const PREFS = `${NS}-photoai`;

type Vec = { q: Int8Array; s: number; r: number };
export type PhotoAIPhase = "off" | "download" | "index" | "ready" | "error";
export const usePhotoAI = create<{ on: boolean; phase: PhotoAIPhase; got: number; size: number; done: number; total: number; error: string }>(() => ({
  on: readOn(),
  phase: "off",
  got: 0,
  size: 0,
  done: 0,
  total: 0,
  error: "",
}));

function readOn() {
  try {
    return !!JSON.parse(localStorage.getItem(PREFS) || "{}").on;
  } catch {
    return false;
  }
}

export const photoSearchAvailable = () => FLAVOR === "nimbus" && typeof WebAssembly === "object" && typeof Worker === "function" && typeof indexedDB === "object";

/** Photos that can be searched: your own, in the library, with a thumbnail. */
export const indexable = (f: CloudFile) =>
  f.category === "photo" && !f.trashed && !f.vault && !f.old && !f.missing.length && (f.src === "main" || f.src === "saved") && !!f.parts[0]?.hasThumb;

// ---- worker ----

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
const fileProgress = new Map<string, { loaded: number; total: number }>();

function call<T>(msg: any, transfer: Transferable[] = []): Promise<T> {
  const id = ++seq;
  return new Promise<T>((ok, no) => {
    waiting.set(id, { ok, no });
    worker!.postMessage({ ...msg, id }, transfer);
  });
}

function makeWorker() {
  const w = new Worker(new URL("./photoAI.worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (e) => {
    const d = e.data;
    if (d.progress) {
      const p = d.progress;
      if (p.file && p.total) fileProgress.set(p.file, { loaded: p.done ? p.total : p.loaded, total: p.total });
      let got = 0;
      let size = 0;
      for (const v of fileProgress.values()) (got += v.loaded), (size += v.total);
      if (usePhotoAI.getState().phase === "download") usePhotoAI.setState({ got: rtSize + got, size: rtSize + size });
      return;
    }
    const h = waiting.get(d.id);
    if (!h) return;
    waiting.delete(d.id);
    if (d.error) h.no(new Error(d.error));
    else h.ok(d.out);
  };
  w.onerror = (e) => {
    for (const h of waiting.values()) h.no(new Error(e.message || "The photo search engine stopped"));
    waiting.clear();
  };
  return w;
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
let rtSize = 0;

/** The runtime (WebAssembly), downloaded once and checked against its known fingerprint. */
async function runtime(): Promise<ArrayBuffer> {
  const kept = await get<ArrayBuffer>("wasm", rtStore).catch(() => undefined);
  if (kept && hex(await crypto.subtle.digest("SHA-256", kept)) === RUNTIME_SHA256) return kept;
  const res = await fetch(runtimeUrl());
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
  const size = Number(res.headers.get("content-length")) || 21_600_000;
  rtSize = size;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    usePhotoAI.setState({ got, size: Math.max(size, got) });
  }
  const buf = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) buf.set(c, at), (at += c.length);
  if (hex(await crypto.subtle.digest("SHA-256", buf)) !== RUNTIME_SHA256) throw new Error("The download didn't match what was expected. Try again later.");
  await set("wasm", buf.buffer, rtStore).catch(() => {});
  return buf.buffer;
}

// ---- index ----

const vecs = new Map<string, Vec>();
let loaded = false;
let starting: Promise<void> | null = null;
let gen = 0; // bumps on stop, so old loops end

async function loadIndex() {
  if (loaded) return;
  const meta = await get<string>("_meta", vecStore).catch(() => undefined);
  if (meta !== INDEX_VERSION) {
    await clear(vecStore).catch(() => {});
    await set("_meta", INDEX_VERSION, vecStore).catch(() => {});
  } else {
    for (const [k, v] of await entries<string, Vec>(vecStore).catch(() => [] as [string, Vec][])) if (k !== "_meta") vecs.set(k, v);
  }
  loaded = true;
}

function quantize(v: Float32Array): Vec {
  let m = 0;
  for (let i = 0; i < v.length; i++) m = Math.max(m, Math.abs(v[i]));
  const s = 127 / (m || 1);
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.round(v[i] * s);
  return { q, s, r: 0 };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const failed = new Set<string>();

function todo() {
  const files = useLibrary.getState().files.filter(indexable);
  const need = files.filter((f) => {
    const v = vecs.get(thumbKey(f));
    return (!v || v.r !== (f.rot || 0)) && !failed.has(thumbKey(f));
  });
  return { files, need };
}

/** Forget photos that are gone from this account's library. */
async function prune(files: CloudFile[]) {
  const { backend, account } = useLibrary.getState();
  if (!backend || !account || !files.length) return;
  const mine = `${backend.kind}:${account.id}:`;
  const keep = new Set(useLibrary.getState().files.filter((f) => !f.trashed).map(thumbKey));
  for (const k of [...vecs.keys()]) {
    if (k.startsWith(mine) && !keep.has(k)) {
      vecs.delete(k);
      await del(k, vecStore).catch(() => {});
    }
  }
}

async function indexLoop(my: number) {
  let pruned: unknown = null;
  while (my === gen) {
    const lib = useLibrary.getState();
    const { files, need } = todo();
    usePhotoAI.setState({ phase: need.length ? "index" : "ready", done: files.length - need.length, total: files.length });
    if (lib.files !== pruned && !lib.syncing && lib.account) {
      pruned = lib.files;
      await prune(files);
    }
    if (!need.length || isNetworkOff() || !lib.account) {
      await sleep(3000);
      continue;
    }
    // newest first: those are the ones people look for
    const f = need.sort((a, b) => (b.taken || b.date) - (a.taken || a.date))[0];
    const key = thumbKey(f);
    const t0 = performance.now();
    try {
      const url = await thumbUrl(f);
      if (!url) throw new Error("no thumbnail");
      const blob = await (await fetch(url)).blob();
      const v = quantize(await call<Float32Array>({ op: "image", blob }));
      v.r = f.rot || 0;
      if (my !== gen) return;
      vecs.set(key, v);
      await set(key, v, vecStore).catch(() => {});
    } catch {
      if (my !== gen) return;
      failed.add(key);
    }
    // leave the device room to breathe: at most about half of one core
    await sleep(Math.min(2000, Math.max(30, performance.now() - t0)));
  }
}

function savePrefs(on: boolean) {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ on }));
  } catch {
    /* private mode */
  }
  usePhotoAI.setState({ on });
}

/** Start (or resume) photo search if it's turned on. Safe to call often. */
export function startPhotoSearch(): Promise<void> {
  if (!photoSearchAvailable() || !usePhotoAI.getState().on) return Promise.resolve();
  if (starting) return starting;
  const my = ++gen;
  starting = (async () => {
    try {
      usePhotoAI.setState({ phase: "download", got: 0, size: 0, error: "" });
      fileProgress.clear();
      const wasm = await runtime();
      if (my !== gen) return;
      worker ??= makeWorker();
      const mjs = new URL("ort/ort-wasm-simd-threaded.jsep.mjs", document.baseURI).href;
      await call({ op: "init", host: host(), model: AI_MODEL, revision: AI_REVISION, mjs, wasm });
      if (my !== gen) return;
      await loadIndex();
      usePhotoAI.setState({ phase: "index" });
      void indexLoop(my);
    } catch (e: any) {
      if (my !== gen) return;
      stopWorker();
      starting = null;
      usePhotoAI.setState({ phase: "error", error: isNetworkOff() ? "You're offline. Photo search finishes setting up once you're back online." : String(e?.message || e) });
    }
  })();
  return starting;
}

function stopWorker() {
  gen++;
  worker?.terminate();
  worker = null;
  for (const h of waiting.values()) h.no(new Error("stopped"));
  waiting.clear();
  starting = null;
  texts.clear();
}

export async function setPhotoSearch(on: boolean) {
  savePrefs(on);
  if (on) {
    failed.clear();
    await startPhotoSearch();
  } else {
    stopWorker();
    usePhotoAI.setState({ phase: "off" });
  }
}

/** Turn it off and delete the model, the runtime and the index from this device. */
export async function removePhotoSearch() {
  savePrefs(false);
  stopWorker();
  vecs.clear();
  loaded = false;
  await clear(vecStore).catch(() => {});
  await clear(rtStore).catch(() => {});
  await globalThis.caches?.delete("transformers-cache").catch(() => {});
  usePhotoAI.setState({ phase: "off", done: 0, total: 0, got: 0, size: 0, error: "" });
}

/** On sign-out: this device keeps nothing about the account's photos. */
export async function wipePhotoIndex() {
  stopWorker();
  vecs.clear();
  loaded = false;
  failed.clear();
  await clear(vecStore).catch(() => {});
  if (usePhotoAI.getState().on) usePhotoAI.setState({ phase: "off" });
}

// ---- search ----

const texts = new Map<string, Promise<Float32Array>>();
/** Raw closeness depends on the picture as much as on the words (busy pictures are "close" to everything),
 *  so each photo is measured against how close it is to a neutral phrase. Above this, it shows the words. */
const NEUTRAL = "something";
const GAIN = 0.015;
/** How far below the best match a photo may score and still be shown. */
const MARGIN = 0.035;
const MAX = 120;

function textVec(q: string) {
  let p = texts.get(q);
  if (!p) {
    p = call<Float32Array>({ op: "text", text: `a photo of ${q}` });
    texts.set(q, p);
    p.catch(() => texts.delete(q));
    if (texts.size > 30) texts.delete([...texts.keys()].find((k) => k !== NEUTRAL)!);
  }
  return p;
}

/** Ready to answer searches (the index may still be growing). */
export const canSearchPhotos = () => {
  const s = usePhotoAI.getState();
  return s.on && (s.phase === "index" || s.phase === "ready") && vecs.size > 0;
};

/** Photos among `files` that show `words`, best first. */
export async function searchPhotos(words: string, files: CloudFile[]): Promise<{ file: CloudFile; score: number }[]> {
  const q = words.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q || !canSearchPhotos() || !worker) return [];
  const [t, n] = await Promise.all([textVec(q), textVec(NEUTRAL)]);
  const scored: { file: CloudFile; score: number }[] = [];
  for (const f of files) {
    if (!indexable(f)) continue;
    const v = vecs.get(thumbKey(f));
    if (!v) continue;
    let dot = 0;
    for (let i = 0; i < t.length; i++) dot += v.q[i] * (t[i] - n[i]);
    scored.push({ file: f, score: dot / v.s });
  }
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0]?.score ?? 0;
  return scored.filter((x) => x.score >= GAIN && x.score >= best - MARGIN).slice(0, MAX);
}

/** At startup, and again whenever someone signs in. */
export function initPhotoSearch() {
  if (!photoSearchAvailable()) return;
  onLogout(wipePhotoIndex);
  void startPhotoSearch();
  useLibrary.subscribe((s, p) => {
    if (s.account && s.account.id !== p.account?.id) void startPhotoSearch();
  });
}
