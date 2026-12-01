// Where photos were taken. New uploads store it in their details; for older photos it's read once
// from the start of the file (EXIF) and remembered on this device only (captions aren't rewritten).
import { createStore, get, set } from "idb-keyval";
import { create } from "zustand";
import { NS } from "../config";
import { isNetworkOff } from "./offline";
import { readRange } from "./reader";
import { parseExif, thumbKey } from "./thumbs";
import type { CloudFile } from "./types";

const store = createStore(`${NS}-places`, "places");
/** key → [lat, lon], or 0 when the photo has no location. */
export const usePlaces = create<{ found: Record<string, [number, number] | 0>; scanning: number; total: number; waiting: number }>(() => ({ found: {}, scanning: 0, total: 0, waiting: 0 }));
/** Older photos are read from the start of the file (Telegram sends 512 KB at least), so big scans ask first. */
export const ASK_ABOVE = 40;
export const SCAN_BYTES = 512 * 1024;
let loaded = false;

const isJpeg = (f: CloudFile) => f.category === "photo" && (/\.jpe?g$/i.test(f.name) || f.mime === "image/jpeg");

/** Per account and storage, like thumbnails: message ids only mean something in their own chat. */
const placeKey = (f: CloudFile) => thumbKey(f);

export function placeOf(f: CloudFile): [number, number] | undefined {
  if (f.geo) return f.geo;
  const p = usePlaces.getState().found[placeKey(f)];
  return p || undefined;
}

async function load() {
  if (loaded) return;
  loaded = true;
  const all = (await get<Record<string, [number, number] | 0>>("found", store).catch(() => undefined)) || {};
  usePlaces.setState({ found: { ...all, ...usePlaces.getState().found } });
}

let running = false;
let stopped = false;
/** Stop scanning (leaving the map). */
export function stopPlaces() {
  stopped = true;
}

/** Look for locations in photos that don't have one stored (3 at a time; vault photos are never read).
 *  More than ASK_ABOVE photos to read: only counts them (`waiting`) unless `confirmed`. */
export async function scanPlaces(files: CloudFile[], confirmed = false) {
  await load();
  if (running) return;
  stopped = false;
  const todo = files.filter((f) => isJpeg(f) && !f.vault && !f.geo && !f.missing.length && !(placeKey(f) in usePlaces.getState().found));
  usePlaces.setState({ waiting: 0 });
  if (!todo.length || isNetworkOff()) return;
  if (todo.length > ASK_ABOVE && !confirmed) return void usePlaces.setState({ waiting: todo.length });
  running = true;
  usePlaces.setState({ scanning: todo.length, total: todo.length });
  let next = 0;
  let unsaved = 0;
  const save = () => set("found", usePlaces.getState().found, store).catch(() => {});
  const worker = async () => {
    while (next < todo.length && !isNetworkOff() && !stopped) {
      const f = todo[next++];
      let p: [number, number] | 0 = 0;
      try {
        const bytes = await readRange(f, 0, Math.min(f.size, 128 * 1024));
        p = parseExif(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).gps || 0;
      } catch {
        continue; // try again another time
      }
      usePlaces.setState((s) => ({ found: { ...s.found, [placeKey(f)]: p }, scanning: s.scanning - 1 }));
      if (++unsaved >= 20) {
        unsaved = 0;
        save();
      }
    }
  };
  try {
    await Promise.all([worker(), worker(), worker()]);
  } finally {
    running = false;
    usePlaces.setState({ scanning: 0 });
    save();
  }
}

export async function loadPlaces() {
  await load();
}

/** Photos and videos taken on this day in earlier years (or this week, when none are). Uses the date taken only. */
export function memories(files: CloudFile[], now = new Date()) {
  const year = now.getFullYear();
  const media = files.filter((f) => !f.trashed && f.taken && (f.category === "photo" || f.category === "video") && new Date(f.taken).getFullYear() < year);
  const dayOf = (t: number) => { const d = new Date(t); return d.getMonth() * 31 + d.getDate(); };
  const today = now.getMonth() * 31 + now.getDate();
  let hits = media.filter((f) => dayOf(f.taken!) === today);
  let week = false;
  if (!hits.length) {
    hits = media.filter((f) => Math.abs(dayOf(f.taken!) - today) <= 3);
    week = true;
  }
  const byYear = new Map<number, CloudFile[]>();
  for (const f of hits.sort((a, b) => b.taken! - a.taken!)) {
    const y = new Date(f.taken!).getFullYear();
    byYear.set(y, [...(byYear.get(y) || []), f]);
  }
  return { week, years: [...byYear.entries()].map(([y, items]) => ({ year: y, ago: year - y, items })) };
}
