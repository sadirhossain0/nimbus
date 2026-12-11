// The AI runtime (ONNX Runtime, WebAssembly) shared by photo search and people in photos.
// Downloaded once, checked against its known fingerprint, and kept on this device.
import { clear, createStore, get, set } from "idb-keyval";
import { NS } from "../config";
import { engineUrl, enginesBundled } from "./engines";

const RUNTIME = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/ort-wasm-simd-threaded.jsep.wasm";
export const RUNTIME_SHA256 = "c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39";
/** About how big the runtime is. */
export const RUNTIME_MB = 21;

const rtStore = createStore(`${NS}-photoai-runtime`, "runtime");
// Tests point this at a local copy.
const runtimeUrl = () => localStorage.getItem(`${NS}-photoai-runtime`) || RUNTIME;

export const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Download `url` with progress, check its SHA-256, return the bytes. */
export async function fetchChecked(url: string, sha256: string, progress?: (got: number, size: number) => void, sizeGuess = 0): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
  const size = Number(res.headers.get("content-length")) || sizeGuess;
  progress?.(0, size);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    progress?.(got, Math.max(size, got));
  }
  const buf = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) buf.set(c, at), (at += c.length);
  if (hex(await crypto.subtle.digest("SHA-256", buf)) !== sha256) throw new Error("The download didn't match what was expected. Try again later.");
  return buf.buffer;
}

/** The runtime's bytes: from inside the app, or from this device if kept, else downloaded (and kept). */
export async function ortRuntime(progress?: (got: number, size: number) => void): Promise<ArrayBuffer> {
  if (!localStorage.getItem(`${NS}-photoai-runtime`) && (await enginesBundled())) {
    return fetchChecked(engineUrl("ort/" + RUNTIME.split("/").pop()), RUNTIME_SHA256, progress, RUNTIME_MB * 1_000_000);
  }
  const kept = await get<ArrayBuffer>("wasm", rtStore).catch(() => undefined);
  if (kept && hex(await crypto.subtle.digest("SHA-256", kept)) === RUNTIME_SHA256) return kept;
  const buf = await fetchChecked(runtimeUrl(), RUNTIME_SHA256, progress, RUNTIME_MB * 1_000_000);
  await set("wasm", buf, rtStore).catch(() => {});
  return buf;
}

/** Whether the runtime is already on this device (so turning on a second AI feature downloads less). */
export async function hasOrtRuntime() {
  if (await enginesBundled()) return true;
  return !!(await get("wasm", rtStore).catch(() => undefined));
}

export async function removeOrtRuntime() {
  await clear(rtStore).catch(() => {});
}

/** The small script that loads the runtime (served with the app). */
export const ortGlueUrl = () => new URL("ort/ort-wasm-simd-threaded.jsep.mjs", document.baseURI).href;

/** Whether an on-device AI feature ("photoai", "people") is turned on, read straight from its saved choice. */
export function aiPrefOn(name: string) {
  try {
    return !!JSON.parse(localStorage.getItem(`${NS}-${name}`) || "{}").on;
  } catch {
    return false;
  }
}
