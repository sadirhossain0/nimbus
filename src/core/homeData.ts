/**
 * What the home screens show: suggested files and why, counts by type, a status line and search
 * suggestions. Pure functions only (no DOM, no stores), so they can be tested on their own.
 */
import { emptyFilters, matches, parseQuery, type Filters, type Searchable } from "./search";
import type { Category } from "./types";

/** The four home screens. Drive is the default; older saved layouts (Studio, Lightbox) become Drive. */
export type HomeLayout = "drive" | "dashboard" | "types" | "search";
export const HOME_LAYOUTS: HomeLayout[] = ["drive", "dashboard", "types", "search"];
export const asLayout = (v: unknown): HomeLayout => (HOME_LAYOUTS.includes(v as HomeLayout) ? (v as HomeLayout) : "drive");

export interface HomeFile extends Searchable {
  key: string;
  hash?: string;
}

const extOf = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] || "").toLowerCase();

/** Groups for "Browse by type". Each opens a search with these filters. */
export interface TypeGroup {
  key: string;
  label: string;
  /** Short badge text, like a file icon. */
  badge: string;
  cats?: Category[];
  exts?: string[];
}
export const TYPE_GROUPS: TypeGroup[] = [
  { key: "documents", label: "Documents", badge: "DOC", exts: ["doc", "docx", "odt", "rtf", "txt", "md", "ppt", "pptx", "odp", "key", "pages", "epub"] },
  { key: "images", label: "Images", badge: "JPG", cats: ["photo"] },
  { key: "videos", label: "Videos", badge: "MP4", cats: ["video"] },
  { key: "audio", label: "Audio", badge: "MP3", cats: ["audio"] },
  { key: "pdfs", label: "PDFs", badge: "PDF", exts: ["pdf"] },
  { key: "archives", label: "Archives", badge: "ZIP", exts: ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "iso"] },
  { key: "apps", label: "Apps", badge: "APK", exts: ["apk", "aab", "exe", "msi", "dmg", "pkg", "appimage", "deb", "rpm"] },
  { key: "sheets", label: "Sheets", badge: "XLS", exts: ["xls", "xlsx", "csv", "ods", "numbers", "tsv"] },
];

export function typeFilters(g: TypeGroup): Filters {
  return { ...emptyFilters(), cats: [...(g.cats || [])], exts: [...(g.exts || [])] };
}

export function inGroup(f: Pick<HomeFile, "name" | "category">, g: TypeGroup) {
  if (g.cats) return g.cats.includes(f.category);
  return g.exts!.includes(extOf(f.name));
}

/** How many files of each type, in one pass. */
export function typeCounts(files: Pick<HomeFile, "name" | "category">[]): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(TYPE_GROUPS.map((g) => [g.key, 0]));
  for (const f of files) for (const g of TYPE_GROUPS) if (inGroup(f, g)) out[g.key]++;
  return out;
}

/** The badge for one file: "PDF", "XLS", "MP4"… (its extension, or its kind). */
export function badgeFor(f: Pick<HomeFile, "name" | "category">): string {
  const e = extOf(f.name);
  if (e && e.length <= 4) return e === "jpeg" ? "JPG" : e.toUpperCase();
  return { photo: "IMG", video: "VID", audio: "AUD", document: "DOC", archive: "ZIP", other: "FILE" }[f.category];
}

/** Badge colour family, so the same kind of file always looks the same. */
export type Tone = "red" | "green" | "blue" | "purple" | "amber" | "teal" | "pink" | "lime" | "grey";
export function toneFor(f: Pick<HomeFile, "name" | "category">): Tone {
  const e = extOf(f.name);
  if (e === "pdf") return "red";
  if (TYPE_GROUPS[7].exts!.includes(e)) return "green";
  if (TYPE_GROUPS[6].exts!.includes(e)) return "lime";
  if (["ppt", "pptx", "key", "odp"].includes(e)) return "amber";
  if (TYPE_GROUPS[5].exts!.includes(e) || f.category === "archive") return "amber";
  if (f.category === "photo") return "teal";
  if (f.category === "video") return "purple";
  if (f.category === "audio") return "pink";
  if (f.category === "document") return "blue";
  return "grey";
}
export const GROUP_TONE: Record<string, Tone> = { documents: "blue", images: "teal", videos: "purple", audio: "pink", pdfs: "red", archives: "amber", apps: "lime", sheets: "green" };

const DAY = 86_400_000;

