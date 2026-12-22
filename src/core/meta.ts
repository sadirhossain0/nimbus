import { APP_NAME, META_TAG } from "../config";
import type { Category, CloudFile, FileMeta, RawItem } from "./types";

export function normPath(p: string | undefined): string {
  const parts = (p || "/").split("/").map((s) => s.trim()).filter(Boolean);
  return "/" + parts.join("/");
}

export function joinPath(a: string, b: string) {
  return normPath(`${a}/${b}`);
}

export function parentPath(p: string) {
  const parts = normPath(p).split("/").filter(Boolean);
  parts.pop();
  return "/" + parts.join("/");
}

export function baseName(p: string) {
  const parts = normPath(p).split("/").filter(Boolean);
  return parts[parts.length - 1] || "";
}

export function isUnder(path: string, folder: string) {
  const a = normPath(path);
  const b = normPath(folder);
  return a === b || (b === "/" ? true : a.startsWith(b + "/"));
}

/** Shared libraries' channels are named "<name> · Nimbus TV": how a friend's app finds them among their chats. */
export const SHARE_SUFFIX = ` · ${APP_NAME}`;
/** A shared space's group name ends with this. */
export const SPACE_SUFFIX = ` · ${APP_NAME} space`;
/** The channel on a second Telegram account that holds a copy of a library is named this, then whose it is. */
export const COPY_TITLE = `${APP_NAME} copy · `;
/** A watch party's group name ends with this. */
export const PARTY_SUFFIX = ` · ${APP_NAME} party`;

/** Caption = short readable lines + the JSON metadata line (always kept whole, always last). */
export function buildCaption(displayName: string, meta: FileMeta): string {
  const json = META_TAG + JSON.stringify(meta);
  let head: string;
  if (meta.k === "folder") {
    head = `📁 ${meta.p}`;
  } else if (meta.k === "prefs") {
    // A text message (up to 4096 characters), so the whole line always fits.
    const when = meta.pf ? new Date(meta.pf.at).toISOString().slice(0, 16).replace("T", " ") : "";
    return `⚙️ ${APP_NAME} settings backup ${when} UTC${meta.pf?.dev ? ` · ${meta.pf.dev}` : ""}\nRestore it in the app's Settings, under Backup & restore.\n${json}`;
  } else if (meta.k === "links") {
    // A text message (up to 4096 characters), pinned so the upload bot can read it.
    return `🔗 ${APP_NAME} upload links. The app keeps this list pinned; don't unpin or delete it.\n${json}`;
  } else if (meta.k === "profiles") {
    // A text message (up to 4096 characters).
    return `👤 ${APP_NAME} profiles. The app keeps this list; don't delete it.\n${json}`;
  } else if (meta.k === "mylist") {
    // A text message (up to 4096 characters).
    return `📌 ${APP_NAME} My List of one profile. The app keeps this list; don't delete it.\n${json}`;
  } else if (meta.k === "share") {
    // A text message (up to 4096 characters).
    return `🎬 ${APP_NAME} shared library “${meta.sd?.n || ""}”. The app keeps this; don't delete it (Stop sharing in the app instead).\n${json}`;
  } else if (meta.k === "about") {
    // The first message of a shared library's channel (pinned): what friends see when they open it in Telegram.
    return `🎬 ${meta.o ? `${meta.o} shares` : "Shared"} “${meta.n || ""}” with you. Watch it in ${APP_NAME}, signed in with this Telegram account: it shows up in your library.\n${json}`;
  } else if (meta.k === "vault") {
    head = "🔐 Nimbus private vault key (encrypted). Don't delete this message: without it, vault files can't be opened.";
  } else if (meta.vk) {
    // Vault file: nothing readable about it outside the app.
    head = "🔒 Encrypted file";
    if ((meta.c || 1) > 1) head += ` · part ${(meta.i || 0) + 1}/${meta.c}`;
  } else {
    head = `📄 ${displayName}`;
    if ((meta.c || 1) > 1) head += ` · part ${(meta.i || 0) + 1}/${meta.c}`;
    head += `\n📂 ${meta.p}`;
    if (meta.tg?.length) head += `\n🏷 ${meta.tg.map((t) => "#" + t).join(" ")}`;
  }
  const room = 1000 - json.length - 1;
  if (room <= 0) return json;
  if (head.length > room) head = head.slice(0, room - 1) + "…";
  return `${head}\n${json}`;
}

