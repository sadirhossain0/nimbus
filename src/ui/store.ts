import { create } from "zustand";
import { isAndroidApp } from "../core/android";
import { emptyFilters, type Filters } from "../core/search";
import { plainError } from "../core/plainError";
import type { Category, ChatRef, CloudFile, Src } from "../core/types";

export type Tab = "home" | "files" | "media" | "transfers" | "settings";
export type FilesMode = "browse" | "favorites" | "recent" | "trash" | "duplicates" | "missing" | "offline" | "vault";
export type ViewerKind = "photo" | "edit" | "video" | "pdf" | "archive" | "text" | "info";

type Dialog =
  | { type: "prompt"; title: string; label: string; value: string; ok?: string; password?: boolean; message?: string; resolve: (v: string | null) => void }
  | { type: "confirm"; title: string; message: string; ok: string; danger?: boolean; resolve: (v: boolean) => void }
  | { type: "folder"; title: string; ok: string; resolve: (v: string | null) => void }
  | { type: "choose"; title: string; message: string; options: { label: string; value: string; primary?: boolean }[]; resolve: (v: string | null) => void };

interface UIState {
  tab: Tab;
  folder: string;
  category: Category | "all";
  mode: FilesMode;
  query: string;
  searchOpen: boolean;
  /** Filters picked in the filter sheet (typed phrases are parsed from `query`). */
  filters: Filters;
  /** Full-screen pages shown over the tabs. */
  page: "insights" | "chats" | "spaces" | null;
  /** Chats page: open this chat (picked in search). */
  chatTarget: ChatRef | null;
  /** Shared spaces page: open this space. */
  spaceTarget: string | null;
  tagTarget: CloudFile[] | null;
  /** Files being sent to a Telegram chat. */
  sendTarget: CloudFile[] | null;
  selected: string[];
  clipboard: { mode: "cut" | "copy"; keys: string[] } | null;
  viewer: { kind: ViewerKind; file: CloudFile; list?: CloudFile[] } | null;
  sheet: CloudFile | null;
  uploadMenu: boolean;
  dialog: Dialog | null;
  snack: {
    msg: string;
    id: number;
    action?: { label: string; run: () => void };
    /** Telegram asked to wait until then: the message counts down. */
    until?: number;
    /** Stays until dismissed (used when the user has to act). */
    persist?: boolean;
  } | null;
  busy: string;
  /** Settings: the open group (phones show the list of groups when none is open). */
  settingsGroup: string | null;
  /** Wide screen with a mouse: the desktop shell (sidebar and top bar) is showing. */
  desk: boolean;
  /** Desktop: last file clicked, for shift-click ranges and the details pane. */
  anchor: string | null;
  /** Photos on computers: which photos and videos the grid shows. */
  lb: LbScope;
  /** Photo grid filter chip: everything, only photos, only videos, or screenshots. */
  lbKind: "all" | "photo" | "video" | "shot";
  /** Desktop: right-click menu. */
  ctx: { x: number; y: number; keys: string[] } | null;
  /** Version history window for this file. */
  historyOf: CloudFile | null;
  /** Rename-many window for these files. */
  renameMany: CloudFile[] | null;
  /** Desktop: right-click menu of a folder. */
  fctx: { x: number; y: number; path: string } | null;
  /** Upload link dialog for this folder. */
  linkFolder: string | null;
  /** Backup health dialog. */
  backupHealth: boolean;
  /** Folder whose album link dialog is open. */
  albumFolder: string | null;
  /** The document scanner is open: the folder the scan goes in. */
  scan: string | null;
}

export type LbScope = { scope: "all" | "fav" | "added" | "video" | "offline" | "album" | "places" | "people"; folder?: string; /** People: the person shown. */ person?: string };

/** Wide enough for a sidebar, and used with a mouse or trackpad: the desktop layouts. */
export const DESK_QUERY = "(min-width: 600px) and (pointer: fine)";
/** A narrow computer window, like half of a laptop's screen: the same layout with everything a bit tighter (useTight). Not phones. */
export const TIGHT_QUERY = "(max-width: 999.95px) and (pointer: fine)";
export const TIGHT = `@media ${TIGHT_QUERY}`;
const deskAtStart = typeof matchMedia === "function" && !isAndroidApp && matchMedia(DESK_QUERY).matches;

