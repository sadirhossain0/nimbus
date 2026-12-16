/**
 * Shared spaces: a folder tree that several people keep together. Each space is a Telegram group
 * (supergroup); every file is a message in it, with its folder in the caption like your own storage.
 * Telegram's rules decide who may do what, and the app follows them:
 *  - everyone in the space can add files and folders (the owner can make it "only me");
 *  - you can rename and move what you added; the owner can also delete anyone's files;
 *  - people in a space see each other's Telegram names (it's a group).
 * Space files never enter your own library: captions here are written by other people, so only a
 * few fields of them are read (folder, name, split parts) and paths are normalised. A checksum
 * someone wrote isn't kept: it could make the duplicate finder take their file for a copy of yours.
 */
import { plainText } from "./plainError";
import { addNameSource } from "./problems";
import { create } from "zustand";
import { NS } from "../config";
import { requireOnline, useLibrary, addItem } from "./library";
import { assemble, joinPath, normPath } from "./meta";
import { registerTempFile } from "./stream";
import { enqueueUploads, setSpaceStored } from "./transfers";
import { ShareGoneError, type CloudFile, type FileMeta, type RawItem, type SpaceInfo, type SpacePerson, type Src } from "./types";

export interface SpaceFile extends CloudFile {
  by: string;
  byName: string;
  /** You added it (you may rename, move and delete it). */
  mine: boolean;
}
export interface SpaceView {
  items: RawItem[];
  files: SpaceFile[];
  folders: string[];
  loading: boolean;
  error?: string;
  people?: SpacePerson[];
}

export const useSpaces = create<{ list: SpaceInfo[] | null; error: string; views: Record<string, SpaceView>; made: Record<string, string[]> }>(() => ({
  list: null,
  error: "",
  views: {},
  made: {},
}));
const S = () => useSpaces.getState();
const backend = () => useLibrary.getState().backend;
const me = () => useLibrary.getState().account?.id || "";
const srcOf = (id: string) => `space:${id}` as Src;
export const spacesAvailable = () => !!backend()?.findSpaces;
const ref = (id: string) => {
  const s = S().list?.find((x) => x.id === id);
  if (!s) throw new Error("This space isn't available any more.");
  return s;
};
export const GONE = "This space was deleted, or you're not in it any more.";

// ---- reading (only these caption fields are trusted) ----

/** The parts of someone else's caption the app uses: folder, name and split parts. Nothing else. */
export function cleanMeta(m: FileMeta | null): FileMeta {
  const out: FileMeta = { v: 1, p: "/" };
  if (!m || typeof m !== "object") return out;
  // No "." or ".." folders: a space's paths stay inside the space, whatever someone wrote.
  if (typeof m.p === "string") out.p = normPath(m.p.replace(/\0/g, "").split("/").filter((x) => !/^\.+$/.test(x.trim())).join("/")).slice(0, 1000) || "/";
  if (typeof m.n === "string" && m.n.trim()) out.n = m.n.replace(/[\0/\\]/g, "_").slice(0, 255);
  if (typeof m.g === "string" && typeof m.i === "number" && typeof m.c === "number" && m.c > 1 && m.c <= 10000 && m.i >= 0 && m.i < m.c) {
    out.g = m.g.slice(0, 64);
    out.i = m.i;
    out.c = m.c;
    if (typeof m.t === "number" && m.t >= 0) out.t = m.t;
  }
  return out;
}

/** Files and folders of a space as the app shows them. */
export function viewOf(items: RawItem[], myId: string, extraFolders: string[] = []): Pick<SpaceView, "files" | "folders" | "items"> {
  const clean = items.filter((i) => !i.folderMarker).map((i) => ({ ...i, meta: cleanMeta(i.meta) }));
  const byPart = new Map(clean.map((i) => [`${i.src}:${i.id}`, i]));
  // Parts of a split file only join parts from the same person (nobody can slip a piece into yours).
  const a = assemble(clean.map((i) => (i.meta.g ? { ...i, meta: { ...i.meta, g: `${i.by || ""}/${i.meta.g}` } } : i)));
  const files: SpaceFile[] = a.files.map((f) => {
    const first = byPart.get(`${f.parts[0].src}:${f.parts[0].id}`);
    return { ...f, by: first?.by || "", byName: first?.byName || "Someone", mine: !!myId && first?.by === myId };
  });
  const folders = new Set(a.folders);
  for (const p of extraFolders) for (let q = normPath(p); q !== "/"; q = normPath(q.slice(0, q.lastIndexOf("/")) || "/")) folders.add(q);
  folders.add("/");
  return { items: clean, files, folders: [...folders] };
}

function setView(id: string, patch: Partial<SpaceView>) {
  useSpaces.setState((s) => ({ views: { ...s.views, [id]: { items: [], files: [], folders: ["/"], loading: false, ...s.views[id], ...patch } } }));
}

