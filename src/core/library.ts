import { checkSignIn, plainText } from "./plainError";
import { createStore, get, set as idbSet } from "idb-keyval";
import { create } from "zustand";
import { assemble, isUnder, metaFits, normPath } from "./meta";
import { loadOffline, reconcileOffline, setNetworkOff } from "./offline";
import { setReaderBackend } from "./reader";
import {
  type Inner, decryptMissing, innerOf, isVaultMarker, lockVaultKeys, markerCreated, newVault, rememberPlain, rewrap, sealInner,
  tryUnlock, unlockedMarker, vaultUnlocked, vaultView,
} from "./vaultCrypto";
import type { Account, Backend, CloudFile, FileMeta, RawItem, Src } from "./types";
import { CHUNK, NS } from "../config";

const indexStore = createStore(`${NS}-index`, "index");

interface LibraryState {
  backend: Backend | null;
  account: Account | null;
  items: RawItem[];
  files: CloudFile[];
  /** Earlier versions of files (version history); not part of the file list. */
  versions: CloudFile[];
  folders: string[];
  syncing: boolean;
  syncCount: number;
  lastSync: number;
  error: string;
  /** Started without internet: showing the saved list; only offline copies open. */
  offline: boolean;
  /** Private vault: decrypted files (only while unlocked). */
  vaultFiles: CloudFile[];
  vaultStatus: "none" | "locked" | "unlocked";
}

export const useLibrary = create<LibraryState>(() => ({
  backend: null,
  account: null,
  items: [],
  files: [],
  versions: [],
  folders: ["/"],
  syncing: false,
  syncCount: 0,
  lastSync: 0,
  error: "",
  offline: false,
  vaultFiles: [],
  vaultStatus: "none",
}));

const ACCOUNT_KEY = `${NS}-account`;
export const OFFLINE_MESSAGE = "You're offline. Showing your saved file list; files kept offline still open.";

export function cachedAccount(): Account | null {
  try {
    return JSON.parse(localStorage.getItem(ACCOUNT_KEY) || "null");
  } catch {
    return null;
  }
}

/** The signed-in account as Telegram gives it now, kept for the next start. */
export function keepAccount(account: Account) {
  localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  useLibrary.setState({ account });
}

const S = () => useLibrary.getState();
const itemKey = (i: RawItem) => `${i.src}:${i.id}`;
/**
 * Changes made here while a sync reads the list from Telegram (it may have read those messages
 * before the change): put back on top of what it read, so an upload, a delete, a move or a watch
 * position made meanwhile doesn't flip back until the next sync.
 */
let changedDuringSync = new Map<string, RawItem>();
let removedDuringSync = new Set<string>();
/**
 * Saved to Telegram but not put in the library yet (a quiet `saveWatchProgress`: a watch position the
 * app already has on screen, so the library isn't rebuilt for it). Captions written after it start
 * from it, so it isn't lost; the next change made here puts it in the library, and the next sync
 * reads it from Telegram.
 */
let quiet = new Map<string, RawItem>();
/** A stored message with its quiet change, if it has one. */
const withQuiet = (p: RawItem) => quiet.get(itemKey(p)) || p;
/** A stored message as it is now: with a quiet change, else as in the library. */
const current = (p: RawItem) => quiet.get(itemKey(p)) || S().items.find((i) => itemKey(i) === itemKey(p)) || p;
/** The library's items with the quiet changes in (which then aren't quiet any more). */
function itemsNow() {
  if (!quiet.size) return S().items;
  const items = S().items.map((i) => quiet.get(itemKey(i)) || i);
  quiet = new Map();
  return items;
}
/** Bumped on every connect, so a sync started for a previous storage is ignored. */
let generation = 0;

function vaultState(items: RawItem[]): Pick<LibraryState, "vaultFiles" | "vaultStatus"> {
  if (!vaultUnlocked()) return { vaultStatus: items.some(isVaultMarker) ? "locked" : "none", vaultFiles: [] };
  const vaultFiles = assemble(vaultView(items)).files.map((f) => ({ ...f, vault: true }));
  return { vaultStatus: "unlocked", vaultFiles };
}

