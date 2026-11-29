import { createStore, get, set as idbSet } from "idb-keyval";
import { create } from "zustand";
import { assemble, isUnder, metaFits, normPath } from "./meta";
import { loadOffline, reconcileOffline, setNetworkOff } from "./offline";
import { setReaderBackend } from "./reader";
import type { Account, Backend, CloudFile, FileMeta, RawItem } from "./types";

const indexStore = createStore("nimbus-index", "index");

interface LibraryState {
  backend: Backend | null;
  account: Account | null;
  items: RawItem[];
  files: CloudFile[];
  folders: string[];
  syncing: boolean;
  syncCount: number;
  lastSync: number;
  error: string;
  /** Started without internet: showing the saved list; only offline copies open. */
  offline: boolean;
}

export const useLibrary = create<LibraryState>(() => ({
  backend: null,
  account: null,
  items: [],
  files: [],
  folders: ["/"],
  syncing: false,
  syncCount: 0,
  lastSync: 0,
  error: "",
  offline: false,
}));

const ACCOUNT_KEY = "nimbus-account";
export const OFFLINE_MESSAGE = "You're offline. Showing your saved file list; files kept offline still open.";

export function cachedAccount(): Account | null {
  try {
    return JSON.parse(localStorage.getItem(ACCOUNT_KEY) || "null");
  } catch {
    return null;
  }
}

const S = () => useLibrary.getState();
const itemKey = (i: RawItem) => `${i.src}:${i.id}`;
let addedDuringSync: RawItem[] = [];
/** Bumped on every connect, so a sync started for a previous storage is ignored. */
let generation = 0;

function setItems(items: RawItem[]) {
  const { files, folders } = assemble(items);
  useLibrary.setState({ items, files, folders });
  const { backend, account } = S();
  if (backend && account) idbSet(cacheKey(backend, account), items, indexStore).catch(() => {});
}

const cacheKey = (b: Backend, a: Account) => `${b.kind}:${a.id}:${b.storageId()}`;

export async function connect(backend: Backend, opts: { offline?: boolean; account?: Account } = {}) {
  setReaderBackend(backend);
  generation++;
  // Drop the previous storage's items first: message ids only mean something in their own chat.
  useLibrary.setState({ items: [], files: [], folders: ["/"], lastSync: 0, syncing: false });
  const account = opts.offline && opts.account ? opts.account : await backend.account();
  if (!opts.offline && backend.kind === "telegram") localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  await loadOffline(`${backend.kind}:${account.id}:${backend.storageId()}`);
  setNetworkOff(!!opts.offline);
  useLibrary.setState({ backend, account, error: opts.offline ? OFFLINE_MESSAGE : "", offline: !!opts.offline });
  const cached: RawItem[] | undefined = await get(cacheKey(backend, account), indexStore);
  if (cached?.length) {
    const { files, folders } = assemble(cached);
    useLibrary.setState({ items: cached, files, folders });
  }
  if (!opts.offline) sync();
}

/** Connection is back after an offline start. */
export function backOnline() {
  if (!S().offline) return;
  setNetworkOff(false);
  useLibrary.setState({ offline: false, error: "" });
  sync();
}

export function disconnect() {
  generation++;
  setReaderBackend(null);
  useLibrary.setState({ backend: null, account: null, items: [], files: [], folders: ["/"], lastSync: 0, offline: false });
}

/** Full sync: re-reads every stored message, so deleted/edited messages are picked up too. */
export async function sync() {
  const { backend, syncing } = S();
  if (!backend || syncing) return;
  const gen = generation;
  addedDuringSync = [];
  useLibrary.setState({ syncing: true, syncCount: 0, error: "" });
  try {
    const items = await backend.list((n) => gen === generation && useLibrary.setState({ syncCount: n }));
    if (gen !== generation) return; // storage changed while syncing
    const seen = new Set(items.map(itemKey));
    for (const it of addedDuringSync) if (!seen.has(itemKey(it))) items.push(it);
    setItems(items);
    useLibrary.setState({ lastSync: Date.now() });
    reconcileOffline(S().items).catch(() => {});
  } catch (e: any) {
    if (gen === generation) useLibrary.setState({ error: `Sync failed: ${e?.errorMessage || e?.message || e}` });
  } finally {
    if (gen === generation) useLibrary.setState({ syncing: false });
  }
}

export function addItem(item: RawItem) {
  if (S().syncing) addedDuringSync.push(item);
  setItems([...S().items.filter((i) => itemKey(i) !== itemKey(item)), item]);
}

