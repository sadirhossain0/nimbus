/**
 * Google Photos export (Google Takeout): works out what's in it, from the names in the ZIPs and the
 * small .json file next to each picture, which has when and where it was taken. Pure, see
 * tests/takeout.test.ts; takeoutImport.ts reads the ZIPs and uploads.
 *
 * How Google writes it: "Takeout/Google Photos/Photos from 2019/IMG_1.jpg" with
 * "IMG_1.jpg.supplemental-metadata.json" (or "IMG_1.jpg.json" in older exports), the .json name cut
 * at 46 letters; a second IMG_1.jpg is "IMG_1(1).jpg" with "IMG_1.jpg.supplemental-metadata(1).json";
 * "IMG_1-edited.jpg" and the video of a live photo have none of their own. A photo in an album is
 * there twice: in its year and in the album's folder. Folder names are in your language, and a photo
 * and its .json can be in different ZIPs.
 */
import { categoryOf } from "./meta";

export interface Entry {
  path: string;
  size: number;
  crc: number;
}
/** The parts of Google's .json that are used. */
export interface Sidecar {
  title?: string;
  description?: string;
  photoTakenTime?: { timestamp?: string };
  geoData?: { latitude?: number; longitude?: number };
  geoDataExif?: { latitude?: number; longitude?: number };
  favorited?: boolean;
  trashed?: boolean;
  inLockedFolder?: boolean;
}
export interface Item<E extends Entry = Entry> {
  entry: E;
  name: string;
  /** Album it goes in, or none: then its year. */
  album?: string;
  /** Other albums it's in. */
  more: string[];
  year: string;
  taken?: number;
  gps?: [number, number];
  note?: string;
  fav?: boolean;
}
export interface Found<E extends Entry = Entry> {
  items: Item<E>[];
  albums: string[];
  /** Left out: in Google's trash or locked folder. */
  trashed: number;
  locked: number;
}

const KNOWN_YEAR = /^(photos from|fotos von|photos de|fotos de|foto del|foto dal|foto's uit|foton från|bilder fra|billeder fra|zdjęcia z|фото за) (\d{4})\b/i;
const YEAR = /^(\D+) ?(\d{4})(\D{0,4})$/;
const dirOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));
const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const isJson = (p: string) => /\.json$/i.test(p);
const isMedia = (p: string) => ["photo", "video"].includes(categoryOf(p));
/** "a(2).jpg" → "a.jpg", 2 */
function numbered(name: string): [string, number] {
  const m = /^(.+)\((\d+)\)(\.[^.]*)?$/.exec(name);
  return m ? [m[1] + (m[3] || ""), +m[2]] : [name, 0];
}
const stem = (n: string) => (n.lastIndexOf(".") > 0 ? n.slice(0, n.lastIndexOf(".")) : n);

/** Finds the .json that belongs to a picture, among those in its folder. */
export function sidecars(jsons: string[]): (name: string) => string | undefined {
  const exact = new Map<string, string>();
  /** By the name up to any of its dots ("a.HEIC.supplemental" → "a", "a.heic"). */
  const start = new Map<string, string>();
  const put = (m: Map<string, string>, k: string, v: string) => void (m.has(k) || m.set(k, v));
  for (const j of jsons) {
    const [b, k] = numbered(j.replace(/\.json$/i, ""));
    put(exact, `${k}|${b}`, j);
    for (let i = b.indexOf("."); i > 0; i = b.indexOf(".", i + 1)) put(start, `${k}|${b.slice(0, i).toLowerCase()}`, j);
  }
  const find = (n: string, k: number) => {
    const full = `${n}.supplemental-metadata`;
    for (let l = full.length; l >= Math.min(n.length, 40); l--) {
      const j = exact.get(`${k}|${full.slice(0, l)}`);
      if (j) return j;
    }
  };
  return (name) => {
    const [plain, k] = numbered(name);
    const own = find(name, 0) || (k ? find(plain, k) : undefined);
    if (own) return own;
    // Edited in Google Photos ("-edited", in your language): the original's.
    const e = /^(.+)-\p{L}+(\.[^.]+)$/u.exec(plain);
    const of = e && (find(e[1] + e[2], k) || start.get(`${k}|${e[1].toLowerCase()}`));
    // The video of a live photo: the photo's.
    return of || start.get(`${k}|${stem(plain).toLowerCase()}`);
  };
}