/** Decrypt details of vault items that arrived (sync, other devices), then show them. */
async function decryptVault(items: RawItem[]) {
  if (!vaultUnlocked()) return;
  const n = await decryptMissing(items);
  if (n && S().items === items) useLibrary.setState(vaultState(items));
}

function applyItems(items: RawItem[]) {
  const { files, folders, versions } = assemble(items);
  useLibrary.setState({ items, files, folders, versions, ...vaultState(items) });
  decryptVault(items);
}

function setItems(items: RawItem[]) {
  applyItems(items);
  const { backend, account } = S();
  if (backend && account) saveIndexSoon(cacheKey(backend, account), items);
}

/**
 * The saved file list (for a quick, offline-capable start) is written a moment after changes stop:
 * writing tens of thousands of entries takes a while, and a backup changes the list once per file.
 * It's written straight away when the app is hidden or closed, and before another storage is opened.
 */
let indexWrite: { key: string; items: RawItem[]; timer: ReturnType<typeof setTimeout> } | null = null;
function saveIndexSoon(key: string, items: RawItem[]) {
  if (indexWrite && indexWrite.key !== key) flushIndex();
  if (indexWrite) clearTimeout(indexWrite.timer);
  indexWrite = { key, items, timer: setTimeout(flushIndex, 1500) };
}
export function flushIndex() {
  const w = indexWrite;
  if (!w) return;
  clearTimeout(w.timer);
  indexWrite = null;
  idbSet(w.key, w.items, indexStore).catch(() => {});
}
function dropIndexWrite() {
  if (indexWrite) clearTimeout(indexWrite.timer);
  indexWrite = null;
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushIndex);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flushIndex());
}

const cacheKey = (b: Backend, a: Account) => `${b.kind}:${a.id}:${b.storageId()}`;

/**
 * Opens a storage: its saved list first, then a sync. `account` skips asking Telegram who this is,
 * for a start that is offline or still connecting.
 */
export async function connect(backend: Backend, opts: { offline?: boolean; account?: Account } = {}) {
  setReaderBackend(backend);
  lockVaultKeys();
  flushIndex();
  generation++;
  quiet = new Map();
  // Drop the previous storage's items first: message ids only mean something in their own chat.
  useLibrary.setState({ items: [], files: [], versions: [], folders: ["/"], lastSync: 0, syncing: false });
  const account = opts.account || (await backend.account());
  if (!opts.account && backend.kind === "telegram") localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  await loadOffline(`${backend.kind}:${account.id}:${backend.storageId()}`);
  setNetworkOff(!!opts.offline);
  useLibrary.setState({ backend, account, error: opts.offline ? OFFLINE_MESSAGE : "", offline: !!opts.offline });
  const cached: RawItem[] | undefined = await get(cacheKey(backend, account), indexStore);
  if (cached?.length) applyItems(cached);
  if (!opts.offline) sync();
}

/** Telegram couldn't be reached after opening the saved list: carry on as an offline start would. */
export function goOffline() {
  setNetworkOff(true);
  useLibrary.setState({ offline: true, error: OFFLINE_MESSAGE });
}

/** Connection is back after an offline start. */
export function backOnline() {
  if (!S().offline) return;
  setNetworkOff(false);
  useLibrary.setState({ offline: false, error: "" });
  sync();
}

export function disconnect() {
  dropIndexWrite();
  lockVaultKeys();
  generation++;
  quiet = new Map();
  setReaderBackend(null);
  useLibrary.setState({ backend: null, account: null, items: [], files: [], folders: ["/"], lastSync: 0, offline: false, vaultFiles: [], vaultStatus: "none" });
}

let running: { gen: number; done: Promise<void> } | null = null;
let rerun: Promise<void> | null = null;

/**
 * Full sync: re-reads every stored message, so deleted/edited messages are picked up too. Asked for
 * while one is running (for the same storage), it goes once more after that one, which may have read
 * the messages before the change that asked; the promise settles when that second one is done.
 */
export function sync(): Promise<void> {
  if (!S().backend) return Promise.resolve();
  if (running && running.gen === generation) {
    return (rerun ||= running.done.then(() => {
      rerun = null;
      return sync();
    }));
  }
  const gen = generation;
  const done: Promise<void> = listAll(gen).finally(() => {
    if (running?.done === done) running = null;
  });
  running = { gen, done };
  return done;
}