function replaceItems(changed: RawItem[], removed: RawItem[] = []) {
  const drop = new Set([...changed, ...removed].map(itemKey));
  setItems([...S().items.filter((i) => !drop.has(itemKey(i))), ...changed]);
}

export const OFFLINE_EDIT = "You're offline. Connect to the internet to make changes.";

/** Changes need Telegram; fail at once instead of waiting on a dead connection. */
export function requireOnline() {
  if (S().offline) throw new Error(OFFLINE_EDIT);
}

/** Apply a metadata change to every stored part of a file. */
async function patchFile(file: CloudFile, patch: Partial<FileMeta>) {
  requireOnline();
  const { backend } = S();
  const changed: RawItem[] = [];
  for (const part of [...file.parts, ...(file.extraParts || [])]) {
    const meta: FileMeta = { ...(part.meta || { v: 1, p: file.folder }), ...patch } as FileMeta;
    for (const k of Object.keys(meta) as (keyof FileMeta)[]) if (meta[k] === undefined) delete meta[k];
    if (file.partCount === 1 && !meta.n && file.name !== part.name) meta.n = file.name;
    meta.p = normPath(meta.p);
    if (!metaFits(meta)) throw new Error("Too much text: shorten the note or remove some tags (Telegram captions are limited to 1024 characters).");
    await backend!.updateMeta(part, meta, meta.n || part.name);
    changed.push({ ...part, meta });
  }
  replaceItems(changed);
}

export async function moveFiles(files: CloudFile[], folder: string) {
  for (const f of files) await patchFile(f, { p: normPath(folder) });
}

export async function renameFile(file: CloudFile, name: string) {
  await patchFile(file, { n: name.trim() });
}

export async function setTagsAndNote(file: CloudFile, tags: string[], note: string) {
  await patchFile(file, { tg: tags.length ? tags : undefined, nt: note.trim() ? note.trim() : undefined });
}

export async function addTags(files: CloudFile[], tags: string[]) {
  for (const f of files) {
    const merged = [...new Set([...f.tags, ...tags])].slice(0, 10);
    if (merged.length !== f.tags.length) await patchFile(f, { tg: merged });
  }
}

export async function toggleFavorite(file: CloudFile) {
  await patchFile(file, { f: file.fav ? undefined : 1 });
}

export async function trashFiles(files: CloudFile[]) {
  for (const f of files) await patchFile(f, { x: Date.now() });
}

export async function restoreFiles(files: CloudFile[]) {
  for (const f of files) await patchFile(f, { x: undefined });
}

export async function deleteForever(files: CloudFile[]) {
  requireOnline();
  const parts = files.flatMap((f) => [...f.parts, ...(f.extraParts || [])]);
  await S().backend!.remove(parts);
  replaceItems([], parts);
  reconcileOffline(S().items).catch(() => {});
}

export async function copyFiles(files: CloudFile[], folder: string) {
  requireOnline();
  const { backend } = S();
  const added: RawItem[] = [];
  for (const f of files) {
    const group = f.partCount > 1 ? Math.random().toString(36).slice(2, 12) : undefined;
    for (const part of f.parts) {
      const meta: FileMeta = { ...(part.meta || { v: 1, p: f.folder }), p: normPath(folder) } as FileMeta;
      if (group) meta.g = group;
      if (f.partCount === 1 && f.name !== part.name) meta.n = f.name;
      delete meta.x;
      added.push(await backend!.copy(part, meta, meta.n || part.name));
    }
  }
  replaceItems(added);
}

export async function createFolder(path: string) {
  requireOnline();
  const item = await S().backend!.addFolder(normPath(path));
  addItem(item);
}

export async function renameFolder(from: string, to: string) {
  requireOnline();
  from = normPath(from);
  to = normPath(to);
  const files = S().files.filter((f) => isUnder(f.folder, from));
  for (const f of files) await patchFile(f, { p: to + f.folder.slice(from.length) });
  const markers = S().items.filter((i) => i.folderMarker && i.meta && isUnder(i.meta.p, from));
  if (markers.length) await S().backend!.remove(markers);
  replaceItems([], markers);
  await createFolder(to);
}

/** Folders are virtual: deleting one moves its files to the trash. */
export async function deleteFolder(path: string) {
  requireOnline();
  path = normPath(path);
  await trashFiles(S().files.filter((f) => !f.trashed && isUnder(f.folder, path)));
  const markers = S().items.filter((i) => i.folderMarker && i.meta && isUnder(i.meta.p, path));
  if (markers.length) await S().backend!.remove(markers);
  replaceItems([], markers);
}

export async function emptyTrash() {
  await deleteForever(S().files.filter((f) => f.trashed));
}
