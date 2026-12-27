import { plainText } from "../../core/plainError";
import { useEffect, useState } from "react";
import { archiveType } from "../../core/archive";
import { markOpened } from "../../core/history";
import { useLibrary } from "../../core/library";
import { extOf } from "../../core/meta";
import { NOT_OFFLINE, isNetworkOff, isOffline } from "../../core/offline";
import { readAll } from "../../core/reader";
import { streamingAvailable, streamUrl } from "../../core/stream";
import type { CloudFile } from "../../core/types";
import { notify, setUI } from "../store";
import { playQueue } from "./audio";
import { rememberTap } from "./flight";

export const TEXT_EXT = ["txt", "md", "json", "csv", "log", "srt", "vtt", "xml", "html", "htm", "js", "ts", "css", "py", "ini", "yml", "yaml", "conf", "sh"];

export function openFile(file: CloudFile, list?: CloudFile[]) {
  rememberTap();
  if (isNetworkOff() && !isOffline(file.key)) {
    notify(NOT_OFFLINE);
    return;
  }
  markOpened(file.key);
  if (file.missing.length) {
    notify(`${file.missing.length} part(s) of this file are missing in Telegram`);
    setUI({ viewer: { kind: "info", file } });
    return;
  }
  const ctx = list || useLibrary.getState().files.filter((f) => !f.trashed && f.folder === file.folder);
  if (file.category === "photo") return setUI({ viewer: { kind: "photo", file, list: ctx.filter((f) => f.category === "photo") } });
  if (file.category === "video") return setUI({ viewer: { kind: "video", file, list: ctx.filter((f) => f.category === "video") } });
  if (file.category === "audio") {
    const q = ctx.filter((f) => f.category === "audio");
    const i = q.findIndex((f) => f.key === file.key);
    return i < 0 ? playQueue([file], 0) : playQueue(q, i);
  }
  const ext = extOf(file.name);
  if (ext === "pdf") return setUI({ viewer: { kind: "pdf", file } });
  if (archiveType(file.name)) return setUI({ viewer: { kind: "archive", file } });
  if (TEXT_EXT.includes(ext) && file.size < 5 * 1024 * 1024) return setUI({ viewer: { kind: "text", file } });
  setUI({ viewer: { kind: "info", file } });
}

/**
 * A URL the browser can load for this file: streamed through the service worker when
 * available, otherwise downloaded into memory first (small files only).
 */
export function useFileUrl(file: CloudFile | null, maxMemory = 300 * 1024 * 1024) {
  const [state, setState] = useState<{ url: string | null; progress: number; error: string }>({ url: null, progress: 0, error: "" });
  useEffect(() => {
    if (!file) return;
    if (streamingAvailable()) {
      setState({ url: streamUrl(file), progress: 1, error: "" });
      return;
    }
    if (file.size > maxMemory) {
      setState({ url: null, progress: 0, error: "This file is too large to open without streaming support in this browser. Download it instead." });
      return;
    }
    let live = true;
    let url: string | null = null;
    setState({ url: null, progress: 0, error: "" });
    readAll(file, (n) => live && setState((s) => ({ ...s, progress: n / file.size })))
      .then((b) => {
        url = URL.createObjectURL(b);
        if (live) setState({ url, progress: 1, error: "" });
      })
      .catch((e) => live && setState({ url: null, progress: 0, error: plainText(e) }));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file?.key]);
  return state;
}