async function listAll(gen: number) {
  const { backend } = S();
  if (!backend) return;
  changedDuringSync = new Map();
  removedDuringSync = new Set();
  useLibrary.setState({ syncing: true, syncCount: 0, error: "" });
  try {
    const listed = await backend.list((n) => gen === generation && useLibrary.setState({ syncCount: n }));
    if (gen !== generation) return; // storage changed while syncing
    const items = listed.filter((i) => !removedDuringSync.has(itemKey(i)) && !changedDuringSync.has(itemKey(i)));
    items.push(...changedDuringSync.values());
    // Quiet changes are in what Telegram listed, or were made during the sync (and are put back above).
    quiet = new Map();
    setItems(items);
    useLibrary.setState({ lastSync: Date.now() });
    reconcileOffline(S().items).catch(() => {});
  } catch (e: any) {
    if (gen !== generation) return;
    useLibrary.setState({ error: S().offline ? OFFLINE_MESSAGE : `Sync failed: ${plainText(e)}` });
    checkSignIn(e);
  } finally {
    if (gen === generation) useLibrary.setState({ syncing: false });
  }
}

function noteDuringSync(changed: RawItem[], removed: RawItem[]) {
  if (!S().syncing) return;
  for (const i of removed) {
    changedDuringSync.delete(itemKey(i));
    removedDuringSync.add(itemKey(i));
  }
  for (const i of changed) {
    removedDuringSync.delete(itemKey(i));
    changedDuringSync.set(itemKey(i), i);
  }
}

export function addItem(item: RawItem) {
  noteDuringSync([item], []);
  setItems([...itemsNow().filter((i) => itemKey(i) !== itemKey(item)), item]);
}

/** Replace changed items and drop removed ones in one step. */
export function replaceItems(changed: RawItem[], removed: RawItem[] = []) {
  noteDuringSync(changed, removed);
  const drop = new Set([...changed, ...removed].map(itemKey));
  setItems([...itemsNow().filter((i) => !drop.has(itemKey(i))), ...changed]);
}

export const OFFLINE_EDIT = "You're offline. Connect to the internet to make changes.";

/** Shared with you (Nimbus TV): it lives in someone else's channel, so it's read-only here. */
export const isShared = (f: { src: Src }) => f.src.startsWith("share:");
export const SHARED_EDIT = "This is shared with you, so it can't be changed here.";

/** Changes to stored files: never to ones shared with you (their messages are someone else's). */
function requireOwn(files: CloudFile[]) {
  if (files.some(isShared)) throw new Error(SHARED_EDIT);
}

/** Changes need Telegram; fail at once instead of waiting on a dead connection. */
export function requireOnline() {
  if (S().offline) throw new Error(OFFLINE_EDIT);
}

/** Apply a metadata change to every stored part of a file. */
async function patchFile(file: CloudFile, patch: Partial<FileMeta>) {
  const changed: RawItem[] = [];
  await writeMeta(file, patch, changed);
  replaceItems(changed);
}

