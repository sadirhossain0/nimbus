/**
 * The built-in video engine, page side (Windows / Mac / Linux apps).
 *
 * The computer's own player (Chromium's) plays H.264, VP9, AV1 and AAC/MP3/Opus, and HEVC where the
 * computer has it. Many videos from Telegram channels use something else: DivX/Xvid (MPEG-4 part 2),
 * 10-bit H.264, AC-3/E-AC-3/DTS sound, AVI or TS files. Some fail outright; the sound ones often play
 * silently with no error at all. So the app looks inside each video (`probeVideo`), and when the
 * computer can't play all of it, the desktop app's ffmpeg converts it on the fly: only the sound when
 * the picture is fine (light), or the picture too.
 *
 * `EngineMedia` stands in for the <video> element (the same shape the Android player uses), so the
 * player keeps one object whether a video plays as it is or converted, and can switch mid-way.
 */
import { NS } from "../config";
import { readRange } from "./reader";
import { fileForKey } from "./stream";
import type { CloudFile } from "./types";

export interface ProbeTrack {
  codec: string;
  lang: string;
  channels?: string;
}
export interface Probe {
  ok: boolean;
  error?: string;
  token?: string;
  base?: string;
  container: string;
  duration: number;
  video: { codec: string; profile: string; pix: string; w: number; h: number } | null;
  audio: ProbeTrack[];
  subs: ProbeTrack[];
}
export type EngineMode = "direct" | "sound" | "video";
export interface Plan {
  mode: EngineMode;
  /** In words: what's in the file and what this computer can't play. */
  reason: string;
}

interface Bridge {
  available?(): Promise<boolean>;
  probe(key: string, size: number): Promise<Probe>;
  offset(play: string): Promise<number | null>;
  stop(play: string): Promise<void>;
  forget(token: string): Promise<void>;
  onRead(cb: (key: string, start: number, end: number) => Promise<Uint8Array>): void;
}
const bridge = (): Bridge | undefined => (window as any).NimbusDesktop?.engine;
export const engineAvailable = () => !!bridge();
const RANK: Record<EngineMode, number> = { direct: 0, sound: 1, video: 2 };
const rank = (m: EngineMode | undefined) => (m ? RANK[m] : -1);

let ready: Promise<boolean> | null = null;
/** Is ffmpeg actually there (not only the app's bridge to it)? */
export function engineReady(): Promise<boolean> {
  const b = bridge();
  if (!b) return Promise.resolve(false);
  return (ready ||= Promise.resolve(b.available?.() ?? true).catch(() => false));
}

let installed = false;
function install() {
  const b = bridge();
  if (!b || installed) return;
  installed = true;
  // ffmpeg reads the file through the page, which has the Telegram connection (and the vault key).
  b.onRead(async (key, start, end) => {
    const f = fileForKey(key);
    if (!f) throw new Error("not found");
    return readRange(f, start, Math.min(end, f.size));
  });
}

const probes = new Map<string, Promise<Probe | null>>();
/** What's inside a video: container, picture and sound formats, length. Null without the engine. */
export function probeVideo(file: CloudFile): Promise<Probe | null> {
  const b = bridge();
  if (!b) return Promise.resolve(null);
  install();
  let p = probes.get(file.key);
  if (!p) {
    p = b.probe(file.key, file.size).catch((e) => ({ ok: false, error: String(e?.message || e) }) as Probe);
    probes.set(file.key, p);
    p.then((r) => {
      if (r?.ok) return;
      probes.delete(file.key); // try again next time
      console.warn(`Video engine couldn't look inside a ${file.name.split(".").pop()} file: ${r?.error || "no answer"}`);
    });
  }
  return p;
}

// ---- what this computer can play -----------------------------------------------------------

const can = (type: string) => {
  try {
    if ((window as any).MediaSource?.isTypeSupported?.(type)) return true;
  } catch {
    /* old engines */
  }
  return !!document.createElement("video").canPlayType(type);
};

