/** One app-wide audio element: keeps playing while you browse, with lock-screen controls. */
import { create } from "zustand";
import { getPosition, savePosition } from "../../core/history";
import { readAll } from "../../core/reader";
import { streamingAvailable, streamUrl } from "../../core/stream";
import { thumbUrl } from "../../core/thumbs";
import type { CloudFile } from "../../core/types";
import { APP_NAME } from "../../config";

interface AudioState {
  queue: CloudFile[];
  index: number;
  playing: boolean;
  time: number;
  duration: number;
  rate: number;
  shuffle: boolean;
  repeat: "off" | "all" | "one";
  expanded: boolean;
  loading: boolean;
  error: string;
}

export const useAudio = create<AudioState>(() => ({
  queue: [], index: 0, playing: false, time: 0, duration: 0, rate: 1, shuffle: false, repeat: "off", expanded: false, loading: false, error: "",
}));

const A = () => useAudio.getState();
let el: HTMLAudioElement | null = null;
let blobUrl: string | null = null;
let lastSave = 0;

function audio() {
  if (el) return el;
  el = new Audio();
  el.preload = "auto";
  el.addEventListener("timeupdate", () => {
    useAudio.setState({ time: el!.currentTime });
    const f = current();
    if (f && el!.duration > 600 && Date.now() - lastSave > 5000) {
      lastSave = Date.now();
      savePosition(f.key, el!.currentTime, el!.duration);
    }
  });
  el.addEventListener("durationchange", () => useAudio.setState({ duration: isFinite(el!.duration) ? el!.duration : 0 }));
  el.addEventListener("play", () => useAudio.setState({ playing: true }));
  el.addEventListener("pause", () => useAudio.setState({ playing: false }));
  el.addEventListener("playing", () => useAudio.setState({ loading: false }));
  el.addEventListener("waiting", () => useAudio.setState({ loading: true }));
  el.addEventListener("error", () => useAudio.setState({ loading: false, error: "Can't play this audio format in the browser." }));
  el.addEventListener("ended", () => {
    const f = current();
    if (f) savePosition(f.key, 0, 0);
    if (A().repeat === "one") {
      el!.currentTime = 0;
      el!.play();
    } else next(true);
  });
  const ms = navigator.mediaSession;
  if (ms) {
    ms.setActionHandler("play", () => toggle(true));
    ms.setActionHandler("pause", () => toggle(false));
    ms.setActionHandler("nexttrack", () => next());
    ms.setActionHandler("previoustrack", () => prev());
    ms.setActionHandler("seekto", (d) => d.seekTime != null && seek(d.seekTime));
  }
  return el;
}

export const current = () => A().queue[A().index];

async function load(i: number) {
  const f = A().queue[i];
  if (!f) return;
  const a = audio();
  useAudio.setState({ index: i, time: 0, duration: 0, loading: true, error: "" });
  if (blobUrl) URL.revokeObjectURL(blobUrl);
  blobUrl = null;
  if (streamingAvailable()) a.src = streamUrl(f);
  else {
    blobUrl = URL.createObjectURL(await readAll(f));
    a.src = blobUrl;
  }
  a.playbackRate = A().rate;
  const pos = getPosition(f.key);
  if (pos) a.currentTime = pos.t;
  a.play().catch(() => useAudio.setState({ loading: false }));
  if (navigator.mediaSession) {
    const art = await thumbUrl(f).catch(() => null);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: f.name.replace(/\.[^.]+$/, ""),
      artist: APP_NAME,
      album: f.folder === "/" ? "Cloud" : f.folder,
      artwork: art ? [{ src: art, sizes: "320x320", type: "image/jpeg" }] : [],
    });
  }
}

export function playQueue(list: CloudFile[], index = 0, shuffle = false) {
  if (!list.length) return;
  useAudio.setState({ queue: list, shuffle });
  load(shuffle ? Math.floor(Math.random() * list.length) : Math.max(0, index));
}

export function toggle(play?: boolean) {
  const a = audio();
  if (play ?? a.paused) a.play().catch(() => {});
  else a.pause();
}

export function next(auto = false) {
  const { queue, index, shuffle, repeat } = A();
  if (!queue.length) return;
  if (shuffle && queue.length > 1) {
    let n = index;
    while (n === index) n = Math.floor(Math.random() * queue.length);
    return load(n);
  }
  if (index + 1 < queue.length) return load(index + 1);
  if (repeat === "all" || !auto) return load(0);
  useAudio.setState({ playing: false });
}

export function prev() {
  const a = audio();
  if (a.currentTime > 4) a.currentTime = 0;
  else load(Math.max(0, A().index - 1));
}

export function seek(t: number) {
  audio().currentTime = t;
}

export function setRate(r: number) {
  audio().playbackRate = r;
  useAudio.setState({ rate: r });
}

export function playAt(i: number) {
  load(i);
}

export function stopAudio() {
  const a = audio();
  a.pause();
  a.removeAttribute("src");
  a.load();
  useAudio.setState({ queue: [], index: 0, playing: false, expanded: false });
}
