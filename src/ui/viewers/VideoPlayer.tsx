import { ArrowBackRounded, DownloadRounded, Forward10Rounded, PauseRounded, PlayArrowRounded, Replay10Rounded } from "@mui/icons-material";
import { Box, Button, CircularProgress, IconButton, Menu, MenuItem, Snackbar, Typography, useMediaQuery } from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { EngineMedia, describeVideo, engineAvailable, engineReady } from "../../core/engine";
import { getPosition, savePosition } from "../../core/history";
import { native } from "../../core/android";
import { useLibrary } from "../../core/library";
import { haptic } from "../../core/haptics";
import { extOf } from "../../core/meta";
import { readAll } from "../../core/reader";
import { settings } from "../../core/settings";
import type { CloudFile } from "../../core/types";
import { actDownload } from "../actions";
import { fmtTime } from "../common";
import { GLASS, liftCues } from "../glass";
import { setUI } from "../store";
import { useFileUrl } from "./open";
import { VideoControls } from "./VideoControls";
import { NS } from "../../config";

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
/** Menus open above their button, in the same glass, and inside the player so full screen shows them too. */
const ABOVE = {
  anchorOrigin: { vertical: "top", horizontal: "center" }, transformOrigin: { vertical: "bottom", horizontal: "center" },
  slotProps: { paper: { sx: { ...GLASS, bgcolor: "rgba(28,28,32,.82)", backgroundImage: "none", borderRadius: "14px", mt: -1.5, minWidth: 120, maxWidth: 360, "& .MuiMenuItem-root.Mui-selected": { bgcolor: "rgba(255,255,255,.16)" } } } },
} as const;
/** How loud, remembered on this device. */
const VOLUME = `${NS}-volume`;
const loadVolume = (): { level: number; muted: boolean } => {
  try {
    return { level: 1, muted: false, ...JSON.parse(localStorage.getItem(VOLUME) || "{}") };
  } catch {
    return { level: 1, muted: false };
  }
};
const stem = (n: string) => n.replace(/\.[^.]+$/, "").toLowerCase();

export function srtToVtt(text: string) {
  if (text.trimStart().startsWith("WEBVTT")) return text;
  return "WEBVTT\n\n" + text.replace(/\r/g, "").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
}

