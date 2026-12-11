import { formatDate } from "./dates";
/**
 * Search: filters plus a small "smart phrase" parser, e.g.
 *   "videos last week over 500mb"  "pdf from march"  "#college notes"  "starred photos 2025"
 * Pure functions only (no DOM), so they can be tested on their own.
 */
import type { Category } from "./types";

export interface Filters {
  cats: Category[];
  exts: string[];
  /** Upload time range [from, to) in ms. */
  from?: number;
  to?: number;
  timeLabel?: string;
  minSize?: number;
  maxSize?: number;
  tags: string[];
  fav?: boolean;
  offline?: boolean;
}

export interface ParsedPart {
  kind: "cat" | "ext" | "time" | "size" | "tag" | "fav";
  label: string;
  /** Character span in the original query, so a chip can remove its words. */
  start: number;
  end: number;
}

export interface Parsed {
  words: string[];
  filters: Filters;
  parts: ParsedPart[];
}

export const emptyFilters = (): Filters => ({ cats: [], exts: [], tags: [] });

const KB = 1024;
const UNITS: Record<string, number> = { b: 1, k: KB, kb: KB, m: KB ** 2, mb: KB ** 2, g: KB ** 3, gb: KB ** 3, t: KB ** 4, tb: KB ** 4 };

const CAT_WORDS: Record<string, Category> = {
  photo: "photo", photos: "photo", image: "photo", images: "photo", picture: "photo", pictures: "photo", pic: "photo", pics: "photo",
  video: "video", videos: "video", movie: "video", movies: "video", clip: "video", clips: "video",
  audio: "audio", audios: "audio", music: "audio", song: "audio", songs: "audio", voice: "audio",
  documents: "document", document: "document", docs: "document",
  archive: "archive", archives: "archive", compressed: "archive",
};

export const KNOWN_EXTS = [
  "pdf", "mp4", "mkv", "webm", "mov", "avi", "zip", "rar", "7z", "jpg", "jpeg", "png", "gif", "webp", "heic",
  "mp3", "m4a", "ogg", "opus", "wav", "flac", "txt", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "apk",
  "iso", "srt", "epub", "exe", "json",
];

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const SHORT_MONTHS = MONTHS.map((m) => m.slice(0, 3));
const FAV_WORDS = ["starred", "star", "favorite", "favorites", "favourite", "favourites", "fav", "favs"];
const STOP_WORDS = ["file", "files", "my", "all", "show", "me", "the", "find", "search"];

