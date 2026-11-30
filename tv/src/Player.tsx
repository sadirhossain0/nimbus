/**
 * The player: streams from Telegram through the service worker. Resumes where you left off,
 * shows preview frames while seeking, switches audio tracks and subtitles, and rolls on to the
 * next episode. Remote: ←/→ seek 10 s, OK play/pause, ↑/↓ controls, Back closes.
 */
import {
  ArrowBackRounded, CheckRounded, Forward10Rounded, FullscreenExitRounded, FullscreenRounded, PauseRounded, PlayArrowRounded,
  Replay10Rounded, SkipNextRounded, SubtitlesRounded,
} from "@mui/icons-material";
import { Box, Button, ButtonBase, IconButton, Typography } from "@mui/material";
import { NS } from "@config";
import { saveWatchProgress } from "@core/library";
import { readAll } from "@core/reader";
import { streamUrl } from "@core/stream";
import type { CloudFile } from "@core/types";
import { useEffect, useMemo, useRef, useState } from "react";
import { imageUrl } from "./art";
import { useTitle } from "./data";
import { episodeLabel, fmtTime, isStarted, type Asset, type Title, type Video } from "./model";
import { back, replace } from "./nav";
import { NativeMedia, nativePlayerAvailable } from "./nativeMedia";
import { saveLocalProgress } from "./progress";
import { ACCENT } from "./theme";

const SUB_PREF = `${NS}-sub-lang`;

/** Cues of a WebVTT file, for drawing subtitles over the native player. */
function parseVtt(text: string) {
  const t = (s: string) => {
    const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(s);
    return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, "0")) / 1000 : 0;
  };
  const cues: { start: number; end: number; text: string }[] = [];
  for (const block of text.replace(/\r/g, "").split(/\n\n+/)) {
    const lines = block.split("\n");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const [a, b] = lines[i].split("-->");
    cues.push({ start: t(a), end: t(b), text: lines.slice(i + 1).join("\n").replace(/<[^>]+>/g, "") });
  }
  return cues;
}

function srtToVtt(text: string) {
  if (/^WEBVTT/.test(text.trimStart())) return text;
  return "WEBVTT\n\n" + text.replace(/\r/g, "").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
}

interface SubOption {
  id: string;
  label: string;
  lang: string;
  file: CloudFile;
}

function subtitleOptions(v: Video): SubOption[] {
  return [
    ...v.sidecars.map((s) => ({ id: s.file.key, label: s.label, lang: s.lang, file: s.file })),
    ...v.art.subs.map((a) => ({ id: a.file.key, label: a.info.label || a.info.lang || "Subtitles", lang: a.info.lang || "und", file: a.file })),
  ];
}

/** Preview frame for time t from the trickplay sheets. */
function useTrick(sheets: Asset[]) {
  const [urls, setUrls] = useState<Record<number, string>>({});
  const info = sheets[0]?.info;
  const load = (i: number) => {
    const s = sheets.find((x) => x.info.i === i);
    if (!s || urls[i]) return;
    imageUrl(s.file).then((u) => u && setUrls((m) => ({ ...m, [i]: u })));
  };
  useEffect(() => {
    sheets.slice(0, 2).forEach((s) => load(s.info.i || 0));
  }, [sheets.length]);
  if (!info?.iv) return null;
  const per = (info.cols || 10) * (info.rows || 10);
  return (t: number) => {
    const idx = Math.max(0, Math.min((info.n || 1) - 1, Math.round(t / info.iv!)));
    const sheet = Math.floor(idx / per);
    load(sheet);
    load(sheet + 1);
    const inSheet = idx % per;
    return { url: urls[sheet], x: (inSheet % (info.cols || 10)) * info.tw!, y: Math.floor(inSheet / (info.cols || 10)) * info.th!, w: info.tw!, h: info.th! };
  };
}

