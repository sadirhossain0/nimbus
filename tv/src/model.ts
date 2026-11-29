/**
 * The media library: turns stored files into titles (movies and shows) with episodes,
 * artwork, subtitles and watch progress.
 *
 * Layout in the Telegram channel (folders are Nimbus folders, kept in each file's caption):
 *   /Movies/<Title (Year)>/<file>          /TV Series/<Show>/Season 1/<file>          /Anime/<Show>/<file>
 * Anything else (e.g. /Downloads from the downloader bot) shows under "Unsorted" until moved.
 * Artwork and trickplay sheets live in /.art and point at their video with meta "as".
 */
import { baseName } from "@core/meta";
import type { AssetInfo, CloudFile } from "@core/types";
import { isVideoName, parseName, seasonFromFolder, subtitleLanguage, titleFromFolder } from "./parse";
import type { Progress } from "./progress";

type Position = Progress;

export type Cat = "movies" | "series" | "anime" | "unsorted";

export const CATS: { key: Exclude<Cat, "unsorted">; label: string; folder: string }[] = [
  { key: "movies", label: "Movies", folder: "/Movies" },
  { key: "series", label: "TV Series", folder: "/TV Series" },
  { key: "anime", label: "Anime", folder: "/Anime" },
];

export const ART_FOLDER = "/.art";

export interface Asset {
  file: CloudFile;
  info: AssetInfo;
}

export interface Art {
  thumb?: CloudFile;
  backdrop?: CloudFile;
  trick: Asset[];
  subs: Asset[];
}

export interface Video {
  file: CloudFile;
  /** Stable id used by artwork: md.id, or the file key. */
  ref: string;
  season?: number;
  episode?: number;
  name: string;
  art: Art;
  /** Subtitle files stored next to the video. */
  sidecars: { file: CloudFile; lang: string; label: string }[];
  progress?: Position;
}

export interface Title {
  id: string;
  cat: Cat;
  name: string;
  year?: number;
  kind: "movie" | "show";
  videos: Video[];
  seasons: number[];
  added: number;
  /** Most recent watch activity in this title. */
  lastWatched: number;
}