/** Write a metadata change to Telegram without touching the library yet; the written parts are added to `changed`. */
async function writeMeta(file: CloudFile, patch: Partial<FileMeta>, changed: RawItem[]) {
  requireOwn([file]);
  requireOnline();
  const { backend } = S();
  if (file.vault) {
    // Re-encrypt the details; only key, split and trash/favorite fields stay readable.
    for (const part of [...file.parts, ...(file.extraParts || [])]) {
      const raw = part.raw!;
      const m = { ...part.meta!, ...patch } as FileMeta;
      // sz (version-2 files) must carry over: without it the file couldn't be opened.
      const inner: Inner = { n: m.n || file.name, m: file.mime, p: m.p, h: part.meta?.h, ct: m.ct, tg: m.tg, nt: m.nt, sz: innerOf(raw)?.sz };
      const outer: FileMeta = { ...raw.meta!, x: m.x, f: m.f, ro: m.ro, e: await sealInner(inner) };
      for (const k of Object.keys(outer) as (keyof FileMeta)[]) if (outer[k] === undefined) delete outer[k];
      if (!metaFits(outer)) throw new Error("Too much text for a vault file: shorten the note or remove some tags.");
      await backend!.updateMeta(raw, outer, "");
      rememberPlain(raw, inner);
      changed.push({ ...raw, meta: outer });
    }
    return;
  }
  for (const p0 of [...file.parts, ...(file.extraParts || [])]) {
    const part = withQuiet(p0);
    const meta: FileMeta = { ...(part.meta || { v: 1, p: file.folder }), ...patch } as FileMeta;
    for (const k of Object.keys(meta) as (keyof FileMeta)[]) if (meta[k] === undefined) delete meta[k];
    if (file.partCount === 1 && !meta.n && file.name !== part.name) meta.n = file.name;
    meta.p = normPath(meta.p);
    if (!metaFits(meta)) throw new Error("Too much text: shorten the note or remove some tags (Telegram captions are limited to 1024 characters).");
    await backend!.updateMeta(part, meta, meta.n || part.name);
    changed.push({ ...part, meta });
  }
}

export async function moveFiles(files: CloudFile[], folder: string) {
  for (const f of files) await patchFile(f, { p: normPath(folder) });
}

/**
 * Move a file and set its media details with one caption edit per part (Nimbus TV's sorting:
 * two separate edits would double the requests and could leave a file moved but unlabelled).
 * `md` undefined removes the details.
 */
export async function moveWithDetails(file: CloudFile, folder: string, md: FileMeta["md"]) {
  requireOwn([file]);
  requireOnline();
  if (file.vault) throw new Error("Vault files can't be sorted.");
  const { backend } = S();
  const changed: RawItem[] = [];
  for (const [i, p0] of [...file.parts, ...(file.extraParts || [])].entries()) {
    const part = current(p0);
    const meta = { ...(part.meta || { v: 1, p: file.folder }), p: normPath(folder) } as FileMeta;
    if (i === 0) {
      if (md) meta.md = md;
      else delete meta.md;
    }
    if (file.partCount === 1 && !meta.n && file.name !== part.name) meta.n = file.name;
    if (!metaFits(meta)) throw new Error("Too much text for Telegram's caption.");
    await backend!.updateMeta(part, meta, meta.n || part.name);
    changed.push({ ...part, meta });
  }
  replaceItems(changed);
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
  requireOwn(files);
  requireOnline();
  // Earlier versions go with the last file of their lineage (no hidden leftovers in Telegram).
  const going = new Set(files.map((f) => f.key));
  const lineages = new Set(files.map((f) => f.lineage).filter(Boolean));
  const keep = new Set(S().files.filter((f) => f.lineage && !going.has(f.key)).map((f) => f.lineage));
  const orphaned = S().versions.filter((v) => v.lineage && lineages.has(v.lineage) && !keep.has(v.lineage) && !going.has(v.key));
  files = [...files, ...orphaned];
  const parts = files.flatMap((f) => [...f.parts, ...(f.extraParts || [])]);
  await S().backend!.remove(parts);
  replaceItems([], parts);
  reconcileOffline(S().items).catch(() => {});
}

