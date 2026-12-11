/**
 * Album links: a link that shows one folder's photos and videos to anyone you send it to.
 *
 * Each album is its own Telegram channel holding copies of the files. Private (the default) is an
 * invite link: people open it in Telegram. Public gives the channel a random t.me name, which also
 * has a web page (t.me/s/<name>) that opens in any browser without Telegram, so anyone who gets the
 * link, or guesses it, can see the photos.
 *
 * Photos are sent again as real pictures (a gallery in Telegram and on the web page); videos and
 * other files are forwarded as stored. Captions (your notes and tags) never go along.
 *
 * The list of albums is kept in a note in Saved Messages, so every device sees the same list.
 */
import { create } from "zustand";
import { useLibrary } from "./library";
import { readAll } from "./reader";
import { type CloudFile, ShareGoneError } from "./types";

export const NOTE_TAG = "#nimbusalbumlinks";
/** A Telegram message holds 4096 characters. */
const MAX_NOTE = 4000;
/** Telegram's own limit for a picture; bigger ones go over as files. */
const PHOTO_MAX = 10 * 1024 * 1024;
/** What the Telegram library sends as a picture (it decides by the file name). */
const PHOTO_EXT: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png" };

export interface AlbumLink {
  /** Channel id and access hash. */
  id: string;
  hash: string;
  folder: string;
  title: string;
  link: string;
  /** Set while the album is public. */
  username?: string;
  /** When files were last added (newer ones in the folder can be added later). */
  at: number;
  count: number;
}

interface State {
  links: AlbumLink[];
  loaded: boolean;
  /** Why the list couldn't be read (shown until it can). */
  error?: string;
}

export const useAlbumLinks = create<State>(() => ({ links: [], loaded: false }));

// Another account (or the demo) has its own list.
useLibrary.subscribe((s, prev) => {
  if (s.backend !== prev.backend) useAlbumLinks.setState({ links: [], loaded: false });
});

const backendOrThrow = () => {
  const b = useLibrary.getState().backend;
  if (!b?.createAlbum || !b.albumPhotos || !b.albumForward || !b.albumPublic || !b.deleteShare || !b.note || !b.setNote) {
    throw new Error("Album links need your Telegram account.");
  }
  return b as Required<typeof b>;
};

export const albumsSupported = () => {
  const b = useLibrary.getState().backend;
  return !!(b?.createAlbum && b.note);
};

/** Short keys keep the list small enough for one message. */
type Stored = { i: string; h: string; f: string; t: string; l: string; u?: string; a: number; n: number };
const pack = (a: AlbumLink): Stored => ({ i: a.id, h: a.hash, f: a.folder, t: a.title, l: a.link, u: a.username, a: a.at, n: a.count });
const unpack = (s: Stored): AlbumLink => ({ id: s.i, hash: s.h, folder: s.f, title: s.t, link: s.l, username: s.u, at: s.a, count: s.n });

/** Read the list from Saved Messages. Throws if Telegram can't be reached, so a list that
 * wasn't read is never written over. */
export async function readAlbumLinks(): Promise<AlbumLink[]> {
  const b = useLibrary.getState().backend;
  if (!b?.note) return [];
  const text = await b.note(NOTE_TAG);
  let links: AlbumLink[] = [];
  try {
    if (text) links = (JSON.parse(text) as Stored[]).map(unpack);
  } catch {
    /* the note was edited by hand: start a new list (the albums stay in Telegram) */
  }
  useAlbumLinks.setState({ links, loaded: true, error: undefined });
  return links;
}

/** For the screens: refresh, keeping what's shown if Telegram can't be reached. */
export async function loadAlbumLinks() {
  await readAlbumLinks().catch((e) => useAlbumLinks.setState({ error: String(e?.errorMessage || e?.message || e) }));
}

const bodyOf = (links: AlbumLink[]) => JSON.stringify(links.map(pack));
const fits = (links: AlbumLink[]) => NOTE_TAG.length + bodyOf(links).length + 100 <= MAX_NOTE;
const TOO_MANY = "That's more album links than Nimbus can keep. Stop sharing a few you don't need.";

/** Change the list as it is now in Saved Messages (another device may have changed it). */
async function change(fn: (links: AlbumLink[]) => AlbumLink[]) {
  const b = backendOrThrow();
  const links = fn(await readAlbumLinks());
  if (!fits(links)) throw new Error(TOO_MANY);
  await b.setNote(NOTE_TAG, links.length ? `🖼 Album links shared from Nimbus. Deleting this message forgets the list (the albums stay).\n${NOTE_TAG} ${bodyOf(links)}` : null);
  useAlbumLinks.setState({ links, loaded: true });
}

/** Photos and videos directly in the folder (not in subfolders, the trash, the vault or earlier versions). */
export function albumFiles(folder: string, after = 0): CloudFile[] {
  return useLibrary
    .getState()
    .files.filter(
      (f) =>
        f.folder === folder && !f.trashed && !f.vault && !f.old && (f.category === "photo" || f.category === "video") &&
        f.parts.length === 1 && (f.src === "main" || f.src === "saved") && f.date > after,
    );
}

const byTaken = (a: CloudFile, b: CloudFile) => (a.taken || a.date) - (b.taken || b.date);
const byUploaded = (a: CloudFile, b: CloudFile) => a.date - b.date;

export const linkFor = (folder: string) => useAlbumLinks.getState().links.find((l) => l.folder === folder);

const photoName = (f: CloudFile) => {
  const ext = PHOTO_EXT[f.mime];
  if (!ext || f.category !== "photo" || f.size > PHOTO_MAX) return null;
  return f.name.replace(/\.[^.]*$/, "") + ext;
};

