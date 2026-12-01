// Where photos were taken. New uploads store it in their details; for older photos it's read once
// from the start of the file (EXIF) and remembered on this device only (captions aren't rewritten).
import { createStore, get, set } from "idb-keyval";
import { create } from "zustand";
import { NS } from "../config";
import { isNetworkOff } from "./offline";
import { readRange } from "./reader";
import { parseExif } from "./thumbs";
import type { CloudFile } from "./types";

const store = createStore(`${NS}-places`, "places");
/** key → [lat, lon], or 0 when the photo has no location. */
export const usePlaces = create<{ found: Record<string, [number, number] | 0>; scanning: number; total: number }>(() => ({ found: {}, scanning: 0, total: 0 }));
let loaded = false;

const isJpeg = (f: CloudFile) => f.category === "photo" && (/\.jpe?g$/i.test(f.name) || f.mime === "image/jpeg");

export function placeOf(f: CloudFile): [number, number] | undefined {
  if (f.geo) return f.geo;
  const p = usePlaces.getState().found[f.key];
  return p || undefined;
}

async function load() {
  if (loaded) return;
  loaded = true;
  const all = (await get<Record<string, [number, number] | 0>>("found", store).catch(() => undefined)) || {};
  usePlaces.setState({ found: { ...all, ...usePlaces.getState().found } });
}

let running = false;
/** Look for locations in photos that don't have one stored (3 at a time; vault photos are never read). */
export async function scanPlaces(files: CloudFile[]) {
  await load();
  if (running) return;
  const todo = files.filter((f) => isJpeg(f) && !f.vault && !f.geo && !f.missing.length && !(f.key in usePlaces.getState().found));
  if (!todo.length || isNetworkOff()) return;
  running = true;
  usePlaces.setState({ scanning: todo.length, total: todo.length });
  let next = 0;
  let unsaved = 0;
  const save = () => set("found", usePlaces.getState().found, store).catch(() => {});
  const worker = async () => {
    while (next < todo.length && !isNetworkOff()) {
      const f = todo[next++];
      let p: [number, number] | 0 = 0;
      try {
        const bytes = await readRange(f, 0, Math.min(f.size, 128 * 1024));
        p = parseExif(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).gps || 0;
      } catch {
        continue; // try again another time
      }
      usePlaces.setState((s) => ({ found: { ...s.found, [f.key]: p }, scanning: s.scanning - 1 }));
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