function TrickFrame({ frame, scale }: { frame: { url?: string; x: number; y: number; w: number; h: number }; scale: number }) {
  return (
    <Box data-testid="trick-preview" sx={{ width: frame.w * scale, height: frame.h * scale, borderRadius: 1.5, overflow: "hidden", boxShadow: "0 0 0 2px #fff, 0 12px 30px rgba(0,0,0,0.6)", bgcolor: "#000" }}>
      {frame.url && (
        <Box sx={{ width: frame.w, height: frame.h, transform: `scale(${scale})`, transformOrigin: "0 0",
          backgroundImage: `url(${frame.url})`, backgroundPosition: `-${frame.x}px -${frame.y}px`, backgroundRepeat: "no-repeat" }} />
      )}
    </Box>
  );
}

export function Player({ titleId, fileKey, fromStart }: { titleId: string; fileKey: string; fromStart?: boolean }) {
  const t = useTitle(titleId);
  const v = t?.videos.find((x) => x.file.key === fileKey);
  if (!t || !v) {
    return (
      <Box sx={{ position: "fixed", inset: 0, bgcolor: "#000", display: "grid", placeItems: "center", zIndex: 2000 }}>
        <Typography>This video isn't in your library any more.</Typography>
      </Box>
    );
  }
  return <PlayerInner key={v.file.key} t={t} v={v} fromStart={fromStart} />;
}