function gone(id: string) {
  useSpaces.setState((s) => ({ list: (s.list || []).filter((x) => x.id !== id) }));
  setView(id, { loading: false, error: GONE, files: [], items: [], folders: ["/"] });
}

export async function loadSpaces() {
  const b = backend();
  if (!b?.findSpaces) return;
  try {
    useSpaces.setState({ list: await b.findSpaces(), error: "" });
  } catch (e: any) {
    useSpaces.setState({ error: plainText(e), list: S().list || [] });
  }
}

export async function refreshSpace(id: string) {
  const b = backend();
  if (!b?.spaceItems) return;
  setView(id, { loading: true, error: undefined });
  try {
    const items = await b.spaceItems(ref(id));
    const v = viewOf(items, me(), S().made[id]);
    for (const f of v.files) registerTempFile(f);
    setView(id, { ...v, loading: false });
  } catch (e: any) {
    if (e instanceof ShareGoneError) return gone(id);
    setView(id, { loading: false, error: plainText(e) });
  }
}

export async function loadPeople(id: string) {
  const b = backend();
  if (!b?.spacePeople) return;
  try {
    setView(id, { people: await b.spacePeople(ref(id)) });
  } catch (e) {
    if (e instanceof ShareGoneError) gone(id);
  }
}

// ---- spaces ----

export async function createSpace(title: string) {
  requireOnline();
  const s = await backend()!.createSpace!(title);
  saveLink(s.id, s.link);
  useSpaces.setState((x) => ({ list: [...(x.list || []).filter((y) => y.id !== s.id), s] }));
  return s;
}

export async function joinSpace(link: string) {
  requireOnline();
  const s = await backend()!.joinSpace!(link);
  useSpaces.setState((x) => ({ list: [...(x.list || []).filter((y) => y.id !== s.id), s] }));
  return s;
}

const linkKey = (id: string) => `${NS}-space-link:${useLibrary.getState().account?.id}:${id}`;
function saveLink(id: string, link: string) {
  try {
    localStorage.setItem(linkKey(id), link);
  } catch {
    /* private mode */
  }
}
/** The owner's invite link (made once, then remembered on this device). */
export async function inviteLink(id: string, fresh = false) {
  const kept = !fresh && localStorage.getItem(linkKey(id));
  if (kept) return kept;
  const l = await backend()!.spaceLink!(ref(id));
  saveLink(id, l);
  return l;
}

export async function setOpen(id: string, open: boolean) {
  requireOnline();
  await backend()!.setSpaceOpen!(ref(id), open);
  useSpaces.setState((s) => ({ list: (s.list || []).map((x) => (x.id === id ? { ...x, open } : x)) }));
}

export async function leaveSpace(id: string) {
  requireOnline();
  await backend()!.leaveSpace!(ref(id));
  gone(id);
}

export async function deleteSpace(id: string) {
  requireOnline();
  await backend()!.deleteSpace!(ref(id));
  gone(id);
}

// ---- files ----

/** A new folder: it shows until something is put in it (a folder is where its files are). */
export function newFolder(id: string, path: string) {
  const p = normPath(path);
  useSpaces.setState((s) => ({ made: { ...s.made, [id]: [...(s.made[id] || []), p] } }));
  const v = S().views[id];
  if (v) setView(id, viewOf(v.items, me(), S().made[id]));
}

export function uploadToSpace(id: string, files: File[], folder: string) {
  const s = ref(id);
  if (!s.open && !s.mine) throw new Error("Only the owner can add files to this space.");
  enqueueUploads(files, normPath(folder), srcOf(id), false, { onDone: () => later(id) });
}

// A finished upload: shown at once, and the space is read again shortly after (others may have added too).
const timers = new Map<string, ReturnType<typeof setTimeout>>();
function later(id: string) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => refreshSpace(id), 1500));
}
setSpaceStored((raw) => {
  const id = raw.src.slice(6);
  const v = S().views[id];
  if (!v) return;
  const mine = { ...raw, by: me(), byName: "You" };
  const next = viewOf([...v.items.filter((i) => i.id !== raw.id), mine], me(), S().made[id]);
  for (const f of next.files) registerTempFile(f);
  setView(id, next);
});

function ownOnly(files: SpaceFile[]) {
  if (files.some((f) => !f.mine)) throw new Error("You can only change files you added.");
}