export const useUI = create<UIState>(() => ({
  tab: "home",
  folder: "/",
  category: "all",
  mode: "browse",
  query: "",
  searchOpen: false,
  filters: emptyFilters(),
  page: null,
  chatTarget: null,
  spaceTarget: null,
  tagTarget: null,
  sendTarget: null,
  selected: [],
  clipboard: null,
  viewer: null,
  sheet: null,
  uploadMenu: false,
  dialog: null,
  snack: null,
  busy: "",
  desk: deskAtStart,
  anchor: null,
  lb: { scope: "all" },
  lbKind: "all",
  ctx: null,
  fctx: null,
  linkFolder: null,
  backupHealth: false,
  albumFolder: null,
  scan: null,
  historyOf: null,
  renameMany: null,
  settingsGroup: null,
}));

export const ui = () => useUI.getState();
export const setUI = (p: Partial<UIState>) => useUI.setState(p);

export function go(tab: Tab, patch: Partial<UIState> = {}) {
  // A page over the tabs (chats, spaces, library health) would hide where you went.
  setUI({ tab, selected: [], page: null, ...patch });
}

export function openFolder(folder: string) {
  go("files", { folder, mode: "browse", category: "all", query: "", searchOpen: false, filters: emptyFilters() });
}

/** Open Files with a search already typed in (used by insights and suggestions). */
export function searchFor(query: string, patch: Partial<UIState> = {}) {
  go("files", { mode: "browse", category: "all", query, searchOpen: true, filters: emptyFilters(), page: null, ...patch });
}

export function notify(msg: string, action?: { label: string; run: () => void }) {
  setUI({ snack: { msg, id: Date.now(), action } });
}

/** The login has ended: say so until the user acts, with a button that takes them to sign-in. */
export function askSignInAgain(msg = plainError(new Error("SESSION_REVOKED")).text) {
  if (ui().snack?.persist) return; // already asking
  const run = () => void import("../core/session").then((m) => m.endSession());
  setUI({ snack: { msg, id: Date.now(), persist: true, action: { label: "Sign in again", run } } });
}

/**
 * Show a failure in plain words: a countdown when Telegram asks to wait, a
 * "Sign in again" button when the login has ended. `what` names the action
 * that failed ("Couldn't move 3 files").
 */
export function notifyError(e: unknown, what?: string) {
  const p = plainError(e);
  const msg = what ? `${what}. ${p.text}` : p.text;
  const id = Date.now();
  if (p.kind === "signin") return askSignInAgain(msg);
  if (p.kind === "wait" && p.seconds) return setUI({ snack: { msg, id, until: id + p.seconds * 1000 } });
  setUI({ snack: { msg, id } });
}

export function prompt(title: string, label: string, value = "", opts: { ok?: string; password?: boolean; message?: string } = {}) {
  return new Promise<string | null>((resolve) => setUI({ dialog: { type: "prompt", title, label, value, resolve, ...opts } }));
}

export function confirm(title: string, message: string, ok = "OK", danger = false) {
  return new Promise<boolean>((resolve) => setUI({ dialog: { type: "confirm", title, message, ok, danger, resolve } }));
}

/** A question with several answers (null when dismissed). */
export function choose(title: string, message: string, options: { label: string; value: string; primary?: boolean }[]) {
  return new Promise<string | null>((resolve) => setUI({ dialog: { type: "choose", title, message, options, resolve } }));
}

export function pickFolder(title: string, ok = "Move here") {
  return new Promise<string | null>((resolve) => setUI({ dialog: { type: "folder", title, ok, resolve } }));
}

/** Run a task with a busy overlay message and error reporting. */
export async function busy<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
  setUI({ busy: label });
  try {
    return await fn();
  } catch (e: any) {
    console.error(e);
    notifyError(e);
    return undefined;
  } finally {
    setUI({ busy: "" });
  }
}

/** Like busy(), but says whether it worked (a failure is already shown to the user). */
export async function busyOk(label: string, fn: () => Promise<unknown>): Promise<boolean> {
  return (await busy(label, async () => {
    await fn();
    return true;
  })) === true;
}

// ---- upload picker ----------------------------------------------------------

let uploadTarget: { folder: string; src: Src; vault?: boolean } = { folder: "/", src: "main" };
export const getUploadTarget = () => uploadTarget;

export function pickUpload(folder: string, src: Src = "main", directory = false, vault = false) {
  uploadTarget = { folder, src, vault };
  setUI({ uploadMenu: false });
  document.getElementById(directory ? "nimbus-dir-input" : "nimbus-file-input")?.click();
}