function monthIndex(w: string): number {
  const full = MONTHS.indexOf(w);
  if (full >= 0) return full;
  const i = SHORT_MONTHS.indexOf(w);
  return i >= 0 && w !== "may" ? i : w === "sept" ? 8 : i;
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const addDays = (t: number, n: number) => {
  const d = new Date(t);
  d.setDate(d.getDate() + n);
  return d.getTime();
};
/** Weeks start on Monday. */
function startOfWeek(now: Date) {
  const day = (now.getDay() + 6) % 7;
  return addDays(startOfDay(now), -day);
}
const fmtDay = (t: number) => formatDate(t, "en-GB", { day: "numeric", month: "short" });
const monthName = (m: number) => MONTHS[m][0].toUpperCase() + MONTHS[m].slice(1);

export function fmtBytes(n: number) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${Number.isInteger(n) ? n : n.toFixed(1)} ${u[i]}`;
}

interface Tok {
  w: string;
  start: number;
  end: number;
}

/** Turn a typed query into words + filters. `now` is injectable for tests. */
export function parseQuery(query: string, now = new Date()): Parsed {
  const toks: Tok[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(query))) toks.push({ w: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });

  const filters = emptyFilters();
  const parts: ParsedPart[] = [];
  const words: string[] = [];
  const nowT = now.getTime();
  const used = new Set<number>();
  const take = (i: number, n: number, kind: ParsedPart["kind"], label: string) => {
    for (let k = i; k < i + n; k++) used.add(k);
    parts.push({ kind, label, start: toks[i].start, end: toks[i + n - 1].end });
  };
  const w = (i: number) => toks[i]?.w ?? "";
  const setTime = (from: number, to: number, label: string) => {
    filters.from = from;
    filters.to = to;
    filters.timeLabel = label;
  };

  // Parses a size at token i: "500mb", "500 mb", "1.5gb", "2g". Returns [bytes, tokensUsed].
  const sizeAt = (i: number): [number, number] | null => {
    const one = /^(\d+(?:\.\d+)?)(b|k|kb|m|mb|g|gb|t|tb)\+?$/.exec(w(i));
    if (one) return [parseFloat(one[1]) * UNITS[one[2]], 1];
    const num = /^(\d+(?:\.\d+)?)$/.exec(w(i));
    const unit = /^(b|k|kb|m|mb|g|gb|t|tb)$/.exec(w(i + 1));
    if (num && unit) return [parseFloat(num[1]) * UNITS[unit[1]], 2];
    return null;
  };

  // Parses a month (+ optional year) at token i. Returns [from, to, label, tokensUsed].
  const monthAt = (i: number, requireYear: boolean): [number, number, string, number] | null => {
    const mi = monthIndex(w(i));
    if (mi < 0) return null;
    const yr = /^(19|20)\d{2}$/.test(w(i + 1)) ? Number(w(i + 1)) : null;
    if (requireYear && yr === null) return null;
    let year = yr ?? now.getFullYear();
    if (yr === null && mi > now.getMonth()) year -= 1; // "march" in November = this March; in February = last March
    const from = new Date(year, mi, 1).getTime();
    const to = new Date(year, mi + 1, 1).getTime();
    return [from, to, `${monthName(mi)} ${year}`, yr === null ? 1 : 2];
  };

  for (let i = 0; i < toks.length; i++) {
    if (used.has(i)) continue;
    const a = w(i), b = w(i + 1), c = w(i + 2);

    // ---- time --------------------------------------------------------------
    if (a === "today") { setTime(startOfDay(now), addDays(startOfDay(now), 1), "Uploaded today"); take(i, 1, "time", "Uploaded today"); continue; }
    if (a === "yesterday") { const s = addDays(startOfDay(now), -1); setTime(s, startOfDay(now), "Uploaded yesterday"); take(i, 1, "time", "Uploaded yesterday"); continue; }
    if ((a === "this" || a === "last" || a === "past") && ["week", "month", "year"].includes(b)) {
      let from: number, to: number;
      if (b === "week") {
        const s = startOfWeek(now);
        [from, to] = a === "this" ? [s, addDays(startOfDay(now), 1)] : [addDays(s, -7), s];
      } else if (b === "month") {
        const s = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
        [from, to] = a === "this" ? [s, addDays(startOfDay(now), 1)] : [new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), s];
      } else {
        const s = new Date(now.getFullYear(), 0, 1).getTime();
        [from, to] = a === "this" ? [s, addDays(startOfDay(now), 1)] : [new Date(now.getFullYear() - 1, 0, 1).getTime(), s];
      }
      const label = `Uploaded ${fmtDay(from)} – ${fmtDay(addDays(to, -1))}`;
      setTime(from, to, label);
      take(i, 2, "time", label);
      continue;
    }
    if ((a === "last" || a === "past") && /^\d+$/.test(b) && /^(days?|weeks?|months?)$/.test(c)) {
      const n = Number(b);
      const days = c.startsWith("day") ? n : c.startsWith("week") ? n * 7 : n * 30;
      const from = addDays(startOfDay(now), -days + 1);
      const label = `Uploaded in the last ${n} ${c.replace(/s?$/, n === 1 ? "" : "s")}`;
      setTime(from, addDays(startOfDay(now), 1), label);
      take(i, 3, "time", label);
      continue;
    }
    if (["from", "in", "during"].includes(a)) {
      const mo = monthAt(i + 1, false);
      if (mo) { setTime(mo[0], mo[1], `Uploaded in ${mo[2]}`); take(i, 1 + mo[3], "time", `Uploaded in ${mo[2]}`); continue; }
      if (/^(19|20)\d{2}$/.test(b)) {
        const y = Number(b);
        setTime(new Date(y, 0, 1).getTime(), new Date(y + 1, 0, 1).getTime(), `Uploaded in ${y}`);
        take(i, 2, "time", `Uploaded in ${y}`);
        continue;
      }
    }
    if (a === "before" || a === "after") {
      const mo = monthAt(i + 1, false);
      const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(b);
      let t: number | null = null, n = 0, label = "";
      if (mo) { t = a === "before" ? mo[0] : mo[1]; n = mo[3]; label = mo[2]; }
      else if (iso) { t = new Date(+iso[1], +iso[2] - 1, +iso[3] + (a === "after" ? 1 : 0)).getTime(); n = 1; label = fmtDay(new Date(+iso[1], +iso[2] - 1, +iso[3]).getTime()); }
      else if (/^(19|20)\d{2}$/.test(b)) { const y = Number(b); t = a === "before" ? new Date(y, 0, 1).getTime() : new Date(y + 1, 0, 1).getTime(); n = 1; label = b; }
      if (t !== null) {
        if (a === "before") { filters.to = t; filters.from ??= 0; } else { filters.from = t; filters.to ??= addDays(nowT, 1); }
        filters.timeLabel = `Uploaded ${a} ${label}`;
        take(i, 1 + n, "time", filters.timeLabel);
        continue;
      }
    }
    // "march 2026" (a month only counts as a date with a year, so "report march" stays text)
    { const mo = monthAt(i, true); if (mo) { setTime(mo[0], mo[1], `Uploaded in ${mo[2]}`); take(i, mo[3], "time", `Uploaded in ${mo[2]}`); continue; } }

    // ---- size --------------------------------------------------------------
    const over = ["over", "above", ">", ">=", "min"].includes(a) ? 1 : (["bigger", "larger", "more", "greater"].includes(a) && b === "than") ? 2 : 0;
    const under = ["under", "below", "<", "<=", "max"].includes(a) ? 1 : (["smaller", "less"].includes(a) && b === "than") ? 2 : 0;
    if (over || under) {
      const s = sizeAt(i + (over || under));
      if (s) {
        const label = `${over ? "Over" : "Under"} ${fmtBytes(s[0])}`;
        if (over) filters.minSize = s[0]; else filters.maxSize = s[0];
        take(i, (over || under) + s[1], "size", label);
        continue;
      }
    }
    { const s = sizeAt(i); if (s && /\+$/.test(toks[i + s[1] - 1].w)) { filters.minSize = s[0]; take(i, s[1], "size", `Over ${fmtBytes(s[0])}`); continue; } }
    if ((a === "large" || a === "big") ) { filters.minSize = 100 * KB ** 2; take(i, b === "files" ? 2 : 1, "size", "Over 100 MB"); continue; }
    if (a === "huge") { filters.minSize = KB ** 3; take(i, b === "files" ? 2 : 1, "size", "Over 1 GB"); continue; }
    if (a === "small" || a === "tiny") { filters.maxSize = 10 * KB ** 2; take(i, b === "files" ? 2 : 1, "size", "Under 10 MB"); continue; }

    // ---- kind, extension, tags, starred ------------------------------------
    if (a.startsWith("#") && a.length > 1) { const tag = a.slice(1); filters.tags.push(tag); take(i, 1, "tag", `#${tag}`); continue; }
    if (FAV_WORDS.includes(a)) { filters.fav = true; take(i, 1, "fav", "Starred"); continue; }
    if (CAT_WORDS[a]) {
      const cat = CAT_WORDS[a];
      if (!filters.cats.includes(cat)) filters.cats.push(cat);
      take(i, 1, "cat", { photo: "Photos", video: "Videos", audio: "Audio", document: "Documents", archive: "Archives", other: "Other" }[cat]);
      continue;
    }
    const ext = a.replace(/^\./, "").replace(/s$/, "");
    if (KNOWN_EXTS.includes(a.replace(/^\./, "")) || (a.endsWith("s") && KNOWN_EXTS.includes(ext))) {
      const e = KNOWN_EXTS.includes(a.replace(/^\./, "")) ? a.replace(/^\./, "") : ext;
      const norm = e === "jpeg" ? "jpg" : e;
      if (!filters.exts.includes(norm)) filters.exts.push(norm);
      take(i, 1, "ext", `.${norm.toUpperCase()} only`);
      continue;
    }
    if (STOP_WORDS.includes(a)) { used.add(i); continue; }
    words.push(a);
    used.add(i);
  }
  return { words, filters, parts };
}

