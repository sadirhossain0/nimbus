/**
 * Android / Android TV: the app's native player (window.NimbusPlayer, ExoPlayer) behind the page.
 * NativeMedia looks like a <video> element to the player screen — same properties and events —
 * so the controls, seek previews and progress saving work the same. Subtitles are drawn by the page.
 */
import { prefetch, readRange } from "@core/reader";
import { fileForKey } from "@core/stream";
import { NS } from "@config";

const np = () => (window as any).NimbusPlayer;

/** Settings can switch back to the browser's player (if the native one misbehaves on a device). */
export const NATIVE_PREF = `${NS}-native-player`;

export const nativePlayerExists = () => {
  try {
    return !!np()?.available?.();
  } catch {
    return false;
  }
};

export function nativePlayerAvailable() {
  try {
    if (localStorage.getItem(NATIVE_PREF) === "off") return false;
    return !!np()?.available?.();
  } catch {
    return false;
  }
}

function base64(u: Uint8Array) {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(s);
}

/** The native player reads video bytes through the page: same reader, cache and offline copies. */
export function installNativeBridge() {
  (window as any).__nimbusRange = async (id: number, key: string, start: number, end: number) => {
    try {
      const file = fileForKey(key);
      if (!file) throw new Error("This video isn't in the library any more.");
      const data = await readRange(file, start, end);
      np()?.rangeData(id, base64(data));
      prefetch(file, end);
    } catch (e: any) {
      np()?.rangeError(id, String(e?.message || e));
    }
  };
}

interface NativeState {
  open?: boolean;
  pos?: number;
  dur?: number;
  buf?: number;
  playing?: boolean;
  playWhenReady?: boolean;
  buffering?: boolean;
  ended?: boolean;
  error?: string;
  audio?: { i: number; label: string; lang: string; sel: boolean; ok?: boolean }[];
}

export class NativeMedia extends EventTarget {
  private s: NativeState = {};
  private timer: any = null;
  private metaSent = false;
  private wasPaused = true;
  private wasBuffering = false;
  private endedSent = false;
  private errorSent = false;
  private lastAudio = "";

  constructor(private key: string, private size: number) {
    super();
  }

  open(startSec = 0) {
    np().open(this.key, this.size, startSec);
    this.timer = setInterval(() => this.poll(), 250);
  }

  close() {
    clearInterval(this.timer);
    this.timer = null;
    try {
      np().close();
    } catch {
      /* page closing */
    }
  }

  private fire(type: string) {
    this.dispatchEvent(new Event(type));
  }

  private poll() {
    let s: NativeState;
    try {
      s = JSON.parse(np().state());
    } catch {
      return;
    }
    if (!s.open) return;
    this.s = s;
    if (s.error && !this.errorSent) {
      this.errorSent = true;
      this.fire("error");
      return;
    }
    if (!this.metaSent && (s.dur || 0) > 0) {
      this.metaSent = true;
      this.fire("loadedmetadata");
    }
    const audio = JSON.stringify(s.audio || []);
    if (audio !== this.lastAudio) {
      this.lastAudio = audio;
      this.fire("audiotrackschange");
    }
    const paused = !s.playWhenReady;
    if (paused !== this.wasPaused) {
      this.wasPaused = paused;
      this.fire(paused ? "pause" : "play");
    }
    if (!!s.buffering !== this.wasBuffering) {
      this.wasBuffering = !!s.buffering;
      this.fire(s.buffering ? "waiting" : "playing");
    }
    if (s.ended && !this.endedSent) {
      this.endedSent = true;
      this.fire("ended");
    }
    this.fire("timeupdate");
  }

  get currentTime() {
    return this.s.pos || 0;
  }
  set currentTime(t: number) {
    this.s.pos = t;
    this.endedSent = false;
    np().seek(t);
  }
  get duration() {
    return (this.s.dur || 0) > 0 ? this.s.dur! : NaN;
  }
  get paused() {
    return !this.s.playWhenReady;
  }
  play() {
    this.s.playWhenReady = true;
    np().play();
    return Promise.resolve();
  }
  pause() {
    this.s.playWhenReady = false;
    np().pause();
  }
  get buffered() {
    const b = this.s.buf || 0;
    return { length: b > 0 ? 1 : 0, start: () => 0, end: () => b };
  }
  /** Like HTMLMediaElement.audioTracks: enabling one switches to it. */
  get audioTracks() {
    const list = this.s.audio || [];
    const out: any = { length: list.length };
    list.forEach((t, i) => {
      out[i] = {
        id: String(t.i),
        label: t.label,
        language: t.lang,
        supported: t.ok !== false,
        get enabled() {
          return t.sel;
        },
        set enabled(on: boolean) {
          if (on) {
            np().setAudio(t.i);
            list.forEach((x) => (x.sel = x === t));
          }
        },
      };
    });
    return out;
  }
  get error() {
    return this.s.error ? { code: 4, message: this.s.error } : null;
  }
  get textTracks(): TextTrack[] {
    return [];
  }
}
