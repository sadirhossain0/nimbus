/** Loads artwork stored in Telegram (posters, backdrops, preview sheets) as image URLs, cached on the device. */
import { NS } from "@config";
import { readAll } from "@core/reader";
import { thumbUrl } from "@core/thumbs";
import type { CloudFile } from "@core/types";
import { createStore, get, set } from "idb-keyval";
import { useEffect, useState } from "react";
import type { Title, Video } from "./model";

const store = createStore(`${NS}-art`, "images");
const urls = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();
let running = 0;
const queue: (() => void)[] = [];

/** At most a few downloads at once, so artwork never starves video playback. */
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 3) await new Promise<void>((r) => queue.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    queue.shift()?.();
  }
}

export function imageUrl(file: CloudFile | undefined | null): Promise<string | null> {
  if (!file) return Promise.resolve(null);
  const key = `${file.key}:${file.parts[0]?.id}`;
  if (urls.has(key)) return Promise.resolve(urls.get(key)!);
  if (pending.has(key)) return pending.get(key)!;
  const p = (async () => {
    let blob: Blob | undefined = await get(key, store).catch(() => undefined);
    if (!blob) {
      blob = await slot(() => readAll(file)).catch(() => undefined);
      if (blob) set(key, blob, store).catch(() => {});
    }
    const url = blob ? URL.createObjectURL(new Blob([blob], { type: "image/jpeg" })) : null;
    if (url) urls.set(key, url);
    pending.delete(key);
    return url;
  })();
  pending.set(key, p);
  return p;
}

export const cachedImage = (file: CloudFile | undefined | null) => (file ? urls.get(`${file.key}:${file.parts[0]?.id}`) ?? undefined : undefined);

/** Best picture for a video: engine frame, then Telegram's own thumbnail. */
export async function videoPicture(v: Video | undefined, wide = false): Promise<string | null> {
  if (!v) return null;
  const own = await imageUrl(wide ? v.art.backdrop || v.art.thumb : v.art.thumb || v.art.backdrop);
  if (own) return own;
  return thumbUrl(v.file).catch(() => null);
}

export function useVideoPicture(v: Video | undefined, wide = false) {
  const own = wide ? v?.art.backdrop || v?.art.thumb : v?.art.thumb || v?.art.backdrop;
  const [url, setUrl] = useState<string | null | undefined>(() => cachedImage(own));
  useEffect(() => {
    let live = true;
    setUrl(cachedImage(own));
    videoPicture(v, wide).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [v?.file.key, own?.key, wide]);
  return url;
}

/** A title's picture: its first video with artwork. */
export function titleVideo(t: Title) {
  return t.videos.find((v) => v.art.backdrop || v.art.thumb) || t.videos[0];
}