export function VideoPlayer({ file, list }: { file: CloudFile; list: CloudFile[] }) {
  const [cur, setCur] = useState(file);
  const idx = list.findIndex((f) => f.key === cur.key);
  const { url, progress, error } = useFileUrl(cur, 300 * 1024 * 1024);
  const ref = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [rate, setRate] = useState(() => Number(localStorage.getItem(`${NS}-rate`) || 1));
  const [rateEl, setRateEl] = useState<HTMLElement | null>(null);
  const [subEl, setSubEl] = useState<HTMLElement | null>(null);
  const [sub, setSub] = useState<{ url: string; label: string } | null>(null);
  const [playErr, setPlayErr] = useState("");
  const [resumed, setResumed] = useState<number | null>(null);
  const lastSave = useRef(0);
  // Desktop app: the built-in engine converts what this computer can't play (DivX, AVI, AC-3/DTS
  // sound, …). It stands in for the <video> element, in the film's own time.
  const engine = useMemo(() => (engineAvailable() ? new EngineMedia(() => ref.current, cur) : null), [cur.key]);
  const media = (): any => engine || ref.current;
  const [, tick] = useState(0);
  // A finger gets big buttons on the picture; a mouse gets the floating panel, and the sound's volume.
  const touch = !useMediaQuery("(hover: hover) and (pointer: fine)", { noSsr: true });
  const [ui, setUi] = useState(true);
  const [waiting, setWaiting] = useState(true);
  const [full, setFull] = useState(false);
  const [flash, setFlash] = useState<{ kind: "play" | "pause" | "back" | "fwd"; n: number } | null>(null);
  const hide = useRef<any>();
  const tapped = useRef({ at: 0, x: 0 });
  const over = useRef(false);
  const all = useLibrary((s) => (file.vault ? s.vaultFiles : s.files));
  // Subtitles next to it in your own folders (a chat's or a space's video doesn't borrow yours).
  const theirs = cur.src.startsWith("chat:") || cur.src.startsWith("space:");
  const subs = all
    .filter((f) => !theirs && !f.trashed && f.folder === cur.folder && ["srt", "vtt"].includes(extOf(f.name)))
    .sort((a, b) => Number(stem(b.name).startsWith(stem(cur.name))) - Number(stem(a.name).startsWith(stem(cur.name))));

  useEffect(() => {
    setPlayErr("");
    setResumed(null);
    setSub(null);
    const match = subs.find((s) => stem(s.name).startsWith(stem(cur.name)));
    if (match) loadSub(match);
  }, [cur.key]);

  async function loadSub(f: CloudFile | File) {
    const text = f instanceof File ? await f.text() : await (await readAll(f)).text();
    const blob = new Blob([srtToVtt(text)], { type: "text/vtt" });
    setSub({ url: URL.createObjectURL(blob), label: f.name });
  }

  const onMeta = () => {
    const v = media();
    v.playbackRate = rate;
    if (!touch) {
      const vol = loadVolume();
      v.volume = vol.level;
      v.muted = vol.muted;
    }
    const pos = settings().rememberPosition ? getPosition(cur.key) : undefined;
    if (pos && pos.t < v.duration - 10) {
      v.currentTime = pos.t;
      setResumed(pos.t);
    }
  };
  const onTime = () => {
    const v = media();
    tick((n) => n + 1);
    if (Date.now() - lastSave.current > 4000 && settings().rememberPosition) {
      lastSave.current = Date.now();
      savePosition(cur.key, v.currentTime, v.duration);
    }
  };
  const onEnded = () => {
    savePosition(cur.key, 0, 0);
    if (settings().autoplayNext) step(1);
  };
  const onErr = async () => {
    if (engine && !(await engineReady())) return setPlayErr("This app's video engine is missing, so it can only play what this computer plays by itself. Reinstall Nimbus to get it back.");
    const inside = engine ? await describeVideo(cur).catch(() => null) : null;
    setPlayErr(engine
      ? `This video couldn't be played${inside ? `: it's ${inside}` : ""}. It may be damaged or only partly uploaded.`
      : "This browser can't play this video format (often MKV/HEVC/AVI). Download it and open it with a video app.");
  };
  // Playback events come through the engine when there is one (it hides its own restarts).
  useEffect(() => {
    if (!url || playErr) return;
    const pos = settings().rememberPosition ? getPosition(cur.key) : undefined;
    engine?.attach(pos?.t || 0);
    const m = media();
    if (!m) return;
    const on: [string, () => void][] = [["loadedmetadata", onMeta], ["timeupdate", onTime], ["ended", onEnded], ["error", onErr], ["play", () => { tick((n) => n + 1); poke(); }], ["pause", () => { tick((n) => n + 1); poke(); }],
      ["durationchange", () => tick((n) => n + 1)], ["progress", () => tick((n) => n + 1)], ["volumechange", () => tick((n) => n + 1)], ["seeking", () => tick((n) => n + 1)],
      ["waiting", () => setWaiting(true)], ["playing", () => setWaiting(false)], ["canplay", () => setWaiting(false)], ["seeked", () => setWaiting(false)]];
    setWaiting(true);
    for (const [t, f] of on) m.addEventListener(t, f);
    return () => {
      for (const [t, f] of on) m.removeEventListener(t, f);
    };
  }, [url, cur.key, playErr]);
  useEffect(() => () => engine?.close(), [engine]);

  const close = () => {
    const v = media();
    if (v && settings().rememberPosition) savePosition(cur.key, v.currentTime, v.duration);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    setUI({ viewer: null });
  };
  const step = (d: number) => {
    const n = list[idx + d];
    if (n) {
      const v = media();
      if (v) savePosition(cur.key, v.currentTime, v.duration);
      setCur(n);
    }
  };
  const fullscreen = async () => {
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
    const v = ref.current;
    if (v) native?.setFullscreenOrientation(v.videoHeight > v.videoWidth ? "portrait" : "landscape");
    try {
      await box.current!.requestFullscreen();
      await (screen.orientation as any)?.lock?.("landscape");
    } catch {
      // iPhones only give the video itself the whole screen, with their own controls.
      if (!document.fullscreenElement) (v as any)?.webkitEnterFullscreen?.();
    }
  };
  const canPip = typeof document !== "undefined" && !!document.pictureInPictureEnabled && !native;
  const pip = () => { (document.pictureInPictureElement ? document.exitPictureInPicture() : ref.current?.requestPictureInPicture())?.catch(() => {}); };

  /** The controls come up, and leave again after a moment of playing without the mouse on them. */
  const poke = () => {
    setUi(true);
    clearTimeout(hide.current);
    hide.current = setTimeout(() => { if (!media()?.paused && !over.current) setUi(false); }, 2600);
  };
  const show = (kind: "play" | "pause" | "back" | "fwd") => setFlash({ kind, n: Date.now() });
  const toggle = () => {
    const m = media();
    if (!m) return;
    if (!touch) show(m.paused ? "play" : "pause");
    if (m.paused) m.play()?.catch?.(() => {});
    else m.pause();
    poke();
  };
  const seek = (t: number) => {
    const m = media();
    if (!m || !Number.isFinite(m.duration)) return;
    m.currentTime = Math.max(0, Math.min(m.duration - 0.2, t));
    tick((n) => n + 1);
    poke();
  };
  const skip = (d: number) => {
    seek((media()?.currentTime || 0) + d);
    show(d < 0 ? "back" : "fwd");
    haptic("tap");
  };
  const volume = (level: number, muted: boolean) => {
    const m = media();
    if (!m) return;
    m.volume = Math.max(0, Math.min(1, level));
    m.muted = muted;
    localStorage.setItem(VOLUME, JSON.stringify({ level: m.volume, muted }));
    poke();
  };
  /** Mouse: play or pause, twice for full screen. Finger: controls on and off, twice on a side for 10 seconds. */
  const press = (e: React.MouseEvent) => {
    if (!touch) return toggle();
    const x = e.clientX / window.innerWidth, was = tapped.current, now = Date.now();
    const twice = now - was.at < 300 && (x < 0.4) === (was.x < 0.4) && (x < 0.4 || x > 0.6);
    tapped.current = { at: now, x };
    if (twice) {
      skip(x < 0.4 ? -10 : 10);
      clearTimeout(hide.current);
      return setUi(!!media()?.paused); // only the flash, not the buttons under it
    }
    if (ui && !media()?.paused) {
      clearTimeout(hide.current);
      setUi(false);
    } else poke();
  };
  useEffect(() => {
    poke();
    const fs = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", fs);
    return () => {
      clearTimeout(hide.current);
      document.removeEventListener("fullscreenchange", fs);
    };
  }, []);
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || rateEl || subEl) return;
    const el = e.target as HTMLElement, m = media();
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if ((k === " " || k === "Enter") && el.closest?.("button, a, [role=button]")) return poke();
    if (/^(Arrow|Home|End|Page)/.test(k) && el.closest?.(".MuiSlider-root")) return poke();
    if (k === " " || k === "k") toggle();
    else if (k === "ArrowLeft") skip(-10);
    else if (k === "ArrowRight") skip(10);
    else if (k === "ArrowUp" && m) volume(m.volume + 0.1, false);
    else if (k === "ArrowDown" && m) volume(m.volume - 0.1, m.volume <= 0.1);
    else if (k === "m" && m) volume(m.volume || 0.5, !m.muted);
    else if (k === "f" && !e.repeat) fullscreen();
    else if (k === "Escape" && !document.fullscreenElement) close();
    else return poke();
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);
  const broken = error || playErr;
  const shown = ui || !!broken || !!rateEl || !!subEl || !url;

  return (
    <Box className="nb-view" ref={box} onMouseMove={touch ? undefined : poke}
      sx={{ position: "fixed", inset: 0, bgcolor: "#000", zIndex: 1300, color: "#fff", overflow: "hidden", cursor: shown ? "default" : "none", ...liftCues(shown, touch ? 96 : 124),
        "& video::cue": { fontFamily: "Inter, system-ui, sans-serif", fontWeight: 600, backgroundColor: "rgba(0,0,0,.55)" } }} data-testid="video-player">
      {url && !playErr && (
        <video ref={ref} src={url} autoPlay playsInline style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain", background: "#000" }}
          data-testid="video" onClick={press} onDoubleClick={touch ? undefined : fullscreen}>
          {sub && <track kind="subtitles" src={sub.url} label={sub.label} srcLang="und" default />}
        </video>
      )}
      <Box sx={{ position: "absolute", top: 0, left: 0, right: 0, display: "flex", alignItems: "center", gap: 0.5, px: 1, pt: "max(8px, var(--top-inset))", pb: 4, background: "linear-gradient(rgba(0,0,0,.6), transparent)", zIndex: 1,
        opacity: shown ? 1 : 0, transition: `opacity var(--go-${shown ? "mid" : "fast"})`, pointerEvents: "none", "& > button": { pointerEvents: shown || !touch ? "auto" : "none" } }}>
        <IconButton color="inherit" onClick={close} aria-label="Close" onFocus={poke}><ArrowBackRounded /></IconButton>
        <Typography noWrap sx={{ flex: 1, fontWeight: 600, textShadow: "0 1px 6px rgba(0,0,0,.5)" }}>{cur.name.replace(/\.[a-z0-9]{2,5}$/i, "")}</Typography>
      </Box>
      {flash && (
        <Box key={flash.n} aria-hidden data-testid="video-flash" sx={{ position: "absolute", left: flash.kind === "back" ? "22%" : flash.kind === "fwd" ? "78%" : "50%", top: "50%", width: 84, height: 84, m: "-42px 0 0 -42px", borderRadius: "50%", bgcolor: "rgba(0,0,0,.5)", display: "grid", placeItems: "center", pointerEvents: "none",
          animation: "vpFlash .65s ease-out forwards", "@keyframes vpFlash": { from: { opacity: 1, transform: "scale(.85)" }, to: { opacity: 0, transform: "scale(1.15)" } },
          "@media (prefers-reduced-motion: reduce)": { animation: "vpFade .65s linear forwards", "@keyframes vpFade": { from: { opacity: 1 }, to: { opacity: 0 } } }, "& svg": { fontSize: 46 } }}>
          {flash.kind === "play" ? <PlayArrowRounded /> : flash.kind === "pause" ? <PauseRounded /> : flash.kind === "back" ? <Replay10Rounded /> : <Forward10Rounded />}
        </Box>
      )}
      {!broken && (!url || waiting) && (
        <Box sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", pointerEvents: "none", textAlign: "center" }}>
          <Box><CircularProgress sx={{ color: "#fff" }} />{!url && <Typography sx={{ mt: 1 }}>{progress ? `${Math.round(progress * 100)}%` : "Loading…"}</Typography>}</Box>
        </Box>
      )}
      {broken && (
        <Box sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", textAlign: "center", px: 4 }}>
          <Box sx={{ maxWidth: 520 }}>
            <Typography sx={{ mb: 2 }}>{broken}</Typography>
            <Button variant="contained" startIcon={<DownloadRounded />} onClick={() => actDownload([cur])}>Download</Button>
          </Box>
        </Box>
      )}
      {url && !broken && media() && (
        <Box onMouseEnter={touch ? undefined : () => { over.current = true; }} onMouseLeave={touch ? undefined : () => { over.current = false; poke(); }} onFocus={poke}>
          <VideoControls m={media()} shown={shown} touch={touch} waiting={waiting} rate={rate} subs={!!sub} full={full} pip={canPip} first={idx <= 0} last={idx >= list.length - 1}
            onToggle={toggle} onSeek={seek} onSkip={skip} onStep={list.length > 1 ? step : undefined} onVolume={volume} onRate={setRateEl} onSubs={setSubEl} onPip={pip} onFull={fullscreen} />
        </Box>
      )}
      <Menu anchorEl={rateEl} open={!!rateEl} container={() => box.current} {...ABOVE} onClose={() => setRateEl(null)}>
        {RATES.map((r) => (
          <MenuItem key={r} selected={r === rate} onClick={() => { setRate(r); localStorage.setItem(`${NS}-rate`, String(r)); const m = media(); if (m) m.playbackRate = r; setRateEl(null); }}>{r}×</MenuItem>
        ))}
      </Menu>
      <Menu anchorEl={subEl} open={!!subEl} container={() => box.current} {...ABOVE} onClose={() => setSubEl(null)}>
        <MenuItem selected={!sub} onClick={() => { setSub(null); setSubEl(null); }}>Off</MenuItem>
        {subs.map((s) => <MenuItem key={s.key} onClick={() => { loadSub(s); setSubEl(null); }}>{s.name}</MenuItem>)}
        <MenuItem component="label">
          Load from device…
          <input hidden type="file" accept=".srt,.vtt" onChange={(e) => { const f = e.target.files?.[0]; if (f) loadSub(f); setSubEl(null); }} />
        </MenuItem>
      </Menu>
      <Snackbar open={resumed !== null} autoHideDuration={5000} onClose={() => setResumed(null)} message={`Continuing from ${fmtTime(resumed || 0)}`}
        action={<Button size="small" onClick={() => { const m = media(); if (m) m.currentTime = 0; setResumed(null); }}>Start over</Button>} />
    </Box>
  );
}
