/**
 * The video player's own controls, the same on every system instead of the browser's. With a mouse: a
 * floating glass panel, playing in the middle, sound on the left, the rest on the right. With a finger:
 * big buttons in the middle of the picture and the bar at the bottom.
 */
import {
  Forward10Rounded, FullscreenExitRounded, FullscreenRounded, PauseRounded, PictureInPictureAltRounded, PlayArrowRounded, Replay10Rounded, SkipNextRounded, SkipPreviousRounded,
  SubtitlesOutlined, SubtitlesRounded, VolumeDownRounded, VolumeOffRounded, VolumeUpRounded,
} from "@mui/icons-material";
import { Box, ButtonBase, IconButton, Slider, Typography } from "@mui/material";
import { useRef, useState } from "react";
import { fmtTime } from "../common";
import { GLASS } from "../glass";

/** What plays: the <video> element, or the engine standing in for it. */
export interface Media {
  currentTime: number; duration: number; paused: boolean; volume: number; muted: boolean; playbackRate: number;
  buffered: { length: number; start(i: number): number; end(i: number): number };
  play(): Promise<void>; pause(): void;
}

const BTN = { color: "#fff", width: 40, height: 40, "& svg": { fontSize: 24 }, "&:hover": { bgcolor: "rgba(255,255,255,.14)" }, "@media (hover: none)": { "&:hover": { bgcolor: "transparent" } }, "&:focus-visible": { outline: "2px solid #fff", outlineOffset: -2 }, "&.Mui-disabled": { color: "rgba(255,255,255,.3)" } } as const;
const TIME = { fontVariantNumeric: "tabular-nums", fontSize: 12.5, fontWeight: 600, minWidth: 40, color: "rgba(255,255,255,.85)" } as const;
/** A white line that grows a little under the mouse, with its knob only when it's needed. */
const LINE = {
  color: "#fff", height: 4, p: "10px 0 !important", display: "block",
  "& .MuiSlider-rail": { opacity: 0 }, "& .MuiSlider-track": { border: 0 },
  "& .MuiSlider-thumb": { width: 14, height: 14, boxShadow: "0 1px 6px rgba(0,0,0,.4)", transition: "opacity var(--go-fast)", "&::before": { display: "none" }, "&:hover, &.Mui-focusVisible, &.Mui-active": { boxShadow: "0 0 0 5px rgba(255,255,255,.22)" } },
} as const;

function Seek({ m, onSeek, touch }: { m: Media; onSeek: (t: number) => void; touch: boolean }) {
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const line = useRef<HTMLDivElement>(null);
  const dur = Number.isFinite(m.duration) ? m.duration : 0;
  const now = drag ?? Math.min(m.currentTime, dur);
  let ready = 0;
  for (let i = 0; i < m.buffered.length; i++) if (m.buffered.start(i) <= m.currentTime + 1) ready = Math.max(ready, m.buffered.end(i));
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
      <Typography data-testid="video-time" sx={{ ...TIME, textAlign: "right" }}>{fmtTime(now)}</Typography>
      <Box ref={line} sx={{ position: "relative", flex: 1, "&:hover .MuiSlider-thumb": { opacity: 1 }, "& .MuiSlider-thumb": { opacity: touch || drag !== null ? 1 : 0 } }}
        onMouseMove={(e) => { const r = line.current!.getBoundingClientRect(), x = Math.max(0, Math.min(r.width, e.clientX - r.left)); setHover({ x, t: (x / r.width) * dur }); }} onMouseLeave={() => setHover(null)}>
        <Box sx={{ position: "absolute", left: 0, right: 0, top: "50%", height: 4, mt: "-2px", borderRadius: 2, bgcolor: "rgba(255,255,255,.22)", overflow: "hidden", pointerEvents: "none" }}>
          <Box sx={{ height: "100%", bgcolor: "rgba(255,255,255,.28)", transformOrigin: "left", transform: `scaleX(${dur ? Math.min(1, ready / dur) : 0})` }} />
        </Box>
        <Slider aria-label="Position" getAriaValueText={(v) => fmtTime(v)} min={0} max={dur || 1} step={1} value={Math.min(now, dur || 1)} disabled={!dur} sx={LINE}
          onChange={(_e, v) => setDrag(v as number)} onChangeCommitted={(_e, v) => { onSeek(v as number); setDrag(null); }} />
        {hover && !touch && dur > 0 && (
          <Typography sx={{ position: "absolute", bottom: 26, left: hover.x, transform: "translateX(-50%)", px: 1, py: 0.25, borderRadius: 1.5, bgcolor: "rgba(20,20,24,.92)", fontSize: 12.5, fontWeight: 700, pointerEvents: "none", fontVariantNumeric: "tabular-nums" }}>{fmtTime(drag ?? hover.t)}</Typography>
        )}
      </Box>
      <Typography data-testid="video-left" sx={TIME}>−{fmtTime(Math.max(0, dur - Math.floor(now)))}</Typography>
    </Box>
  );
}

export interface ControlsProps {
  m: Media; shown: boolean; touch: boolean; waiting: boolean; rate: number; subs: boolean; full: boolean; pip: boolean;
  onToggle(): void; onSeek(t: number): void; onSkip(d: number): void; onStep?: (d: number) => void; first: boolean; last: boolean;
  onVolume(level: number, muted: boolean): void; onRate(el: HTMLElement): void; onSubs(el: HTMLElement): void; onPip(): void; onFull(): void;
}