const finite = (g?: { latitude?: number; longitude?: number }): [number, number] | undefined => {
  const a = Number(g?.latitude), b = Number(g?.longitude);
  return Number.isFinite(a) && Number.isFinite(b) && (a || b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 ? [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5] : undefined;
};
const tidy = (s: string) => s.replace(/[\0-\x1f]/g, " ").replace(/[/\\]/g, "-").trim().slice(0, 80).trim();

/** The .json files worth reading: those next to pictures. */
export function jsonsToRead<E extends Entry>(entries: E[]): E[] {
  const dirs = new Set(entries.filter((e) => isMedia(e.path)).map((e) => dirOf(e.path)));
  return entries.filter((e) => isJson(e.path) && dirs.has(dirOf(e.path)) && e.size < 200_000);
}

export function sortOut<E extends Entry>(entries: E[], jsons: Map<string, Sidecar>): Found<E> {
  const dirs = new Map<string, { media: E[]; side: string[]; album?: string }>();
  for (const e of entries) {
    const d = dirOf(e.path);
    let x = dirs.get(d);
    if (!x) dirs.set(d, (x = { media: [], side: [] }));
    if (isMedia(e.path)) x.media.push(e);
    const j = isJson(e.path) && jsons.get(e.path);
    if (!j) continue;
    if (j.photoTakenTime) x.side.push(base(e.path));
    else if (typeof j.title === "string") x.album = j.title;
  }
  // Google Photos' part of the export (it can hold other Google services too).
  const roots = new Set([...dirs].filter(([, x]) => x.side.length).map(([d]) => dirOf(d)));
  const prefixes = new Map<string, number>();
  const yearOf = (d: string) => YEAR.exec(base(d));
  for (const [d, x] of dirs) if (roots.has(dirOf(d)) && x.media.length && x.album === undefined) {
    const m = yearOf(d);
    if (m) prefixes.set(m[1], (prefixes.get(m[1]) || 0) + 1);
  }

  const out = new Map<string, Item<E> & { j?: Sidecar; albums: Set<string> }>();
  for (const [d, x] of dirs) {
    if (!roots.has(dirOf(d))) continue;
    const m = yearOf(d);
    const year = KNOWN_YEAR.exec(base(d))?.[2] || (m && x.album === undefined && prefixes.get(m[1])! > 1 ? m[2] : "");
    const album = year || /^untitled(\(\d+\))?$/i.test(base(d)) || x.album === "" ? "" : tidy(x.album ?? numbered(base(d))[0]);
    const side = sidecars(x.side);
    for (const e of x.media) {
      const name = base(e.path);
      const s = side(name);
      const j = s ? jsons.get(`${d}/${s}`) : undefined;
      // The same picture in its year and in an album has the same bytes.
      const id = `${numbered(name)[0].toLowerCase()}|${e.size}|${e.crc}`;
      let it = out.get(id);
      if (!it) out.set(id, (it = { entry: e, name, more: [], year: "", albums: new Set() }));
      if (year) it.year = year;
      if (album) it.albums.add(album);
      if (j && !it.j) it.j = j;
    }
  }

  const found: Found<E> = { items: [], albums: [], trashed: 0, locked: 0 };
  const albums = new Set<string>();
  for (const { j, albums: a, ...it } of out.values()) {
    if (j?.trashed) { found.trashed++; continue; }
    if (j?.inLockedFolder) { found.locked++; continue; }
    const t = j?.photoTakenTime?.timestamp;
    if (t && Number.isFinite(+t) && +t !== 0) it.taken = +t * 1000;
    it.gps = finite(j?.geoData) || finite(j?.geoDataExif);
    if (j?.description?.trim()) it.note = j.description.trim().slice(0, 300);
    if (j?.favorited) it.fav = true;
    // Google cuts long names; the full one is in the .json.
    const [plain] = numbered(it.name);
    const title = j?.title && tidy(j.title);
    if (title && title.length > plain.length && title.startsWith(stem(plain)) && categoryOf(title) === categoryOf(plain) && stem(plain).length > 40) it.name = title;
    if (!it.year && it.taken) it.year = String(new Date(it.taken).getFullYear());
    const [first, ...more] = [...a].sort((x, y) => x.localeCompare(y));
    it.album = first;
    it.more = more;
    a.forEach((x) => albums.add(x));
    found.items.push(it);
  }
  found.albums = [...albums].sort((x, y) => x.localeCompare(y));
  found.items.sort((x, y) => (x.taken || 0) - (y.taken || 0));
  return found;
}

/** When it was taken: the camera's own clock when Google agrees up to the time zone, else Google's
 *  (a date set in Google Photos, or a picture without one). */
export function whenTaken(google: number | undefined, camera: number | undefined) {
  if (google === undefined) return camera;
  return camera !== undefined && Math.abs(google - camera) <= 26 * 3600_000 ? camera : google;
}
