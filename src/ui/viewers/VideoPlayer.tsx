import { ArrowBackRounded, DownloadRounded, FullscreenRounded, SkipNextRounded, SkipPreviousRounded, SpeedRounded, SubtitlesRounded } from "@mui/icons-material";
import { Box, Button, CircularProgress, IconButton, Menu, MenuItem, Snackbar, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { getPosition, savePosition } from "../../core/history";
import { native } from "../../core/android";
import { useLibrary } from "../../core/library";
import { extOf } from "../../core/meta";
import { readAll } from "../../core/reader";
import { settings } from "../../core/settings";
import type { CloudFile } from "../../core/types";
import { actDownload } from "../actions";
import { fmtTime } from "../common";
import { setUI } from "../store";
import { useFileUrl } from "./open";
import { NS } from "../../config";

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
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
    const v = ref.current!;
    v.playbackRate = rate;
    const pos = settings().rememberPosition ? getPosition(cur.key) : undefined;
    if (pos && pos.t < v.duration - 10) {
      v.currentTime = pos.t;
      setResumed(pos.t);
    }
  };
  const onTime = () => {
    const v = ref.current!;
    if (Date.now() - lastSave.current > 4000 && settings().rememberPosition) {
      lastSave.current = Date.now();
      savePosition(cur.key, v.currentTime, v.duration);
    }
  };
  const close = () => {
    const v = ref.current;
    if (v && settings().rememberPosition) savePosition(cur.key, v.currentTime, v.duration);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    setUI({ viewer: null });
  };
  const step = (d: number) => {
    const n = list[idx + d];
    if (n) {
      const v = ref.current;
      if (v) savePosition(cur.key, v.currentTime, v.duration);
      setCur(n);
    }
  };
  const fullscreen = async () => {
    const v = ref.current;
    if (v) native?.setFullscreenOrientation(v.videoHeight > v.videoWidth ? "portrait" : "landscape");
    try {
      await box.current!.requestFullscreen();
      await (screen.orientation as any)?.lock?.("landscape");
    } catch {
      /* not supported */
    }
  };

  return (
    <Box ref={box} sx={{ position: "fixed", inset: 0, bgcolor: "#000", zIndex: 1300, display: "flex", flexDirection: "column", color: "#fff" }} data-testid="video-player">
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, px: 1, py: 1, pt: "max(8px, var(--top-inset))" }}>
        <IconButton color="inherit" onClick={close} aria-label="Close"><ArrowBackRounded /></IconButton>
        <Typography noWrap sx={{ flex: 1, fontWeight: 600 }}>{cur.name}</Typography>
        {list.length > 1 && (
          <>
            <IconButton color="inherit" disabled={idx <= 0} onClick={() => step(-1)} aria-label="Previous video"><SkipPreviousRounded /></IconButton>
            <IconButton color="inherit" disabled={idx >= list.length - 1} onClick={() => step(1)} aria-label="Next video"><SkipNextRounded /></IconButton>
          </>
        )}
        <Button color="inherit" size="small" startIcon={<SpeedRounded />} onClick={(e) => setRateEl(e.currentTarget)} sx={{ minWidth: 0, px: 1 }}>{rate}x</Button>
        <IconButton color="inherit" onClick={(e) => setSubEl(e.currentTarget)} aria-label="Subtitles"><SubtitlesRounded sx={{ opacity: sub ? 1 : 0.6 }} /></IconButton>
        <IconButton color="inherit" onClick={fullscreen} aria-label="Full screen"><FullscreenRounded /></IconButton>
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, display: "grid", placeItems: "center", position: "relative" }}>
        {url && !playErr && (
          <video ref={ref} src={url} controls autoPlay playsInline style={{ width: "100%", height: "100%", objectFit: "contain", background: "#000" }}
            onLoadedMetadata={onMeta} onTimeUpdate={onTime} data-testid="video"
            onEnded={() => { savePosition(cur.key, 0, 0); if (settings().autoplayNext) step(1); }}
            onError={() => setPlayErr("This browser can't play this video format (often MKV/HEVC/AVI). Download it and open it with a video app.")}>
            {sub && <track kind="subtitles" src={sub.url} label={sub.label} srcLang="und" default />}
          </video>
        )}
        {!url && !error && <Box sx={{ textAlign: "center" }}><CircularProgress sx={{ color: "#fff" }} /><Typography sx={{ mt: 1 }}>{progress ? `${Math.round(progress * 100)}%` : "Loading…"}</Typography></Box>}
        {(error || playErr) && (
          <Box sx={{ textAlign: "center", px: 4 }}>
            <Typography sx={{ mb: 2 }}>{error || playErr}</Typography>
            <Button variant="contained" startIcon={<DownloadRounded />} onClick={() => actDownload([cur])}>Download</Button>
          </Box>
        )}
      </Box>
      <Menu anchorEl={rateEl} open={!!rateEl} onClose={() => setRateEl(null)}>
        {RATES.map((r) => (
          <MenuItem key={r} selected={r === rate} onClick={() => { setRate(r); localStorage.setItem(`${NS}-rate`, String(r)); if (ref.current) ref.current.playbackRate = r; setRateEl(null); }}>{r}x</MenuItem>
        ))}
      </Menu>
      <Menu anchorEl={subEl} open={!!subEl} onClose={() => setSubEl(null)}>
        <MenuItem selected={!sub} onClick={() => { setSub(null); setSubEl(null); }}>Off</MenuItem>
        {subs.map((s) => <MenuItem key={s.key} onClick={() => { loadSub(s); setSubEl(null); }}>{s.name}</MenuItem>)}
        <MenuItem component="label">
          Load from device…
          <input hidden type="file" accept=".srt,.vtt" onChange={(e) => { const f = e.target.files?.[0]; if (f) loadSub(f); setSubEl(null); }} />
        </MenuItem>
      </Menu>
      <Snackbar open={resumed !== null} autoHideDuration={5000} onClose={() => setResumed(null)} message={`Continuing from ${fmtTime(resumed || 0)}`}
        action={<Button size="small" onClick={() => { if (ref.current) ref.current.currentTime = 0; setResumed(null); }}>Start over</Button>} />
    </Box>
  );
}