export async function copyFiles(files: CloudFile[], folder: string) {
  requireOwn(files);
  requireOnline();
  if (files.some((f) => f.vault)) throw new Error("Vault files can't be copied out of the vault.");
  const { backend } = S();
  const added: RawItem[] = [];
  for (const f of files) {
    const group = f.partCount > 1 ? Math.random().toString(36).slice(2, 12) : undefined;
    for (const p0 of f.parts) {
      const part = withQuiet(p0);
      const meta: FileMeta = { ...(part.meta || { v: 1, p: f.folder }), p: normPath(folder) } as FileMeta;
      if (group) meta.g = group;
      if (f.partCount === 1 && f.name !== part.name) meta.n = f.name;
      delete meta.x;
      // A file of its own: not an earlier version of the other, nor the same upload-link file stored twice (which would hide it).
      delete meta.vl;
      delete meta.vo;
      delete meta.ul;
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
  const markers = S().items.filter((i) => i.folderMarker && i.meta?.k === "folder" && isUnder(i.meta.p, from));
  if (markers.length) await S().backend!.remove(markers);
  replaceItems([], markers);
  await createFolder(to);
}

/** Folders are virtual: deleting one moves its files to the trash. */
export async function deleteFolder(path: string) {
  requireOnline();
  path = normPath(path);
  await trashFiles(S().files.filter((f) => !f.trashed && isUnder(f.folder, path)));
  const markers = S().items.filter((i) => i.folderMarker && i.meta?.k === "folder" && isUnder(i.meta.p, path));
  if (markers.length) await S().backend!.remove(markers);
  replaceItems([], markers);
}

/** Send files to a Telegram chat (parts in order; vault files never leave the vault). */
export async function sendFilesToChat(files: CloudFile[], chatId: string) {
  requireOnline();
  if (files.some((f) => f.vault)) throw new Error("Vault files can't be sent: they're encrypted.");
  if (files.some((f) => f.missing.length)) throw new Error("Some parts of this file are missing in Telegram.");
  await S().backend!.sendToChat(files.flatMap((f) => f.parts), chatId);
}

/**
 * Save watch progress on the video's first part (merged into its current details). Best effort.
 * Nimbus TV profiles other than the first keep theirs under their id. `quiet`: to Telegram only, not
 * into the library yet (see `quiet` above): for a position saved while the video plays, which would
 * otherwise rebuild every screen for something the app already shows.
 */
export async function saveWatchProgress(file: CloudFile, wp: [number, number, number], profile = "main", opts: { quiet?: boolean } = {}) {
  const { backend, offline } = S();
  if (!backend || offline || file.vault || isShared(file)) return;
  const part = current(file.parts[0]);
  const meta = { ...(part.meta || { v: 1, p: file.folder }) } as FileMeta;
  if (profile === "main") meta.wp = wp;
  else meta.wpp = { ...meta.wpp, [profile]: wp };
  if (file.partCount === 1 && !meta.n && file.name !== part.name) meta.n = file.name;
  // Too long for the caption: other profiles' oldest positions make room (they still have theirs on their devices).
  while (!metaFits(meta) && meta.wpp) {
    const old = Object.entries(meta.wpp).filter(([id]) => id !== profile).sort((a, b) => a[1][2] - b[1][2])[0];
    if (!old) break;
    const { [old[0]]: _, ...rest } = meta.wpp;
    meta.wpp = rest;
  }
  if (!metaFits(meta)) return;
  const gen = generation;
  await backend.updateMeta(part, meta, meta.n || part.name);
  if (!opts.quiet) return replaceItems([{ ...part, meta }]);
  if (gen !== generation) return; // another storage since: message ids mean something else there
  noteDuringSync([{ ...part, meta }], []);
  quiet.set(itemKey(part), { ...part, meta });
}

/** Store a small file (artwork, subtitles) in one go, without the transfer queue. */
export async function uploadSmall(blob: Blob, name: string, mime: string, meta: FileMeta): Promise<RawItem> {
  requireOnline();
  const backend = S().backend!;
  const size = blob.size;
  const session = await backend.beginUpload(size, name);
  for (let i = 0; i < session.totalParts; i++) {
    await backend.uploadChunk(session, i, new Uint8Array(await blob.slice(i * CHUNK, Math.min(size, (i + 1) * CHUNK)).arrayBuffer()));
  }
  const raw = await backend.finishUpload(session, { src: "main", name, mime, meta, displayName: name, thumb: null, video: null });
  addItem(raw);
  return raw;
}

/** Update a file's details (Nimbus TV: title, season, episode…). */
export async function setMediaDetails(file: CloudFile, md: FileMeta["md"]) {
  requireOwn([file]);
  requireOnline();
  const { backend } = S();
  const part = current(file.parts[0]);
  const meta = { ...(part.meta || { v: 1, p: file.folder }), md } as FileMeta;
  if (!md) delete meta.md;
  if (file.partCount === 1 && !meta.n && file.name !== part.name) meta.n = file.name;
  if (!metaFits(meta)) throw new Error("Too much text for Telegram's caption.");
  await backend!.updateMeta(part, meta, meta.n || part.name);
  replaceItems([{ ...part, meta }]);
}

// ---- private vault -------------------------------------------------------------------

const vaultMarkers = () => S().items.filter(isVaultMarker);

/** Create the vault (once per account). Returns the recovery code to show the user. */
export async function createVault(password: string): Promise<string> {
  requireOnline();
  await sync(); // another device may have made one already
  if (vaultMarkers().length) throw new Error("You already have a vault. Unlock it with its password.");
  const { meta, code } = await newVault(password);
  const marker = await S().backend!.addMarker(meta);
  markerCreated(marker);
  addItem(marker);
  return code;
}

export async function unlockVault(secret: string, kind: "password" | "code" = "password") {
  const markers = vaultMarkers();
  if (!markers.length) throw new Error("There's no vault yet.");
  if (!(await tryUnlock(markers, secret, kind))) return false;
  useLibrary.setState(vaultState(S().items));
  await decryptVault(S().items);
  useLibrary.setState(vaultState(S().items));
  return true;
}

export function lockVault() {
  lockVaultKeys();
  useLibrary.setState(vaultState(S().items));
}

export async function changeVaultPassword(password: string) {
  requireOnline();
  const marker = S().items.find((i) => isVaultMarker(i) && itemKey(i) === unlockedMarker());
  if (!marker) throw new Error("Unlock the vault first.");
  const meta = await rewrap(marker.meta!, password);
  await S().backend!.updateMeta(marker, meta, "");
  replaceItems([{ ...marker, meta }]);
}

/** Turn photos clockwise by 90° steps (shown turned everywhere; the stored file is unchanged). */
export async function rotateFiles(files: CloudFile[], by: 90 | -90) {
  for (const f of files) {
    const r = ((((f.rot || 0) + by) % 360) + 360) % 360;
    await patchFile(f, { ro: r ? (r as 90 | 180 | 270) : undefined });
  }
}

// ---- version history ----------------------------------------------------------

const lineageId = () => Math.random().toString(36).slice(2, 10);

/** Earlier versions of a file, newest first. */
export function versionsOf(file: CloudFile): CloudFile[] {
  if (!file.lineage) return [];
  return S().versions.filter((v) => v.lineage === file.lineage).sort((a, b) => (b.old || 0) - (a.old || 0));
}

/** After `newer` is stored completely: keep `older` as its earlier version. */
export async function keepAsVersion(olderKey: string, newerKey: string) {
  const older = S().files.find((f) => f.key === olderKey);
  const newer = S().files.find((f) => f.key === newerKey);
  if (!older || !newer || older.key === newer.key || older.vault || newer.vault) return;
  const id = older.lineage || newer.lineage || lineageId();
  // The new version keeps the file's favorite, tags and note.
  const carry: Partial<FileMeta> = { vl: id };
  if (older.fav && !newer.fav) carry.f = 1;
  if (older.tags.length && !newer.tags.length) carry.tg = older.tags;
  if (older.note && !newer.note) carry.nt = older.note;
  await patchFile(newer, carry);
  await patchFile(older, { vl: id, vo: Date.now() });
  // Keep the 10 newest earlier versions.
  const extra = S().versions.filter((v) => v.lineage === id).sort((a, b) => (b.old || 0) - (a.old || 0)).slice(MAX_VERSIONS);
  if (extra.length) await deleteForever(extra).catch((e) => console.error("removing old versions failed", e));
}

export const MAX_VERSIONS = 10;

/** Delete every earlier version (Storage insights). */
export async function deleteAllVersions() {
  if (S().versions.length) await deleteForever(S().versions);
}

/** Make an earlier version the current one again (the current one becomes an earlier version). */
export async function restoreVersion(version: CloudFile, current: CloudFile) {
  const id = current.lineage || version.lineage || lineageId();
  // Write both, then update the library once, so it never shows two current copies in between.
  const changed: RawItem[] = [];
  try {
    await writeMeta(version, { vl: id, vo: undefined, p: current.folder, n: current.name, x: undefined }, changed);
    await writeMeta(current, { vl: id, vo: Date.now() }, changed);
  } finally {
    replaceItems(changed);
  }
}

export async function emptyTrash() {
  await deleteForever(S().files.filter((f) => f.trashed));
}