function PlayerInner({ t, v, fromStart }: { t: Title; v: Video; fromStart?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  // Android / Android TV: ExoPlayer behind the page (all decoders, audio tracks); elsewhere <video>.
  const native = useMemo(() => (nativePlayerAvailable() ? new NativeMedia(v.file.key, v.file.size) : null), [v.file.key]);
  const media = (): any => native || video.current;
  const [cues, setCues] = useState<{ start: number; end: number; text: string }[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const src = useMemo(() => streamUrl(v.file), [v.file.key]);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(v.progress?.d || 0);
  const [buffered, setBuffered] = useState(0);
  const [ui, setUi] = useState(true);
  const [panel, setPanel] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [waiting, setWaiting] = useState(true);
  const [audio, setAudio] = useState<{ id: string; label: string; on: boolean; ok: boolean }[]>([]);
  const subs = useMemo(() => subtitleOptions(v), [v]);
  const [sub, setSub] = useState<string | null>(() => {
    const pref = localStorage.getItem(SUB_PREF);
    return pref ? subs.find((s) => s.lang === pref)?.id || null : null;
  });
  const [subUrl, setSubUrl] = useState<string | null>(null);
  const [fs, setFs] = useState(!!document.fullscreenElement);
  const [focusZone, setFocusZone] = useState<"bar" | "buttons">("bar");
  const hideTimer = useRef<any>();
  const lastRemote = useRef(0);
  const pendingSeek = useRef<{ to: number; timer: any } | null>(null);
  const trick = useTrick(v.art.trick);
  const idx = t.videos.indexOf(v);
  const next = t.kind === "show" && idx >= 0 ? t.videos[idx + 1] : undefined;
  const remaining = dur ? dur - time : Infinity;
  const showNext = !!next && dur > 0 && remaining <= Math.max(8, Math.min(40, dur * 0.05)) && !error;
  const [nextIn, setNextIn] = useState(10);

  const poke = () => {
    setUi(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!media()?.paused && !panel) setUi(false);
    }, 3500);
  };

  // ---- progress: on this device every few seconds, in Telegram now and then ------------
  const saveRemote = (force = false) => {
    const el = media();
    if (!el || !el.duration || !isFinite(el.duration)) return;
    if (!force && Date.now() - lastRemote.current < 120_000) return;
    lastRemote.current = Date.now();
    saveWatchProgress(v.file, [Math.round(el.currentTime), Math.round(el.duration), Date.now()]).catch(() => {});
  };

  useEffect(() => {
    const el = media()!;
    const p = v.progress;
    const resumeAt = !fromStart && p && isStarted(p) ? p.t : 0;
    const readAudio = () => {
      const at = (el as any).audioTracks;
      if (at && at.length > 1) {
        setAudio(Array.from({ length: at.length }, (_, i) => ({ id: at[i].id, label: at[i].label || at[i].language || `Track ${i + 1}`, on: at[i].enabled, ok: at[i].supported !== false })));
      }
    };
    const onMeta = () => {
      setDur(el.duration);
      if (resumeAt && resumeAt < el.duration - 5) {
        if (!native) el.currentTime = resumeAt; // the native player already started there
        setToast(`Resumed from ${fmtTime(resumeAt)}`);
        setTimeout(() => setToast(""), 4500);
      }
      readAudio();
      el.play().catch(() => setPlaying(false));
    };
    let lastLocal = 0;
    const onTime = () => {
      setTime(el.currentTime);
      if (el.buffered.length) setBuffered(el.buffered.end(el.buffered.length - 1));
      if (Date.now() - lastLocal > 4000 && el.duration) {
        lastLocal = Date.now();
        saveLocalProgress(v.file.key, el.currentTime, el.duration);
        saveRemote();
      }
    };
    const onPlay = () => { setPlaying(true); poke(); };
    const onPause = () => {
      setPlaying(false);
      setUi(true);
      if (el.duration) saveLocalProgress(v.file.key, el.currentTime, el.duration);
      saveRemote(true);
    };
    const onEnded = () => {
      saveLocalProgress(v.file.key, el.duration, el.duration);
      saveRemote(true);
      if (next) replace({ name: "player", titleId: t.id, key: next.file.key, fromStart: true });
      else back();
    };
    const onErr = () =>
      setError(native
        ? `This device can't play this video${(el as any).error?.message ? ` (${(el as any).error.message})` : ""}.`
        : "This video's format can't be played here. Many MKV files with HEVC (x265) video don't play in browsers; the Android, Android TV and Windows/Mac apps play more formats.");
    const onWait = () => setWaiting(true);
    const onPlaying = () => setWaiting(false);
    el.addEventListener("loadedmetadata", onMeta);
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onEnded);
    el.addEventListener("error", onErr);
    el.addEventListener("waiting", onWait);
    el.addEventListener("playing", onPlaying);
    el.addEventListener("canplay", onPlaying);
    el.addEventListener("audiotrackschange", readAudio);
    native?.open(resumeAt);
    return () => {
      if (el.duration && el.currentTime > 1) {
        saveLocalProgress(v.file.key, el.currentTime, el.duration);
        saveRemote(true);
      }
      el.removeEventListener("loadedmetadata", onMeta);
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onEnded);
      el.removeEventListener("error", onErr);
      el.removeEventListener("waiting", onWait);
      el.removeEventListener("playing", onPlaying);
      el.removeEventListener("canplay", onPlaying);
      el.removeEventListener("audiotrackschange", readAudio);
      native?.close();
    };
  }, [src]);

  // The native player draws behind the page: make the page see-through while it plays.
  useEffect(() => {
    if (!native) return;
    document.documentElement.classList.add("native-video");
    return () => document.documentElement.classList.remove("native-video");
  }, [native]);

  // ---- subtitles -------------------------------------------------------------------------
  useEffect(() => {
    let live = true;
    let url: string | null = null;
    setSubUrl(null);
    setCues([]);
    const opt = subs.find((s) => s.id === sub);
    if (opt) {
      readAll(opt.file)
        .then((b) => b.text())
        .then((text) => {
          if (!live) return;
          url = URL.createObjectURL(new Blob([srtToVtt(text)], { type: "text/vtt" }));
          setSubUrl(url);
          setCues(native ? parseVtt(srtToVtt(text)) : []);
        })
        .catch(() => setToast("Couldn't load the subtitles"));
    }
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [sub]);
  useEffect(() => {
    const tr = media()?.textTracks?.[0];
    if (tr) tr.mode = subUrl ? "showing" : "disabled";
  }, [subUrl]);

  // ---- next episode countdown ----------------------------------------------------------
  useEffect(() => {
    if (!showNext) {
      setNextIn(10);
      return;
    }
    const id = setInterval(() => setNextIn((n) => n - 1), 1000);
    return () => clearInterval(id);
  }, [showNext]);
  useEffect(() => {
    if (showNext && nextIn <= 0 && next) replace({ name: "player", titleId: t.id, key: next.file.key, fromStart: true });
  }, [nextIn]);

  useEffect(() => {
    const onFs = () => setFs(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFs);
    poke();
    root.current?.focus();
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      clearTimeout(hideTimer.current);
    };
  }, []);

  const toggle = () => {
    const el = media()!;
    el.paused ? el.play().catch(() => {}) : el.pause();
    poke();
  };
  const seekTo = (s: number) => {
    const el = media()!;
    el.currentTime = Math.max(0, Math.min(s, (el.duration || s) - 0.25));
    setTime(el.currentTime);
    poke();
  };
  /** Remote-style seeking: each press moves the preview 10 s; the video jumps when you stop. */
  const nudge = (delta: number) => {
    const el = media()!;
    const from = pendingSeek.current ? pendingSeek.current.to : el.currentTime;
    const to = Math.max(0, Math.min(from + delta, (el.duration || from) - 0.25));
    if (pendingSeek.current) clearTimeout(pendingSeek.current.timer);
    setPreview(to);
    pendingSeek.current = {
      to,
      timer: setTimeout(() => {
        seekTo(to);
        setPreview(null);
        pendingSeek.current = null;
      }, 650),
    };
    poke();
  };
  const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen()).catch?.(() => {});
  const chooseAudio = (id: string) => {
    const at = media()?.audioTracks;
    if (!at) return;
    for (let i = 0; i < at.length; i++) at[i].enabled = at[i].id === id;
    setAudio((a) => a.map((x) => ({ ...x, on: x.id === id })));
    if (audio.find((x) => x.id === id)?.ok === false) {
      setToast("This device can't decode that audio track (often AC3, E-AC3 or DTS), so it may play without sound.");
      setTimeout(() => setToast(""), 6000);
    }
  };
  const chooseSub = (id: string | null) => {
    setSub(id);
    const opt = subs.find((s) => s.id === id);
    if (opt) localStorage.setItem(SUB_PREF, opt.lang);
    else localStorage.removeItem(SUB_PREF);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (k === "Escape" || k === "GoBack" || k === "BrowserBack" || k === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      if (panel) setPanel(false);
      else back();
      return;
    }
    if (panel) return; // the panel's own buttons take the keys
    poke();
    const onButton = (e.target as HTMLElement).closest?.("[data-pbtn]");
    if (k === "ArrowLeft" || k === "ArrowRight") {
      if (onButton && focusZone === "buttons") {
        const btns = Array.from(root.current!.querySelectorAll<HTMLElement>("[data-pbtn]"));
        const i = btns.indexOf(onButton as HTMLElement);
        btns[Math.max(0, Math.min(btns.length - 1, i + (k === "ArrowLeft" ? -1 : 1)))]?.focus();
      } else nudge(k === "ArrowLeft" ? -10 : 10);
      e.preventDefault();
    } else if (k === "ArrowDown") {
      setFocusZone("buttons");
      root.current!.querySelector<HTMLElement>("[data-pbtn]")?.focus();
      e.preventDefault();
    } else if (k === "ArrowUp") {
      setFocusZone("bar");
      root.current!.focus();
      e.preventDefault();
    } else if ((k === "Enter" || k === " " || k === "MediaPlayPause") && !onButton) {
      toggle();
      e.preventDefault();
    } else if (k === "f" && !native) fullscreen();
  };

  const shown = preview ?? time;
  const pct = dur ? (shown / dur) * 100 : 0;
  const frame = preview !== null && trick ? trick(preview) : null;
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const hoverFrame = hover && trick ? trick(hover.t) : null;
  const barRef = useRef<HTMLDivElement>(null);
  const timeAt = (clientX: number) => {
    const r = barRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * (dur || 0);
  };

  return (
    <Box ref={root} tabIndex={-1} data-nav-keys data-nav-layer data-testid="player" onKeyDown={onKey} onMouseMove={poke}
      sx={{ position: "fixed", inset: 0, bgcolor: native ? "transparent" : "#000", zIndex: 2000, outline: "none", cursor: ui ? "default" : "none", overflow: "hidden" }}>
      {native ? (
        <>
          {/* The video is drawn by the app underneath this see-through layer. */}
          <Box data-testid="native-surface" onClick={toggle} sx={{ position: "absolute", inset: 0 }} />
          {(() => {
            const cue = cues.find((c) => time >= c.start && time <= c.end);
            return cue ? (
              <Box data-testid="native-subtitle" sx={{ position: "absolute", left: "8%", right: "8%", bottom: ui ? "20%" : "7%", textAlign: "center", pointerEvents: "none", transition: "bottom .3s" }}>
                <Box component="span" sx={{ display: "inline", whiteSpace: "pre-line", fontSize: "clamp(18px, 4.2vh, 46px)", lineHeight: 1.35, bgcolor: "rgba(0,0,0,0.6)", px: 1, borderRadius: 1, boxDecorationBreak: "clone", WebkitBoxDecorationBreak: "clone" }}>
                  {cue.text}
                </Box>
              </Box>
            ) : null;
          })()}
        </>
      ) : (
        <Box component="video" ref={video} src={src} playsInline onClick={toggle}
          sx={{ width: "100%", height: "100%", objectFit: "contain", display: "block",
            "&::cue": { fontSize: "clamp(18px, 4.2vh, 46px)", backgroundColor: "rgba(0,0,0,0.55)", color: "#fff", fontFamily: "inherit" } }}>
          {subUrl && <track kind="subtitles" src={subUrl} default label="Subtitles" />}
        </Box>
      )}

      {waiting && !error && (
        <Box sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", pointerEvents: "none" }}>
          <Box sx={{ width: 64, height: 64, borderRadius: "50%", border: "4px solid rgba(255,255,255,0.2)", borderTopColor: "#fff", animation: "spin 0.9s linear infinite",
            "@keyframes spin": { to: { transform: "rotate(360deg)" } } }} />
        </Box>
      )}

      {error && (
        <Box sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", p: 3, textAlign: "center", bgcolor: "rgba(0,0,0,0.8)" }}>
          <Box sx={{ maxWidth: 560 }}>
            <Typography variant="h5" sx={{ mb: 1 }}>Can't play this video</Typography>
            <Typography color="text.secondary">{error}</Typography>
            <Button data-pbtn autoFocus variant="contained" sx={{ mt: 3 }} onClick={() => back()}>Back</Button>
          </Box>
        </Box>
      )}

      {/* top bar */}
      <Box sx={{ position: "absolute", top: 0, left: 0, right: 0, p: { xs: 1.5, md: 3 }, display: "flex", alignItems: "center", gap: 2,
        background: "linear-gradient(180deg, rgba(0,0,0,0.75), transparent)", opacity: ui ? 1 : 0, transition: "opacity .3s", pointerEvents: ui ? "auto" : "none" }}>
        <IconButton data-pbtn onClick={() => back()} aria-label="Back" sx={{ color: "#fff" }}><ArrowBackRounded sx={{ fontSize: 32 }} /></IconButton>
        <Box sx={{ minWidth: 0 }}>
          <Typography noWrap sx={{ fontWeight: 800, fontSize: { xs: 18, md: 26 } }}>{t.name}</Typography>
          {t.kind === "show" && <Typography noWrap sx={{ color: "rgba(255,255,255,0.75)", fontSize: { xs: 14, md: 18 } }}>{episodeLabel(v)} · {v.name}</Typography>}
        </Box>
      </Box>

      {toast && (
        <Box sx={{ position: "absolute", top: { xs: 76, md: 110 }, left: "50%", transform: "translateX(-50%)", bgcolor: "rgba(20,18,28,0.9)", px: 2.5, py: 1.25, borderRadius: 99, display: "flex", gap: 1.5, alignItems: "center" }}>
          <Typography data-testid="player-toast">{toast}</Typography>
          {toast.startsWith("Resumed") && <Button size="small" data-pbtn onClick={() => { seekTo(0); setToast(""); }}>Start over</Button>}
        </Box>
      )}

      {/* remote seeking: big preview in the middle */}
      {frame && (
        <Box sx={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -60%)", textAlign: "center" }}>
          <TrickFrame frame={frame} scale={1.6} />
          <Typography sx={{ mt: 1, fontWeight: 800, fontSize: 22 }}>{fmtTime(preview!)}</Typography>
        </Box>
      )}

      {/* bottom controls */}
      <Box sx={{ position: "absolute", left: 0, right: 0, bottom: 0, px: { xs: 2, md: 4 }, pb: { xs: 2, md: 4 }, pt: 10,
        background: "linear-gradient(0deg, rgba(0,0,0,0.85), transparent)", opacity: ui || preview !== null ? 1 : 0, transition: "opacity .3s", pointerEvents: ui ? "auto" : "none" }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
          <Box ref={barRef} data-testid="seekbar" sx={{ position: "relative", flex: 1, height: 22, display: "flex", alignItems: "center", cursor: "pointer" }}
            onMouseMove={(e) => setHover({ x: e.clientX - barRef.current!.getBoundingClientRect().left, t: timeAt(e.clientX) })}
            onMouseLeave={() => setHover(null)}
            onClick={(e) => seekTo(timeAt(e.clientX))}>
            <Box sx={{ position: "absolute", left: 0, right: 0, height: focusZone === "bar" ? 7 : 5, borderRadius: 4, bgcolor: "rgba(255,255,255,0.25)", overflow: "hidden", transition: "height .15s" }}>
              <Box sx={{ position: "absolute", inset: 0, width: `${dur ? (buffered / dur) * 100 : 0}%`, bgcolor: "rgba(255,255,255,0.3)" }} />
              <Box sx={{ position: "absolute", inset: 0, width: `${pct}%`, background: ACCENT }} />
            </Box>
            <Box sx={{ position: "absolute", left: `calc(${pct}% - 9px)`, width: 18, height: 18, borderRadius: "50%", bgcolor: "#fff", boxShadow: "0 0 0 4px rgba(157,107,255,0.45)" }} />
            {hoverFrame && hover && (
              <Box sx={{ position: "absolute", bottom: 30, left: Math.max(0, Math.min(hover.x - hoverFrame.w * 0.45, (barRef.current?.clientWidth || 0) - hoverFrame.w * 0.9)), textAlign: "center", pointerEvents: "none" }}>
                <TrickFrame frame={hoverFrame} scale={0.9} />
                <Typography sx={{ mt: 0.5, fontWeight: 700, textShadow: "0 1px 4px #000" }}>{fmtTime(hover.t)}</Typography>
              </Box>
            )}
          </Box>
          <Typography sx={{ fontVariantNumeric: "tabular-nums", minWidth: 64, textAlign: "right", fontWeight: 600 }}>{fmtTime(Math.max(0, dur - shown))}</Typography>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: { xs: 0.5, md: 1.5 }, mt: 1.5 }}>
          <IconButton data-pbtn onClick={toggle} aria-label={playing ? "Pause" : "Play"} sx={{ color: "#fff" }}>{playing ? <PauseRounded sx={{ fontSize: 40 }} /> : <PlayArrowRounded sx={{ fontSize: 40 }} />}</IconButton>
          <IconButton data-pbtn onClick={() => seekTo(time - 10)} aria-label="Back 10 seconds" sx={{ color: "#fff" }}><Replay10Rounded sx={{ fontSize: 34 }} /></IconButton>
          <IconButton data-pbtn onClick={() => seekTo(time + 10)} aria-label="Forward 10 seconds" sx={{ color: "#fff" }}><Forward10Rounded sx={{ fontSize: 34 }} /></IconButton>
          <Typography sx={{ ml: 1, color: "rgba(255,255,255,0.8)", display: { xs: "none", sm: "block" }, fontVariantNumeric: "tabular-nums" }}>{fmtTime(shown)} / {fmtTime(dur)}</Typography>
          <Box sx={{ flex: 1 }} />
          {next && (
            <Button data-pbtn startIcon={<SkipNextRounded />} onClick={() => replace({ name: "player", titleId: t.id, key: next.file.key, fromStart: true })} sx={{ color: "#fff" }}>
              Next episode
            </Button>
          )}
          {(subs.length > 0 || audio.length > 1) && (
            <IconButton data-pbtn data-testid="tracks-button" onClick={() => setPanel(true)} aria-label="Audio and subtitles" sx={{ color: "#fff" }}><SubtitlesRounded sx={{ fontSize: 32 }} /></IconButton>
          )}
          <IconButton data-pbtn onClick={fullscreen} aria-label="Full screen" sx={{ color: "#fff", display: native ? "none" : { xs: "none", sm: "inline-flex" } }}>{fs ? <FullscreenExitRounded sx={{ fontSize: 32 }} /> : <FullscreenRounded sx={{ fontSize: 32 }} />}</IconButton>
        </Box>
      </Box>

      {/* next episode card */}
      {showNext && next && (
        <Box data-testid="next-card" sx={{ position: "absolute", right: { xs: 16, md: 48 }, bottom: { xs: 140, md: 170 }, width: { xs: 260, md: 360 }, bgcolor: "rgba(20,18,28,0.94)", borderRadius: 3, p: 2, boxShadow: "0 20px 50px rgba(0,0,0,0.6)" }}>
          <Typography variant="body2" color="text.secondary">Next episode in {Math.max(0, nextIn)}</Typography>
          <Typography sx={{ fontWeight: 800, mt: 0.5 }} noWrap>{episodeLabel(next)} · {next.name}</Typography>
          <Box sx={{ display: "flex", gap: 1, mt: 1.5 }}>
            <Button data-pbtn variant="contained" onClick={() => replace({ name: "player", titleId: t.id, key: next.file.key, fromStart: true })} sx={{ bgcolor: "#fff", color: "#000", "&:hover": { bgcolor: "#ddd" } }} startIcon={<PlayArrowRounded />}>Play now</Button>
            <Button data-pbtn onClick={() => setNextIn(9999)} sx={{ color: "#fff" }}>Cancel</Button>
          </Box>
        </Box>
      )}

      {/* audio & subtitles panel */}
      {panel && (
        <Box data-testid="tracks-panel" onClick={() => setPanel(false)} sx={{ position: "absolute", inset: 0, bgcolor: "rgba(0,0,0,0.55)", display: "flex", justifyContent: "flex-end" }}>
          <Box onClick={(e) => e.stopPropagation()} sx={{ width: { xs: "100%", sm: 420 }, height: "100%", bgcolor: "rgba(20,18,28,0.97)", p: 3, overflowY: "auto",
            display: "grid", gridTemplateColumns: audio.length > 1 && subs.length ? { xs: "1fr", md: "1fr" } : "1fr", alignContent: "start", gap: 3 }}>
            {audio.length > 1 && (
              <Box>
                <Typography variant="h6" sx={{ mb: 1 }}>Audio</Typography>
                {audio.map((a, i) => (
                  <TrackOption key={a.id} label={a.ok ? a.label : `${a.label} · not supported here`} on={a.on} autoFocus={i === 0} onClick={() => chooseAudio(a.id)} />
                ))}
                {audio.some((a) => a.on && !a.ok) && (
                  <Typography variant="body2" color="warning.main" sx={{ mt: 1, px: 1.5 }} data-testid="audio-unsupported">
                    This device can't decode the current audio track, so it may play without sound. Pick another track.
                  </Typography>
                )}
              </Box>
            )}
            {subs.length > 0 && (
              <Box>
                <Typography variant="h6" sx={{ mb: 1 }}>Subtitles</Typography>
                <TrackOption label="Off" on={!sub} autoFocus={audio.length <= 1} onClick={() => chooseSub(null)} />
                {subs.map((s) => <TrackOption key={s.id} label={s.label} on={sub === s.id} onClick={() => chooseSub(s.id)} />)}
              </Box>
            )}
          </Box>
        </Box>
      )}
    </Box>
  );
}

function TrackOption({ label, on, onClick, autoFocus }: { label: string; on: boolean; onClick: () => void; autoFocus?: boolean }) {
  return (
    <ButtonBase autoFocus={autoFocus} data-testid="track-option" onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const all = Array.from(document.querySelectorAll<HTMLElement>("[data-testid=track-option]"));
          const i = all.indexOf(e.currentTarget);
          all[Math.max(0, Math.min(all.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
        }
      }}
      sx={{ display: "flex", width: "100%", justifyContent: "flex-start", gap: 1.5, px: 1.5, py: 1.25, borderRadius: 2, fontSize: 18, fontWeight: on ? 800 : 500,
        "&:hover, &:focus-visible": { bgcolor: "rgba(255,255,255,0.1)", outline: "2px solid #fff" } }}>
      <Box sx={{ width: 24, display: "grid", placeItems: "center" }}>{on && <CheckRounded />}</Box>
      {label}
    </ButtonBase>
  );
}