/**
 * Copy files into the album: photos 10 at a time as a gallery, the rest forwarded. Photos
 * Telegram won't take as pictures (a panorama, an odd size) are forwarded instead.
 * `onCopied` is told after each step, so an interrupted copy knows how far it got.
 */
async function copyInto(ref: { id: string; hash: string }, files: CloudFile[], onCopied: (f: CloudFile[]) => void, onProgress?: (done: number, total: number) => void) {
  const b = backendOrThrow();
  let done = 0;
  const report = () => onProgress?.(done, files.length);
  report();
  let group: { f: CloudFile; name: string; bytes: Uint8Array }[] = [];
  const forward = async (fs: CloudFile[]) => {
    await b.albumForward(ref, fs.map((f) => f.parts[0]));
    done += fs.length;
    onCopied(fs);
    report();
  };
  const flush = async () => {
    if (!group.length) return;
    const g = group;
    group = [];
    try {
      await b.albumPhotos(ref, g.map(({ name, bytes }) => ({ name, bytes })));
    } catch (e: any) {
      // Only a problem with these pictures is worked around; anything else stops the copy.
      if (e instanceof ShareGoneError || /FLOOD|CHANNEL_INVALID|CHANNEL_PRIVATE|AUTH_KEY|NETWORK|TIMEOUT/i.test(String(e?.errorMessage || e?.message || e))) throw e;
      return forward(g.map((x) => x.f));
    }
    done += g.length;
    onCopied(g.map((x) => x.f));
    report();
  };
  for (const f of files) {
    const name = photoName(f);
    if (name) {
      const blob = await readAll(f, undefined, false);
      group.push({ f, name, bytes: new Uint8Array(await blob.arrayBuffer()) });
      if (group.length === 10) await flush();
    } else {
      await flush();
      await forward([f]);
    }
  }
  await flush();
}

const newest = (fs: CloudFile[], from = 0) => fs.reduce((m, f) => Math.max(m, f.date), from);

/** Make the album. `publicError` is set when it was made but couldn't be made public. */
export async function createAlbumLink(folder: string, title: string, opts: { public?: boolean; onProgress?: (done: number, total: number) => void } = {}) {
  const b = backendOrThrow();
  const now = await readAlbumLinks();
  if (now.some((l) => l.folder === folder)) throw new Error("This folder already has an album link.");
  const files = albumFiles(folder).sort(byTaken);
  if (!files.length) throw new Error("There are no photos or videos in this folder.");
  const name = title.trim().slice(0, 100) || "Album";
  // Room for it in the list, checked before anything is copied.
  const sample: AlbumLink = { id: "1".repeat(19), hash: "-".repeat(20), folder, title: name, link: "https://t.me/+" + "x".repeat(22), username: "nimbus_" + "x".repeat(14), at: Date.now(), count: files.length };
  if (!fits([...now, sample])) throw new Error(TOO_MANY);
  const made = await b.createAlbum(name);
  const ref = { id: made.id, hash: made.hash };
  let album: AlbumLink;
  try {
    await copyInto(ref, files, () => {}, opts.onProgress);
    album = { ...ref, folder, title: name, link: made.link, at: newest(files), count: files.length };
    await change((links) => [...links.filter((l) => l.folder !== folder), album]);
  } catch (e) {
    await b.deleteShare(ref).catch(() => {});
    throw e;
  }
  let publicError: string | undefined;
  if (opts.public) {
    try {
      album = await setAlbumPublic(album, true);
    } catch (e: any) {
      publicError = String(e?.errorMessage || e?.message || e);
    }
  }
  return { album, publicError };
}

/** Photos and videos added to the folder since the album was made or last updated. */
export const newSince = (a: AlbumLink) => albumFiles(a.folder, a.at);

export async function addNewToAlbum(a: AlbumLink, onProgress?: (done: number, total: number) => void) {
  // In upload order, so how far a copy got is one date.
  const files = newSince(a).sort(byUploaded);
  if (!files.length) return a;
  const copied: CloudFile[] = [];
  try {
    await copyInto(a, files, (fs) => copied.push(...fs), onProgress);
  } finally {
    if (copied.length) await update(a, (l) => ({ at: newest(copied, l.at), count: l.count + copied.length }));
  }
  return linkFor(a.folder) || a;
}

export async function setAlbumPublic(a: AlbumLink, on: boolean) {
  const r = await backendOrThrow().albumPublic(a, on);
  await update(a, () => ({ link: r.link, username: r.username }));
  return linkFor(a.folder) || { ...a, link: r.link, username: r.username };
}

export async function stopAlbumLink(a: AlbumLink) {
  await backendOrThrow().deleteShare(a);
  await change((links) => links.filter((l) => l.id !== a.id));
}

/** A folder was renamed: its album (and those of folders inside it) follow it. */
export async function moveAlbumLinks(from: string, to: string) {
  const b = useLibrary.getState().backend;
  if (!b?.note) return;
  const under = (p: string) => p === from || p.startsWith(from + "/");
  if (!(await readAlbumLinks()).some((l) => under(l.folder))) return;
  await change((links) => links.map((l) => (under(l.folder) ? { ...l, folder: to + l.folder.slice(from.length) } : l)));
}

async function update(a: AlbumLink, fn: (now: AlbumLink) => Partial<AlbumLink>) {
  await change((links) => links.map((l) => (l.id === a.id ? { ...l, ...fn(l) } : l)));
}

/** The page anyone can open in a browser, for a public album. */
export const webPage = (a: AlbumLink) => (a.username ? `https://t.me/s/${a.username}` : undefined);