/** Remove one parsed chip's words from the query text. */
export function removePart(query: string, part: ParsedPart) {
  return (query.slice(0, part.start) + query.slice(part.end)).replace(/\s+/g, " ").trim();
}

export function mergeFilters(a: Filters, b: Filters): Filters {
  return {
    cats: [...new Set([...a.cats, ...b.cats])],
    exts: [...new Set([...a.exts, ...b.exts])],
    from: b.from ?? a.from,
    to: b.to ?? a.to,
    timeLabel: b.timeLabel ?? a.timeLabel,
    minSize: b.minSize ?? a.minSize,
    maxSize: b.maxSize ?? a.maxSize,
    tags: [...new Set([...a.tags, ...b.tags])],
    fav: a.fav || b.fav,
    offline: a.offline || b.offline,
  };
}

export const hasFilters = (f: Filters) =>
  !!(f.cats.length || f.exts.length || f.from !== undefined || f.to !== undefined || f.minSize !== undefined || f.maxSize !== undefined || f.tags.length || f.fav || f.offline);

export interface Searchable {
  name: string;
  folder: string;
  category: Category;
  size: number;
  date: number;
  fav: boolean;
  tags?: string[];
  note?: string;
  offline?: boolean;
}

export function matches(f: Searchable, filters: Filters, words: string[]): boolean {
  if (filters.cats.length && !filters.cats.includes(f.category)) return false;
  if (filters.exts.length) {
    const e = (/\.([a-z0-9]+)$/i.exec(f.name)?.[1] || "").toLowerCase();
    if (!filters.exts.includes(e === "jpeg" ? "jpg" : e)) return false;
  }
  if (filters.from !== undefined && f.date < filters.from) return false;
  if (filters.to !== undefined && f.date >= filters.to) return false;
  if (filters.minSize !== undefined && f.size < filters.minSize) return false;
  if (filters.maxSize !== undefined && f.size > filters.maxSize) return false;
  if (filters.fav && !f.fav) return false;
  if (filters.offline && !f.offline) return false;
  const tags = (f.tags || []).map((t) => t.toLowerCase());
  if (filters.tags.some((t) => !tags.includes(t.toLowerCase()))) return false;
  if (words.length) {
    const hay = `${f.name} ${f.folder} ${tags.map((t) => "#" + t).join(" ")} ${f.note || ""}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) return false;
  }
  return true;
}

export function normTag(t: string) {
  return t.trim().replace(/^#+/, "").replace(/[\s,]+/g, "-").toLowerCase().slice(0, 24);
}