const NAMES: Record<string, string> = {
  h264: "H.264", hevc: "HEVC (H.265)", vp9: "VP9", vp8: "VP8", av1: "AV1", mpeg4: "MPEG-4 (DivX/Xvid)", msmpeg4v3: "DivX 3",
  mpeg2video: "MPEG-2", mpeg1video: "MPEG-1", vc1: "VC-1", wmv3: "Windows Media Video", wmv2: "Windows Media Video", h263: "H.263",
  theora: "Theora", mjpeg: "Motion JPEG", rv40: "RealVideo", rv30: "RealVideo", prores: "ProRes",
  aac: "AAC", mp3: "MP3", opus: "Opus", vorbis: "Vorbis", flac: "FLAC", ac3: "AC-3 (Dolby Digital)", eac3: "E-AC-3 (Dolby Digital Plus)",
  dts: "DTS", truehd: "Dolby TrueHD", mp2: "MP2", wmav2: "Windows Media Audio", wmapro: "Windows Media Audio", alac: "ALAC",
  avi: "AVI", mpegts: "MPEG-TS", flv: "FLV", asf: "Windows Media", mpeg: "MPEG", rm: "RealMedia",
};
export const formatName = (c: string) => NAMES[c] || (/^pcm_/.test(c) ? "PCM" : c.toUpperCase());

function pictureOk(v: NonNullable<Probe["video"]>): boolean {
  const ten = /10|12/.test(v.pix) || /10|12/.test(v.profile);
  switch (v.codec) {
    case "h264":
      if (/4:2:2|4:4:4/.test(v.profile) || /422|444/.test(v.pix)) return false;
      return can(`video/mp4; codecs="${ten ? "avc1.6E0028" : "avc1.640028"}"`);
    case "hevc":
      return can(`video/mp4; codecs="${ten ? "hvc1.2.4.L120.90" : "hvc1.1.6.L120.90"}"`);
    case "vp9":
      return can(`video/webm; codecs="${ten ? "vp09.02.40.10" : "vp09.00.40.08"}"`);
    case "av1":
      return can(`video/mp4; codecs="${ten ? "av01.0.08M.10" : "av01.0.08M.08"}"`);
    case "vp8":
      return can('video/webm; codecs="vp8"');
    default:
      return false;
  }
}

function soundOk(codec: string): boolean {
  switch (codec) {
    case "aac":
      return can('audio/mp4; codecs="mp4a.40.2"');
    case "mp3":
      return can("audio/mpeg") || can('audio/mp4; codecs="mp4a.69"');
    case "opus":
      return can('audio/webm; codecs="opus"');
    case "vorbis":
      return can('audio/webm; codecs="vorbis"');
    case "flac":
      return can("audio/flac") || can('audio/mp4; codecs="flac"');
    case "ac3":
      return can('audio/mp4; codecs="ac-3"');
    case "eac3":
      return can('audio/mp4; codecs="ec-3"');
    default:
      return false;
  }
}

/** Can this computer play the file as it is, only after converting its sound, or only fully converted? */
export function planFor(p: Probe, soundTrack = 0): Plan {
  const box = p.container.split(",")[0];
  const boxOk = /^(mov|matroska|ogg)$/.test(box);
  const pic = p.video ? pictureOk(p.video) : true;
  const snd = p.audio[soundTrack] || p.audio[0];
  const sndOk = snd ? soundOk(snd.codec) : true;
  const what = [p.video ? `${formatName(p.video.codec)} video` : "", snd ? `${formatName(snd.codec)} sound` : ""].filter(Boolean).join(" with ");
  if (!pic) return { mode: "video", reason: `This video is ${what}; this computer can't show its picture.` };
  if (!sndOk) return { mode: "sound", reason: `This video is ${what}; this computer can't play its sound.` };
  if (!boxOk) return { mode: "sound", reason: `This video is in ${formatName(box)} form, which this computer can't open.` };
  return { mode: "direct", reason: "" };
}

// A file that needed converting once still needs it next time: start converted straight away.
const MODES = `${NS}-engine-modes`;
function rememberMode(key: string, mode: EngineMode) {
  try {
    const m = JSON.parse(localStorage.getItem(MODES) || "{}");
    if (mode === "direct") delete m[key];
    else m[key] = mode;
    const keys = Object.keys(m);
    if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete m[k];
    localStorage.setItem(MODES, JSON.stringify(m));
  } catch {
    /* private mode */
  }
}
function knownMode(key: string): EngineMode | undefined {
  try {
    return JSON.parse(localStorage.getItem(MODES) || "{}")[key];
  } catch {
    return undefined;
  }
}

// ---- the stand-in for <video> --------------------------------------------------------------

const FORWARD = ["loadedmetadata", "timeupdate", "play", "pause", "ended", "error", "waiting", "playing", "canplay", "durationchange", "ratechange", "volumechange", "seeking", "seeked"];

/**
 * Plays a file as it is through the <video> element and, when the engine says it must, converted:
 * same object, same events, times in the film's own seconds either way.
 */