/** "Today, 09:14", "Yesterday", "Mon", "12 Dec". */
export function when(t: number, now = Date.now()): string {
  const d = new Date(t);
  const n = new Date(now);
  const startToday = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  if (t >= startToday) return `Today, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (t >= startToday - DAY) return "Yesterday";
  if (t >= startToday - 6 * DAY) return d.toLocaleDateString("en-GB", { weekday: "short" });
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}) });
}

export interface Suggestion<F> {
  file: F;
  /** Why it's here: "Continue · 12 min left", "Opened recently", "Added Yesterday". */
  why: string;
}

/**
 * Suggested files: what you were watching, then what you opened, then the newest uploads.
 * `positions` and `opened` come from this device's history; files not in the library are skipped.
 */
export function suggestions<F extends HomeFile>(
  files: F[],
  positions: Record<string, { t: number; d: number; at: number }>,
  opened: string[],
  limit: number,
  now = Date.now(),
  fmtLeft: (sec: number) => string = (s) => `${Math.max(1, Math.round(s / 60))} min`,
): Suggestion<F>[] {
  const byKey = new Map(files.map((f) => [f.key, f]));
  const out: Suggestion<F>[] = [];
  const seen = new Set<string>();
  const add = (f: F | undefined, why: string) => {
    if (!f || seen.has(f.key) || out.length >= limit) return;
    seen.add(f.key);
    out.push({ file: f, why });
  };
  for (const [k, p] of Object.entries(positions).sort((a, b) => b[1].at - a[1].at)) add(byKey.get(k), `Continue · ${fmtLeft(p.d - p.t)} left`);
  for (const k of opened) add(byKey.get(k), "Opened recently");
  for (const f of [...files].sort((a, b) => b.date - a.date)) add(f, `Added ${when(f.date, now)}`);
  return out;
}

/** "Good morning" / "Good afternoon" / "Good evening". */
export function greeting(hour: number) {
  return hour >= 5 && hour < 12 ? "Good morning" : hour >= 12 && hour < 18 ? "Good afternoon" : "Good evening";
}

/** One line under the greeting: how things stand, in plain words. */
export function statusLine(s: { uploading: number; unfinished: number; backupsBehind: number; offline: boolean; error?: string }): string {
  if (s.error) return "Can't reach Telegram right now.";
  if (s.offline) return "You're offline. Offline files still open.";
  const parts: string[] = [];
  if (s.backupsBehind) parts.push(`${s.backupsBehind} backup${s.backupsBehind > 1 ? "s need" : " needs"} a look.`);
  else parts.push("Everything is backed up.");
  if (s.uploading) parts.push(`${s.uploading} file${s.uploading > 1 ? "s are" : " is"} uploading.`);
  else if (s.unfinished) parts.push(`${s.unfinished} upload${s.unfinished > 1 ? "s" : ""} didn't finish.`);
  return parts.join(" ");
}

/** Space duplicates use: same content (or same name and size), all copies after the first. */
export function duplicateSize(files: Pick<HomeFile, "name" | "size" | "hash">[]): { count: number; size: number } {
  const by = new Map<string, number>();
  let count = 0;
  let size = 0;
  for (const f of files) {
    if (!f.size) continue; // empty files free nothing
    const k = f.hash ? `h:${f.hash}` : `n:${f.name.toLowerCase()}|${f.size}`;
    const n = (by.get(k) || 0) + 1;
    by.set(k, n);
    if (n > 1) {
      count++;
      size += f.size;
    }
  }
  return { count, size };
}

/** Search suggestions for the Search first home: only ones that find something. */
export interface Chip {
  label: string;
  query: string;
}
export function chips(files: HomeFile[], now = new Date(), max = 5): Chip[] {
  const tagCount = new Map<string, number>();
  for (const f of files) for (const t of f.tags || []) tagCount.set(t, (tagCount.get(t) || 0) + 1);
  const topTag = [...tagCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const all: Chip[] = [
    { label: "PDFs from this month", query: "pdf this month" },
    { label: "Photos from this week", query: "photos this week" },
    { label: "Starred", query: "starred" },
    { label: "Large videos", query: "videos over 500mb" },
    { label: "Documents from this year", query: "documents this year" },
    ...(topTag ? [{ label: `Tagged: ${topTag}`, query: `#${topTag}` }] : []),
  ];
  return all
    .filter((c) => {
      const p = parseQuery(c.query, now);
      return files.some((f) => matches(f, p.filters, p.words));
    })
    .slice(0, max);
}
