// Derived library data for the desktop layouts.
import { useMemo } from "react";
import { useLibrary } from "../../core/library";
import { isUnder, parentPath } from "../../core/meta";
import { useOffline } from "../../core/offline";
import type { Category, CloudFile } from "../../core/types";

export const QUICK_SAVE = "/Quick Save";

/** Folder colours, like tags in a file manager: picked from the name, so each folder keeps its own. */
const TINTS = ["#4b8df8", "#f2b538", "#ef5b6b", "#34c17b", "#9a6bf2", "#f08a3c", "#2bb3c9", "#e45fa5"];
export function folderTint(path: string) {
  let h = 0;
  for (const c of path) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
}

export const isMedia = (f: CloudFile) => f.category === "photo" || f.category === "video";
export const isScreenshot = (f: CloudFile) => /screen[ _-]?shot|screenshot|screen recording|scrnli/i.test(f.name);
/** When a photo was taken (or uploaded, if unknown). */
export const whenOf = (f: CloudFile) => f.taken || f.date;

export function useLive() {
  const files = useLibrary((s) => s.files);
  return useMemo(() => files.filter((f) => !f.trashed), [files]);
}

export interface FolderInfo {
  path: string;
  count: number;
  size: number;
  /** What it mostly holds, by size. */
  main: Category | null;
}

/** Top-level folders (Quick Save has its own place), with what's inside them. */
export function useTopFolders(): FolderInfo[] {
  const live = useLive();
  const folders = useLibrary((s) => s.folders);
  return useMemo(
    () =>
      folders
        .filter((p) => p !== "/" && p !== QUICK_SAVE && parentPath(p) === "/")
        .map((path) => {
          const inside = live.filter((f) => isUnder(f.folder, path));
          const bySize = new Map<Category, number>();
          for (const f of inside) bySize.set(f.category, (bySize.get(f.category) || 0) + f.size);
          return {
            path,
            count: inside.length,
            size: inside.reduce((s, f) => s + f.size, 0),
            main: [...bySize.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null,
          };
        })
        .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true })),
    [live, folders],
  );
}

export interface Album {
  path: string;
  count: number;
  cover: CloudFile;
  latest: number;
}

/** Folders with photos or videos in them, newest first: the albums of the Lightbox layout. */
export function useAlbums(): Album[] {
  const live = useLive();
  return useMemo(() => {
    const by = new Map<string, CloudFile[]>();
    for (const f of live) if (isMedia(f) && f.folder !== "/") by.set(f.folder, [...(by.get(f.folder) || []), f]);
    return [...by.entries()]
      .map(([path, items]) => {
        const sorted = [...items].sort((a, b) => whenOf(b) - whenOf(a));
        return { path, count: items.length, cover: sorted.find((f) => f.category === "photo") || sorted[0], latest: whenOf(sorted[0]) };
      })
      .sort((a, b) => b.latest - a.latest);
  }, [live]);
}

export function useCounts() {
  const live = useLive();
  const offline = useOffline((s) => s.keys);
  return useMemo(() => {
    const cat = (c: Category) => live.filter((f) => f.category === c).length;
    return {
      all: live.length,
      size: live.reduce((s, f) => s + f.size, 0),
      photo: cat("photo"),
      video: cat("video"),
      audio: cat("audio"),
      document: cat("document"),
      media: live.filter(isMedia).length,
      fav: live.filter((f) => f.fav).length,
      favMedia: live.filter((f) => f.fav && isMedia(f)).length,
      quick: live.filter((f) => isUnder(f.folder, QUICK_SAVE)).length,
      offline: live.filter((f) => offline.has(f.key)).length,
      offlineMedia: live.filter((f) => offline.has(f.key) && isMedia(f)).length,
    };
  }, [live, offline]);
}

/** "this Mac", "this PC" or "this device". */
export function deviceWord() {
  const p = (window as any).NimbusDesktop?.platform;
  return p === "darwin" ? "this Mac" : p === "win32" ? "this PC" : "this device";
}

/** Desktop app on a Mac, with the window buttons inside the sidebar. */
export const macInset = () => (window as any).NimbusDesktop?.platform === "darwin" && !!(window as any).NimbusDesktop?.inset;

/** "⌘" on a Mac, "Ctrl" elsewhere. */
export const modKey = () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl ");