export class EngineMedia extends EventTarget {
  mode: EngineMode = "direct";
  /** Why it's converted (or why it can't play), in words. */
  reason = "";
  private probe: Probe | null = null;
  private offset = 0;
  private track = 0;
  /** One id per ffmpeg run: a late answer from a run that's been replaced is ignored. */
  private run = "";
  private metaSent = false;
  private el: HTMLVideoElement | null = null;
  private switching = false;
  private closed = false;
  private wantPlay = true;
  private stalls: number[] = [];

  constructor(private getEl: () => HTMLVideoElement | null, private file: CloudFile) {
    super();
  }

  /**
   * Hook up to the <video> element (after it's on the page) and look inside the file. `from`: where
   * playing will start (a resumed film), so a converted one starts there rather than at 0.
   */
  attach(from = 0) {
    const el = this.getEl();
    this.closed = false;
    if (!el || this.el === el) return;
    this.el = el;
    for (const t of FORWARD) el.addEventListener(t, (e) => this.onEvent(t, e));
    const known = knownMode(this.file.key);
    probeVideo(this.file).then((p) => {
      if (this.closed || !p?.ok || this.mode !== "direct") return;
      this.probe = p;
      const plan = planFor(p, this.track);
      this.reason = plan.reason;
      // A file that couldn't play as it was last time starts the way it played in the end.
      const mode = rank(known) > rank(plan.mode) ? known! : plan.mode;
      if (mode !== "direct") this.switchTo(mode, this.metaSent ? el.currentTime : from);
    });
  }

  private onEvent(type: string, _e: Event) {
    if (this.closed) return;
    const el = this.el!;
    if (type === "error") {
      const code = el.error?.code;
      // An error left over from the load just replaced (the element has moved on): not this one's.
      if (!code) return;
      const decode = code === 3 || code === 4;
      // Converted and the stream broke off (ffmpeg stopped, Telegram too slow): carry on from here.
      if (this.mode !== "direct" && !decode) return this.stalled();
      // Couldn't play it as it is: convert what the file needs; if converting the sound wasn't
      // enough, the picture too. A network failure isn't the file's fault: no converting for that.
      if (this.mode !== "video" && decode) {
        const was = this.run;
        this.whenProbed().then((p) => {
          // Already switched meanwhile (the look inside the file finished first): that load decides.
          if (this.closed || this.run !== was) return;
          if (!p?.ok) return this.fire("error");
          this.probe = p;
          const plan = planFor(p, this.track);
          const next: EngineMode = this.mode === "sound" ? "video" : plan.mode !== "direct" ? plan.mode : "sound";
          this.reason ||= plan.reason || "This computer couldn't play this video as it is.";
          this.switchTo(next, this.currentTime);
        });
        return;
      }
      return this.fire("error");
    }
    if (type === "ended" && this.mode !== "direct") {
      // The converted stream stopped before the film's end: carry on rather than calling it finished.
      const dur = this.probe?.duration || 0;
      if (dur && this.currentTime < dur - 3) return this.stalled();
    }
    if (type === "loadedmetadata") {
      if (this.metaSent) return; // a restart after a jump or a switch: not a new film
      this.metaSent = true;
    }
    if (type === "durationchange" && this.mode !== "direct") return;
    if ((type === "pause" || type === "play" || type === "waiting") && this.switching) return;
    this.fire(type);
  }

  /** The converted stream stopped early: start it again from here, a few times a minute at most. */
  private stalled() {
    const now = Date.now();
    this.stalls = this.stalls.filter((x) => now - x < 60000).concat(now);
    if (this.stalls.length <= 3) this.restart(this.currentTime, true);
    else this.fire("error");
  }

  private async whenProbed() {
    return this.probe || (await probeVideo(this.file));
  }

  private fire(type: string) {
    this.dispatchEvent(new Event(type));
  }

  private switchTo(mode: EngineMode, at: number) {
    const el = this.el;
    if (!el || !this.probe?.base || this.closed) return;
    const tracksChange = this.mode === "direct";
    this.mode = mode;
    rememberMode(this.file.key, mode);
    // The stream comes from the engine's own address: CORS lets the sound effects hear it.
    el.crossOrigin = "anonymous";
    this.restart(at);
    if (tracksChange) setTimeout(() => this.fire("audiotrackschange"));
  }