/** Telegram captions are limited to 1024 characters; the metadata line must fit whole. */
export const CAPTION_META_MAX = 1000;

export function metaFits(meta: FileMeta) {
  return META_TAG.length + JSON.stringify(meta).length <= CAPTION_META_MAX;
}

export function parseCaption(text: string | undefined | null): FileMeta | null {
  if (!text) return null;
  const i = text.lastIndexOf(META_TAG);
  if (i < 0) return null;
  try {
    const meta = JSON.parse(text.slice(i + META_TAG.length).trim());
    if (meta && meta.v === 1) {
      meta.p = normPath(meta.p);
      return meta as FileMeta;
    }
  } catch {
    /* not ours */
  }
  return null;
}

const EXT: Record<Category, string[]> = {
  photo: ["jpg", "jpeg", "png", "gif", "webp", "bmp", "heic", "heif", "avif", "svg", "tif", "tiff"],
  video: ["mp4", "mkv", "webm", "mov", "avi", "m4v", "3gp", "flv", "wmv", "ts", "mpg", "mpeg"],
  audio: ["mp3", "m4a", "aac", "ogg", "oga", "opus", "wav", "flac", "wma", "amr"],
  document: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv", "rtf", "odt", "ods", "odp", "epub", "json", "xml", "html", "htm", "log", "srt", "vtt"],
  archive: ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst"],
  other: [],
};

export function extOf(name: string) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name || "");
  return m ? m[1].toLowerCase() : "";
}

export function categoryOf(name: string, mime = ""): Category {
  const ext = extOf(name);
  for (const cat of ["photo", "video", "audio", "archive", "document"] as Category[]) {
    if (EXT[cat].includes(ext)) return cat;
  }
  if (mime.startsWith("image/")) return "photo";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf" || mime.startsWith("text/")) return "document";
  if (/zip|rar|7z|tar|gzip|compressed/.test(mime)) return "archive";
  return "other";
}

const MIME: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", bmp: "image/bmp",
  svg: "image/svg+xml", avif: "image/avif", heic: "image/heic",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mkv: "video/x-matroska", mov: "video/quicktime",
  avi: "video/x-msvideo", "3gp": "video/3gpp", ts: "video/mp2t",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
  wav: "audio/wav", flac: "audio/flac",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json",
  html: "text/html", htm: "text/html", xml: "application/xml", log: "text/plain", srt: "text/plain", vtt: "text/vtt",
  zip: "application/zip", rar: "application/vnd.rar", "7z": "application/x-7z-compressed",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  epub: "application/epub+zip", apk: "application/vnd.android.package-archive",
};

export function guessMime(name: string, fallback = "") {
  return MIME[extOf(name)] || fallback || "application/octet-stream";
}

/** The type to store for a picked file: the computer's guess, unless the name says it's a photo,
 *  video or song and the computer thinks otherwise (Linux calls .ts files Qt translations). */
export function fileMime(file: { name: string; type: string }) {
  const known = MIME[extOf(file.name)] || "";
  const media = /^(video|audio|image)\//;
  if (media.test(known) && !media.test(file.type || "")) return known;
  return file.type || guessMime(file.name);
}