function catOf(folder: string): Cat {
  const top = folder.split("/").filter(Boolean)[0]?.toLowerCase() || "";
  if (/^(movies?|films?)$/.test(top)) return "movies";
  if (/^(tv ?series|tv ?shows?|series|shows|tv)$/.test(top)) return "series";
  if (/^anime$/.test(top)) return "anime";
  return "unsorted";
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Merge the position saved on this device with the one synced through Telegram (newest wins). */
function progressOf(file: CloudFile, localAll: Record<string, Progress>): Position | undefined {
  const local = localAll[file.key];
  const wp = file.parts[0]?.meta?.wp;
  const remote = wp ? { t: wp[0], d: wp[1], at: wp[2] } : undefined;
  if (!local) return remote;
  if (!remote) return local;
  return (remote.at || 0) > (local.at || 0) ? remote : local;
}

export const isFinished = (p?: Position) => !!p && p.d > 0 && (p.t / p.d > 0.92 || p.d - p.t < 30);
export const isStarted = (p?: Position) => !!p && p.t > 20 && !isFinished(p);

export function buildLibrary(files: CloudFile[], localProgress: Record<string, Progress> = {}): Title[] {
  const live = files.filter((f) => !f.trashed);

  // Artwork and subtitle assets, by the video they belong to.
  const assets = new Map<string, Asset[]>();
  for (const f of live) {
    const as = f.parts[0]?.meta?.as;
    if (!as) continue;
    if (!assets.has(as.of)) assets.set(as.of, []);
    assets.get(as.of)!.push({ file: f, info: as });
  }

  // Loose subtitle files, by folder.
  const subsByFolder = new Map<string, CloudFile[]>();
  for (const f of live) {
    if (f.parts[0]?.meta?.as || !/\.(srt|vtt)$/i.test(f.name)) continue;
    if (!subsByFolder.has(f.folder)) subsByFolder.set(f.folder, []);
    subsByFolder.get(f.folder)!.push(f);
  }

  const titles = new Map<string, Title>();
  for (const f of live) {
    if (f.parts[0]?.meta?.as) continue;
    if (f.folder.startsWith("/.")) continue;
    if (!(f.category === "video" || isVideoName(f.name))) continue;
    if (f.missing.length && f.partCount > 1 && f.missing.length === f.partCount) continue;

    const cat = catOf(f.folder);
    const md = f.parts[0]?.meta?.md || {};
    const parsed = parseName(f.name);
    const segs = f.folder.split("/").filter(Boolean);
    // Folder right under the category names the title ("/TV Series/Dark/Season 1" → "Dark").
    const titleFolder = cat !== "unsorted" ? segs[1] : undefined;
    const fromFolder = titleFolder ? titleFromFolder(titleFolder) : undefined;
    const seasonFolder = segs.length > 2 ? seasonFromFolder(segs[segs.length - 1]) : undefined;

    const season = md.s ?? parsed.season ?? seasonFolder;
    const episode = md.e ?? parsed.episode;
    const isEpisode = episode !== undefined && (cat !== "movies");
    const kind: Title["kind"] = cat === "series" || cat === "anime" || isEpisode ? "show" : "movie";
    const name = md.t || (kind === "show" ? fromFolder?.title || parsed.title : fromFolder?.title || parsed.title) || f.name;
    const year = md.y ?? (kind === "movie" ? fromFolder?.year ?? parsed.year : fromFolder?.year);

    const id = kind === "movie" ? `${cat}:m:${norm(name)}:${year || ""}:${md.id || f.key}` : `${cat}:s:${norm(name)}`;
    let t = titles.get(id);
    if (!t) {
      t = { id, cat, name, year, kind, videos: [], seasons: [], added: f.date, lastWatched: 0 };
      titles.set(id, t);
    }
    t.added = Math.max(t.added, f.date);
    if (!t.year && year) t.year = year;

    const ref = md.id || f.key;
    const list = [...(assets.get(ref) || []), ...(md.id ? assets.get(f.key) || [] : [])];
    const art: Art = { trick: [], subs: [] };
    for (const a of list) {
      if (a.info.k === "thumb") art.thumb = a.file;
      else if (a.info.k === "backdrop") art.backdrop = a.file;
      else if (a.info.k === "trick") art.trick.push(a);
      else if (a.info.k === "sub") art.subs.push(a);
    }
    art.trick.sort((a, b) => (a.info.i || 0) - (b.info.i || 0));

    const base = f.name.replace(/\.[^.]+$/, "").toLowerCase();
    const sidecars = (subsByFolder.get(f.folder) || [])
      .filter((s) => {
        const sb = s.name.toLowerCase();
        // Same base name, or the only video in its folder.
        return sb.startsWith(base) || live.filter((x) => x.folder === f.folder && (x.category === "video" || isVideoName(x.name))).length === 1;
      })
      .map((s) => ({ file: s, ...subtitleLanguage(s.name) }));

    const progress = progressOf(f, localProgress);
    if (progress?.at) t.lastWatched = Math.max(t.lastWatched, progress.at);
    t.videos.push({
      file: f, ref, season: kind === "show" ? season ?? 1 : undefined, episode: kind === "show" ? episode : undefined,
      name: md.en || parsed.episodeName || (kind === "show" ? (episode !== undefined ? `Episode ${episode}` : baseName(f.name)) : name),
      art, sidecars, progress,
    });
  }

  for (const t of titles.values()) {
    t.videos.sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 1e9) - (b.episode ?? 1e9) || a.file.name.localeCompare(b.file.name));
    t.seasons = [...new Set(t.videos.map((v) => v.season).filter((s): s is number => s !== undefined))].sort((a, b) => a - b);
  }
  return [...titles.values()].sort((a, b) => b.added - a.added);
}

export interface Up {
  video: Video;
  /** resume: continue this video · next: the episode after the last one finished · start: from the top · done: all watched */
  how: "resume" | "next" | "start" | "done";
}

/** Where to pick up a title. */
export function nextUp(t: Title): Up {
  const watched = t.videos.filter((v) => v.progress?.at).sort((a, b) => (b.progress!.at || 0) - (a.progress!.at || 0));
  const last = watched[0];
  if (!last) return { video: t.videos[0], how: "start" };
  if (isStarted(last.progress)) return { video: last, how: "resume" };
  if (isFinished(last.progress)) {
    const i = t.videos.indexOf(last);
    for (let j = i + 1; j < t.videos.length; j++) if (!isFinished(t.videos[j].progress)) return { video: t.videos[j], how: "next" };
    return { video: t.videos[0], how: "done" };
  }
  return { video: last, how: "start" };
}

/** The "Continue watching" row: unfinished videos and next episodes, most recent first. */
export function continueWatching(titles: Title[]) {
  const out: { title: Title; up: Up }[] = [];
  for (const t of titles) {
    if (!t.lastWatched) continue;
    const up = nextUp(t);
    if (up.how === "resume" || up.how === "next") out.push({ title: t, up });
  }
  return out.sort((a, b) => b.title.lastWatched - a.title.lastWatched);
}

export function episodeLabel(v: Video) {
  if (v.episode === undefined) return "";
  return `S${v.season ?? 1}:E${v.episode}`;
}

export function fmtDuration(sec: number) {
  if (!sec || !isFinite(sec)) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

export function fmtTime(sec: number) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return (h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`) + `:${String(s).padStart(2, "0")}`;
}