  private restart(at: number, play?: boolean) {
    const el = this.el!;
    const b = bridge()!;
    if (play !== undefined) this.wantPlay = play;
    else if (!this.switching) this.wantPlay = this.metaSent ? !el.paused : true;
    this.switching = true;
    this.offset = at;
    const old = this.run;
    const run = (this.run = Math.random().toString(36).slice(2));
    if (old) b.stop(old).catch(() => {});
    const q = new URLSearchParams({ play: run, t: at.toFixed(3), mode: this.mode === "video" ? "video" : "sound", a: String(this.track) });
    el.src = `${this.probe!.base}?${q}`;
    const done = () => {
      el.removeEventListener("canplay", done);
      if (this.run !== run) return;
      this.switching = false;
      if (this.wantPlay) el.play().catch(() => {});
      this.fire("timeupdate");
    };
    el.addEventListener("canplay", done);
    b.offset(run).then((o) => {
      if (o !== null && o !== undefined && !this.closed && this.run === run) this.offset = o;
    });
  }

  // ---- what the player reads and sets ----
  get currentTime() {
    const el = this.el;
    if (!el) return 0;
    return this.mode === "direct" ? el.currentTime : this.offset + (this.switching ? 0 : el.currentTime);
  }
  set currentTime(t: number) {
    const el = this.el;
    if (!el) return;
    if (this.mode === "direct") {
      el.currentTime = t;
      return;
    }
    // Inside what's already converted: just move there. Elsewhere: convert from there.
    const rel = t - this.offset;
    const b = el.buffered;
    if (rel >= 0 && b.length && rel <= b.end(b.length - 1)) el.currentTime = rel;
    else this.restart(Math.max(0, t));
    this.fire("seeking");
  }
  get duration() {
    const el = this.el;
    if (this.mode !== "direct" && this.probe?.duration) return this.probe.duration;
    return el?.duration ?? NaN;
  }
  get paused() {
    return this.switching ? !this.wantPlay : this.el?.paused ?? true;
  }
  play() {
    this.wantPlay = true;
    return this.switching ? Promise.resolve() : this.el?.play() ?? Promise.resolve();
  }
  pause() {
    this.wantPlay = false;
    this.el?.pause();
  }
  get ended() {
    return !!this.el?.ended;
  }
  get buffered() {
    const el = this.el;
    const off = this.mode === "direct" ? 0 : this.offset;
    const b = el?.buffered;
    return { length: b?.length || 0, start: (i: number) => off + (b?.start(i) || 0), end: (i: number) => off + (b?.end(i) || 0) };
  }
  get playbackRate() {
    return this.el?.playbackRate ?? 1;
  }
  set playbackRate(r: number) {
    if (this.el) this.el.playbackRate = r;
  }
  get volume() {
    return this.el?.volume ?? 1;
  }
  set volume(v: number) {
    if (this.el) this.el.volume = v;
  }
  get muted() {
    return !!this.el?.muted;
  }
  set muted(m: boolean) {
    if (this.el) this.el.muted = m;
  }
  get error() {
    return this.el?.error ?? null;
  }
  get textTracks() {
    return this.el?.textTracks;
  }
  get videoWidth() {
    return this.el?.videoWidth ?? 0;
  }
  get videoHeight() {
    return this.el?.videoHeight ?? 0;
  }
  /** Sound tracks: the element's own as it plays; the file's when converted (picking one converts again). */
  get audioTracks(): any {
    if (this.mode === "direct") return (this.el as any)?.audioTracks;
    const list = this.probe?.audio || [];
    const self = this;
    const tracks = list.map((a, i) => ({
      id: String(i),
      label: [a.lang && a.lang !== "und" ? a.lang.toUpperCase() : `Track ${i + 1}`, formatName(a.codec), a.channels].filter(Boolean).join(" · "),
      language: a.lang,
      supported: true,
      get enabled() {
        return self.track === i;
      },
      set enabled(on: boolean) {
        if (on && self.track !== i) {
          self.track = i;
          self.restart(self.currentTime, !self.paused);
          setTimeout(() => self.fire("audiotrackschange"));
        }
      },
    }));
    return Object.assign(tracks, { length: tracks.length });
  }
  requestPictureInPicture() {
    return this.el!.requestPictureInPicture();
  }

  close() {
    this.closed = true;
    if (this.run) bridge()?.stop(this.run).catch(() => {});
  }
}

/** For the player's error screen: what's in the file, in words (null when unknown). */
export async function describeVideo(file: CloudFile): Promise<string | null> {
  const p = await probeVideo(file);
  if (!p?.ok) return null;
  const snd = p.audio[0];
  return [p.video ? `${formatName(p.video.codec)}${p.video.profile ? ` (${p.video.profile})` : ""} video` : "no picture", snd ? `${formatName(snd.codec)} sound` : "no sound"].join(", ") + ` in ${formatName(p.container.split(",")[0])} form`;
}