async function editAll(id: string, files: SpaceFile[], patch: (f: SpaceFile, part: RawItem) => FileMeta) {
  requireOnline();
  ownOnly(files);
  const b = backend()!;
  const v = S().views[id];
  const byKey = new Map(v.items.map((i) => [`${i.src}:${i.id}`, i]));
  const changed = new Map<string, RawItem>();
  for (const f of files) {
    for (const p of f.parts) {
      const part = byKey.get(`${p.src}:${p.id}`) || (p as RawItem);
      const meta = patch(f, part);
      const name = f.parts.length > 1 ? "" : f.name;
      const out = await b.editInSpace!(part, meta, name);
      changed.set(`${p.src}:${p.id}`, { ...out, by: part.by, byName: part.byName });
    }
  }
  const items = v.items.filter((i) => !changed.has(`${i.src}:${i.id}`)).concat([...changed.values()]);
  const next = viewOf(items, me(), S().made[id]);
  for (const f of next.files) registerTempFile(f);
  setView(id, next);
}

export const renameInSpace = (id: string, f: SpaceFile, name: string) =>
  editAll(id, [f], (_, part) => ({ ...cleanMeta(part.meta), n: name.trim().replace(/[\0/\\]/g, "_") }));

export const moveInSpace = (id: string, files: SpaceFile[], folder: string) =>
  editAll(id, files, (_, part) => ({ ...cleanMeta(part.meta), p: normPath(folder) }));

export async function deleteInSpace(id: string, files: SpaceFile[]) {
  requireOnline();
  const s = ref(id);
  if (!s.mine) ownOnly(files);
  await backend()!.removeFromSpace!(files.flatMap((f) => f.parts as RawItem[]));
  const drop = new Set(files.flatMap((f) => f.parts.map((p) => `${p.src}:${p.id}`)));
  const v = S().views[id];
  setView(id, viewOf(v.items.filter((i) => !drop.has(`${i.src}:${i.id}`)), me(), S().made[id]));
}

/** Copy space files into your own Nimbus folder (forwarded: nothing is downloaded or uploaded). */
export async function saveToNimbus(files: SpaceFile[], folder: string): Promise<number> {
  requireOnline();
  const b = backend()!;
  if (!b.copyFromChat) throw new Error("Copying isn't available here.");
  let done = 0;
  for (const f of files) {
    const parts = f.parts as RawItem[];
    const copies = await b.copyFromChat(parts);
    if (copies.some((c) => !c)) continue;
    const group = parts.length > 1 ? Math.random().toString(36).slice(2, 12) : undefined;
    for (const [i, raw] of copies.entries()) {
      const meta: FileMeta = { v: 1, p: normPath(folder) };
      if (group) Object.assign(meta, { g: group, i, c: parts.length, t: f.size, n: f.name });
      else if (raw!.name !== f.name) meta.n = f.name;
      await b.updateMeta(raw!, meta, group ? "" : f.name);
      addItem({ ...raw!, meta });
    }
    done++;
  }
  return done;
}

/** Copy your own files into a space folder (your notes, tags and other details stay behind). */
export async function addToSpace(id: string, files: CloudFile[], folder: string): Promise<number> {
  requireOnline();
  const s = ref(id);
  if (!s.open && !s.mine) throw new Error("Only the owner can add files to this space.");
  if (files.some((f) => f.vault)) throw new Error("Files in your vault can't be shared.");
  if (files.some((f) => f.src !== "main" && f.src !== "saved")) throw new Error("Only your own files can be added.");
  const parts: RawItem[] = [];
  const metas: { meta: FileMeta; name: string }[] = [];
  const items = useLibrary.getState().items;
  for (const f of files) {
    const group = f.parts.length > 1 ? Math.random().toString(36).slice(2, 12) : undefined;
    f.parts.forEach((p, i) => {
      const raw = items.find((x) => x.src === p.src && x.id === p.id) || (p as RawItem);
      parts.push(raw);
      const meta: FileMeta = { v: 1, p: normPath(folder) };
      if (group) Object.assign(meta, { g: group, i, c: f.parts.length, t: f.size, n: f.name });
      else if (raw.name !== f.name) meta.n = f.name;
      if (f.hash) meta.h = f.hash;
      metas.push({ meta, name: group ? "" : f.name });
    });
  }
  const out = await backend()!.copyToSpace!(s, parts, metas);
  await refreshSpace(id);
  let k = 0;
  let ok = 0;
  for (const f of files) {
    if (out.slice(k, k + f.parts.length).every(Boolean)) ok++;
    k += f.parts.length;
  }
  return ok;
}

export const pathIn = (folder: string, name: string) => joinPath(folder, name);

// "Report a problem": space titles, and the folders and people in them, never go in a report.
addNameSource(() => {
  const { list, views } = useSpaces.getState();
  const out: string[] = (list || []).map((s) => s.title);
  for (const v of Object.values(views)) {
    for (const f of v.files) out.push(f.name, f.byName || "");
    for (const d of v.folders) out.push(...d.split("/"));
  }
  return out;
});