export function VideoControls(p: ControlsProps) {
  const { m, touch } = p;
  const playing = !m.paused;
  const level = m.muted ? 0 : m.volume;
  const play = (size: number, icon: number, sx = {}) => (
    <IconButton onClick={p.onToggle} aria-label={playing ? "Pause" : "Play"} data-testid="video-play" sx={{ ...BTN, width: size, height: size, "& svg": { fontSize: icon }, ...sx }}>{playing ? <PauseRounded /> : <PlayArrowRounded />}</IconButton>
  );
  const middle = (big: boolean) => {
    const s = big ? { ...BTN, width: 52, height: 52, "& svg": { fontSize: 32 } } : BTN;
    return (
      <>
        {p.onStep && <IconButton onClick={() => p.onStep!(-1)} disabled={p.first} aria-label="Previous video" sx={s}><SkipPreviousRounded /></IconButton>}
        <IconButton onClick={() => p.onSkip(-10)} aria-label="Back 10 seconds" sx={s}><Replay10Rounded /></IconButton>
        {big ? play(72, 46, { bgcolor: "rgba(0,0,0,.42)", "@media (hover: none)": { "&:hover": { bgcolor: "rgba(0,0,0,.42)" } }, visibility: p.waiting ? "hidden" : "visible" }) : play(48, 38)}
        <IconButton onClick={() => p.onSkip(10)} aria-label="Forward 10 seconds" sx={s}><Forward10Rounded /></IconButton>
        {p.onStep && <IconButton onClick={() => p.onStep!(1)} disabled={p.last} aria-label="Next video" sx={s}><SkipNextRounded /></IconButton>}
      </>
    );
  };
  const more = (
    <>
      <ButtonBase onClick={(e) => p.onRate(e.currentTarget)} aria-label={`Speed ${p.rate}×`} data-testid="video-speed"
        sx={{ minWidth: 40, height: 40, px: 1, borderRadius: 5, fontSize: 14, fontWeight: 700, fontFamily: "inherit", color: "#fff", "&:hover": { bgcolor: "rgba(255,255,255,.14)" }, "&:focus-visible": { outline: "2px solid #fff", outlineOffset: -2 } }}>{p.rate}×</ButtonBase>
      <IconButton onClick={(e) => p.onSubs(e.currentTarget)} aria-label="Subtitles" sx={BTN}>{p.subs ? <SubtitlesRounded /> : <SubtitlesOutlined />}</IconButton>
      {p.pip && <IconButton onClick={p.onPip} aria-label="Picture in picture" sx={BTN}><PictureInPictureAltRounded /></IconButton>}
      <IconButton onClick={p.onFull} aria-label={p.full ? "Leave full screen" : "Full screen"} data-testid="video-full" sx={BTN}>{p.full ? <FullscreenExitRounded /> : <FullscreenRounded />}</IconButton>
    </>
  );
  const fade = { opacity: p.shown ? 1 : 0, pointerEvents: p.shown ? "auto" : "none", transition: `opacity var(--go-${p.shown ? "mid" : "fast"}), transform var(--go-${p.shown ? "mid" : "fast"})` };

  if (touch) return (
    <Box data-testid="video-controls">
      <Box sx={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", gap: 1.5, ...fade, pointerEvents: "none", "& > button": { pointerEvents: p.shown ? "auto" : "none" } }}>{middle(true)}</Box>
      <Box sx={{ position: "absolute", left: 0, right: 0, bottom: 0, px: 2, pt: 6, pb: "max(12px, var(--bottom-inset, env(safe-area-inset-bottom, 0px)))", background: "linear-gradient(transparent, rgba(0,0,0,.75))", ...fade }}>
        <Seek m={m} onSeek={p.onSeek} touch />
        <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 0.5, mx: -0.5 }}>{more}</Box>
      </Box>
    </Box>
  );
  return (
    <Box data-testid="video-controls" sx={{ position: "absolute", bottom: 24, left: "50%", ml: "calc(min(720px, 100% - 32px) / -2)", width: "min(720px, 100% - 32px)", px: 2, pt: 0.75, pb: 1, ...GLASS, ...fade, transform: p.shown ? "none" : "translateY(10px)" }}>
      <Seek m={m} onSeek={p.onSeek} touch={false} />
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", mt: -0.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
          <IconButton onClick={() => p.onVolume(m.volume || 0.5, !m.muted && m.volume > 0)} aria-label={level ? "Mute" : "Unmute"} sx={BTN}>{!level ? <VolumeOffRounded /> : level < 0.5 ? <VolumeDownRounded /> : <VolumeUpRounded />}</IconButton>
          <Slider aria-label="Volume" min={0} max={1} step={0.01} value={level} onChange={(_e, v) => p.onVolume(v as number, v === 0)}
            sx={{ ...LINE, width: 84, "@media (max-width: 560px)": { display: "none" }, "& .MuiSlider-rail": { opacity: 0.25 }, "& .MuiSlider-thumb": { ...LINE["& .MuiSlider-thumb"], width: 12, height: 12 } }} />
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>{middle(false)}</Box>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 0.25 }}>{more}</Box>
      </Box>
    </Box>
  );
}