/** Group raw Telegram messages into logical files + the folder list. */
export function assemble(items: RawItem[]): { files: CloudFile[]; folders: string[]; versions: CloudFile[] } {
  const folders = new Set<string>(["/"]);
  const singles: CloudFile[] = [];
  const groups = new Map<string, RawItem[]>();
  // Two devices answering the upload bot at once can store the same sent file twice: one file, the
  // oldest copy read, the other kept with it (moved and deleted together).
  const sent = new Map<string, CloudFile>();

  for (const it of items) {
    const meta = it.meta;
    if (it.folderMarker) {
      if (meta && (!meta.k || meta.k === "folder") && !meta.x) addFolderChain(folders, meta.p);
      continue;
    }
    // Encrypted vault items are only listed (decrypted) inside the vault.
    if (meta?.vk && !it.raw) continue;
    if (meta?.g && (meta.c || 1) > 1) {
      const k = `${it.src}:${meta.g}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(it);
      continue;
    }
    const sentKey = meta?.ul ? `${it.src}:${meta.ul.g}:${meta.ul.m}` : "";
    const twin = sentKey ? sent.get(sentKey) : undefined;
    if (twin) {
      const keep = twin.parts[0].id <= it.id;
      const [main, extra] = keep ? [twin.parts[0], it] : [it, twin.parts[0]];
      twin.parts = [main];
      twin.key = `m:${main.src}:${main.id}`;
      twin.extraParts = [...(twin.extraParts || []), extra];
      if (!keep) twin.date = main.date;
      continue;
    }
    const name = meta?.n || it.name;
    const mime = it.mime || guessMime(name);
    singles.push({
      key: `m:${it.src}:${it.id}`,
      src: it.src,
      name,
      // Vault (version 2): pieces are stored a little bigger; the real size is in the encrypted details.
      size: meta?.vk && meta.t !== undefined ? meta.t : it.size,
      mime,
      category: categoryOf(name, mime),
      folder: meta?.p || (it.src === "saved" ? "/Quick Save" : "/"),
      date: it.date,
      hash: meta?.h,
      fav: !!meta?.f,
      trashed: meta?.x,
      tags: meta?.tg || [],
      note: meta?.nt,
      taken: meta?.ct,
      media: it.media,
      lineage: meta?.vl,
      old: meta?.vo,
      rot: meta?.ro,
      geo: meta?.gp,
      from: meta?.ul?.b,
      parts: [it],
      partCount: 1,
      missing: [],
    });
    if (sentKey) sent.set(sentKey, singles[singles.length - 1]);
  }

  const files = singles;
  for (const [k, all] of groups) {
    // An upload interrupted right after a part finished can leave that part stored twice.
    // Read from one copy (the oldest) and keep the others so they move/delete with the file.
    all.sort((a, b) => (a.meta!.i || 0) - (b.meta!.i || 0) || a.id - b.id);
    const parts: RawItem[] = [];
    const extra: RawItem[] = [];
    for (const p of all) (parts.length && parts[parts.length - 1].meta!.i === p.meta!.i ? extra : parts).push(p);
    const first = parts[0];
    const m = first.meta!;
    const count = m.c || parts.length;
    const have = new Set(parts.map((p) => p.meta!.i));
    const missing: number[] = [];
    for (let i = 0; i < count; i++) if (!have.has(i)) missing.push(i);
    const name = m.n || first.name.replace(/\.\d{3}$/, "");
    const mime = guessMime(name, first.mime);
    files.push({
      key: `g:${k}`,
      src: first.src,
      name,
      size: m.t || parts.reduce((s, p) => s + p.size, 0),
      mime,
      category: categoryOf(name, mime),
      folder: m.p,
      date: Math.min(...parts.map((p) => p.date)),
      hash: parts.find((p) => p.meta?.h)?.meta?.h,
      fav: !!m.f,
      trashed: m.x,
      tags: m.tg || [],
      note: m.nt,
      taken: m.ct,
      media: first.media,
      lineage: m.vl,
      old: m.vo,
      rot: m.ro,
      geo: m.gp,
      parts,
      extraParts: extra.length ? extra : undefined,
      partCount: count,
      missing,
    });
  }

  const { shown, versions } = splitVersions(files);
  for (const f of shown) if (!f.trashed) addFolderChain(folders, f.folder);
  shown.sort((a, b) => b.date - a.date);
  return { files: shown, folders: [...folders].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), versions };
}

/** Earlier versions are kept apart from the file list. A lineage whose current file is gone (deleted
 *  by an older app) shows its newest version instead, so nothing is ever hidden for good. */
function splitVersions(all: CloudFile[]) {
  const current = new Set(all.filter((f) => !f.old && f.lineage).map((f) => f.lineage));
  const orphans = new Map<string, CloudFile>();
  for (const f of all) {
    if (!f.old || !f.lineage || current.has(f.lineage)) continue;
    const best = orphans.get(f.lineage);
    if (!best || f.old > best.old!) orphans.set(f.lineage, f);
  }
  const shown: CloudFile[] = [];
  const versions: CloudFile[] = [];
  for (const f of all) {
    if (!f.old) shown.push(f);
    else if (!f.lineage || orphans.get(f.lineage) === f) shown.push({ ...f, old: undefined });
    else versions.push(f);
  }
  return { shown, versions };
}

function addFolderChain(set: Set<string>, path: string) {
  let p = normPath(path);
  while (true) {
    set.add(p);
    if (p === "/") break;
    p = parentPath(p);
  }
}
