import { create } from "zustand";
import { emptyFilters, type Filters } from "../core/search";
import type { Category, CloudFile, Src } from "../core/types";

export type Tab = "home" | "files" | "media" | "transfers" | "settings";
export type FilesMode = "browse" | "favorites" | "recent" | "trash" | "duplicates" | "missing" | "offline" | "vault";
export type ViewerKind = "photo" | "video" | "pdf" | "archive" | "text" | "info";

type Dialog =
  | { type: "prompt"; title: string; label: string; value: string; ok?: string; password?: boolean; message?: string; resolve: (v: string | null) => void }
  | { type: "confirm"; title: string; message: string; ok: string; danger?: boolean; resolve: (v: boolean) => void }
  | { type: "folder"; title: string; ok: string; resolve: (v: string | null) => void };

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
  page: "insights" | null;
  tagTarget: CloudFile[] | null;
  /** Files being sent to a Telegram chat. */
  sendTarget: CloudFile[] | null;
  selected: string[];
  clipboard: { mode: "cut" | "copy"; keys: string[] } | null;
  viewer: { kind: ViewerKind; file: CloudFile; list?: CloudFile[] } | null;
  sheet: CloudFile | null;
  uploadMenu: boolean;
  dialog: Dialog | null;
  snack: { msg: string; id: number; action?: { label: string; run: () => void } } | null;
  busy: string;
}

export const useUI = create<UIState>(() => ({
  tab: "home",
  folder: "/",
  category: "all",
  mode: "browse",
  query: "",
  searchOpen: false,
  filters: emptyFilters(),
  page: null,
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
}));

export const ui = () => useUI.getState();
export const setUI = (p: Partial<UIState>) => useUI.setState(p);

export function go(tab: Tab, patch: Partial<UIState> = {}) {
  setUI({ tab, selected: [], ...patch });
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

export function prompt(title: string, label: string, value = "", opts: { ok?: string; password?: boolean; message?: string } = {}) {
  return new Promise<string | null>((resolve) => setUI({ dialog: { type: "prompt", title, label, value, resolve, ...opts } }));
}

export function confirm(title: string, message: string, ok = "OK", danger = false) {
  return new Promise<boolean>((resolve) => setUI({ dialog: { type: "confirm", title, message, ok, danger, resolve } }));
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
    notify(String(e?.errorMessage || e?.message || e));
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
