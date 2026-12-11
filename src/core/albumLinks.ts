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
import type { CloudFile } from "./types";

export const NOTE_TAG = "#nimbusalbumlinks";
/** A Telegram message holds 4096 characters. */
const MAX_NOTE = 4000;
/** Telegram's own limit for a picture; bigger ones go over as files. */
const PHOTO_MAX = 10 * 1024 * 1024;
const PHOTO_TYPES = /^image\/(jpeg|png|webp)$/;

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
}

export const useAlbumLinks = create<State>(() => ({ links: [], loaded: false }));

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

export async function loadAlbumLinks() {
  const b = useLibrary.getState().backend;
  if (!b?.note) return;
  let links: AlbumLink[] = [];
  try {
    const text = await b.note(NOTE_TAG);
    if (text) links = (JSON.parse(text) as Stored[]).map(unpack);
  } catch {
    /* an unreadable list starts empty; the albums themselves stay in Telegram */
  }
  useAlbumLinks.setState({ links, loaded: true });
}

async function save(links: AlbumLink[]) {
  const b = backendOrThrow();
  const body = JSON.stringify(links.map(pack));
  if (NOTE_TAG.length + body.length + 80 > MAX_NOTE) {
    throw new Error("That's more album links than Nimbus can keep. Stop sharing a few you don't need.");
  }
  await b.setNote(NOTE_TAG, links.length ? `🖼 Album links shared from Nimbus. Deleting this message forgets the list (the albums stay).\n${NOTE_TAG} ${body}` : null);
  useAlbumLinks.setState({ links, loaded: true });
}

/** Photos and videos directly in the folder (not in subfolders, the trash or the vault), oldest first. */
export function albumFiles(folder: string, after = 0): CloudFile[] {
  return useLibrary
    .getState()
    .files.filter(
      (f) =>
        f.folder === folder && !f.trashed && !f.vault && !f.old && (f.category === "photo" || f.category === "video") &&
        f.parts.length === 1 && (f.src === "main" || f.src === "saved") && f.date > after,
    )
    .sort((a, b) => (a.taken || a.date) - (b.taken || b.date));
}

export const linkFor = (folder: string) => useAlbumLinks.getState().links.find((l) => l.folder === folder);

const asPhoto = (f: CloudFile) => f.category === "photo" && PHOTO_TYPES.test(f.mime) && f.size <= PHOTO_MAX;

/** Copy files into the album: photos 10 at a time as a gallery, the rest forwarded. */
async function copyInto(ref: { id: string; hash: string }, files: CloudFile[], onProgress?: (done: number, total: number) => void) {
  const b = backendOrThrow();
  let done = 0;
  const report = () => onProgress?.(done, files.length);
  report();
  let group: { name: string; bytes: Uint8Array }[] = [];
  const flush = async () => {
    if (!group.length) return;
    await b.albumPhotos(ref, group);
    done += group.length;
    group = [];
    report();
  };
  for (const f of files) {
    if (asPhoto(f)) {
      const blob = await readAll(f, undefined, false);
      group.push({ name: f.name, bytes: new Uint8Array(await blob.arrayBuffer()) });
      if (group.length === 10) await flush();
    } else {
      await flush();
      await b.albumForward(ref, [f.parts[0]]);
      done++;
      report();
    }
  }
  await flush();
}

export async function createAlbumLink(folder: string, title: string, opts: { public?: boolean; onProgress?: (done: number, total: number) => void } = {}) {
  const b = backendOrThrow();
  if (!useAlbumLinks.getState().loaded) await loadAlbumLinks();
  if (linkFor(folder)) throw new Error("This folder already has an album link.");
  const files = albumFiles(folder);
  if (!files.length) throw new Error("There are no photos or videos in this folder.");
  const at = Date.now();
  const made = await b.createAlbum(title.trim().slice(0, 128) || "Album");
  const ref = { id: made.id, hash: made.hash };
  try {
    await copyInto(ref, files, opts.onProgress);
    let link = made.link;
    let username: string | undefined;
    if (opts.public) ({ link, username } = await b.albumPublic(ref, true));
    const album: AlbumLink = { ...ref, folder, title, link, username, at, count: files.length };
    await save([...useAlbumLinks.getState().links, album]);
    return album;
  } catch (e) {
    await b.deleteShare(ref).catch(() => {});
    throw e;
  }
}

/** Photos and videos added to the folder since the album was made or last updated. */
export const newSince = (a: AlbumLink) => albumFiles(a.folder, a.at);

export async function addNewToAlbum(a: AlbumLink, onProgress?: (done: number, total: number) => void) {
  const files = newSince(a);
  if (!files.length) return a;
  const at = Date.now();
  await copyInto(a, files, onProgress);
  return update(a, { at, count: a.count + files.length });
}

export async function setAlbumPublic(a: AlbumLink, on: boolean) {
  const r = await backendOrThrow().albumPublic(a, on);
  return update(a, { link: r.link, username: r.username });
}

export async function stopAlbumLink(a: AlbumLink) {
  await backendOrThrow().deleteShare(a);
  await save(useAlbumLinks.getState().links.filter((l) => l.id !== a.id));
}

async function update(a: AlbumLink, change: Partial<AlbumLink>) {
  const next = { ...a, ...change };
  await save(useAlbumLinks.getState().links.map((l) => (l.id === a.id ? next : l)));
  return next;
}

/** The page anyone can open in a browser, for a public album. */
export const webPage = (a: AlbumLink) => (a.username ? `https://t.me/s/${a.username}` : undefined);
