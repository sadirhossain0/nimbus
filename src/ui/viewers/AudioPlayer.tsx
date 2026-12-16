import { useUI } from "../store";
import {
  CloseRounded, ExpandMoreRounded, GraphicEqRounded, MusicNoteRounded, PauseRounded, PlayArrowRounded, RepeatOneRounded,
  RepeatRounded, ShuffleRounded, SkipNextRounded, SkipPreviousRounded,
} from "@mui/icons-material";
import { Box, Dialog, IconButton, LinearProgress, List, ListItemButton, ListItemText, Menu, MenuItem, Slider, Typography, Button } from "@mui/material";
import { useState } from "react";
import { fmtTime, useThumb } from "../common";
import { next, playAt, prev, seek, setRate, stopAudio, toggle, useAudio } from "./audio";

function Art({ size }: { size: number }) {
  const f = useAudio((s) => s.queue[s.index]);
  const url = useThumb(f);
  return url ? (
    <Box component="img" src={url} alt="" sx={{ width: size, height: size, borderRadius: size > 80 ? 6 : 2, objectFit: "cover", flexShrink: 0 }} />
  ) : (
    <Box sx={{ width: size, height: size, borderRadius: size > 80 ? 6 : 2, bgcolor: "primary.main", color: "primary.contrastText", display: "grid", placeItems: "center", flexShrink: 0 }}>
      <MusicNoteRounded sx={{ fontSize: size * 0.5 }} />
    </Box>
  );
}

export function MiniPlayer() {
  const s = useAudio();
  const desk = useUI((u) => u.desk);
  const f = s.queue[s.index];
  if (!f) return null;
  return (
    <Box data-testid="mini-player" sx={{ position: "fixed", left: desk ? 276 : 8, right: desk ? 24 : 8, bottom: desk ? 20 : "calc(80px + var(--activity-h, 0px) + env(safe-area-inset-bottom))", zIndex: 1100, maxWidth: 640, mx: "auto", bgcolor: "background.paper", border: 1, borderColor: "divider", borderRadius: 4, overflow: "hidden", boxShadow: 6 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, p: 1, cursor: "pointer" }} onClick={() => useAudio.setState({ expanded: true })}>
        <Art size={40} />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography noWrap fontWeight={600} variant="body2">{f.name}</Typography>
          <Typography noWrap variant="caption" color="text.secondary">{s.error || (s.loading ? "Loading…" : `${fmtTime(s.time)} / ${fmtTime(s.duration)}`)}</Typography>
        </Box>
        <IconButton onClick={(e) => { e.stopPropagation(); toggle(); }} aria-label={s.playing ? "Pause" : "Play"}>{s.playing ? <PauseRounded /> : <PlayArrowRounded />}</IconButton>
        <IconButton onClick={(e) => { e.stopPropagation(); next(); }} aria-label="Next track"><SkipNextRounded /></IconButton>
        <IconButton onClick={(e) => { e.stopPropagation(); stopAudio(); }} aria-label="Stop"><CloseRounded /></IconButton>
      </Box>
      <LinearProgress variant="determinate" value={s.duration ? (s.time / s.duration) * 100 : 0} sx={{ height: 3, borderRadius: 0 }} />
    </Box>
  );
}

export function FullPlayer() {
  const s = useAudio();
  const f = s.queue[s.index];
  const [rateEl, setRateEl] = useState<HTMLElement | null>(null);
  if (!f) return null;
  const close = () => useAudio.setState({ expanded: false });
  return (
    <Dialog fullScreen open={s.expanded} onClose={close}>
      <Box sx={{ display: "flex", flexDirection: "column", height: "100%", maxWidth: 560, mx: "auto", width: "100%", p: 2, pt: "max(16px, var(--top-inset))" }}>
        <Box sx={{ display: "flex", alignItems: "center" }}>
          <IconButton onClick={close} aria-label="Minimise player"><ExpandMoreRounded /></IconButton>
          <Typography sx={{ flex: 1, textAlign: "center" }} fontWeight={600}>Now playing</Typography>
          <Button size="small" onClick={(e) => setRateEl(e.currentTarget)}>{s.rate}x</Button>
        </Box>
        <Box sx={{ display: "grid", placeItems: "center", my: 3 }}><Art size={240} /></Box>
        <Typography variant="h6" noWrap textAlign="center">{f.name.replace(/\.[^.]+$/, "")}</Typography>
        <Typography variant="body2" color="text.secondary" textAlign="center">{f.folder === "/" ? "Home" : f.folder}</Typography>
        <Slider sx={{ mt: 2 }} min={0} max={s.duration || 1} step={1} value={Math.min(s.time, s.duration || 1)} onChange={(_, v) => seek(v as number)} aria-label="Seek" />
        <Box sx={{ display: "flex", justifyContent: "space-between", mt: -1 }}>
          <Typography variant="caption" color="text.secondary">{fmtTime(s.time)}</Typography>
          <Typography variant="caption" color="text.secondary">{fmtTime(s.duration)}</Typography>
        </Box>
        <Box sx={{ display: "flex", justifyContent: "space-around", alignItems: "center", my: 1 }}>
          <IconButton onClick={() => useAudio.setState({ shuffle: !s.shuffle })} color={s.shuffle ? "primary" : "default"} aria-label="Shuffle"><ShuffleRounded /></IconButton>
          <IconButton onClick={prev} aria-label="Previous"><SkipPreviousRounded sx={{ fontSize: 36 }} /></IconButton>
          <IconButton onClick={() => toggle()} sx={{ bgcolor: "primary.main", color: "primary.contrastText", width: 72, height: 72, "&:hover": { bgcolor: "primary.main" } }} aria-label={s.playing ? "Pause" : "Play"}>
            {s.playing ? <PauseRounded sx={{ fontSize: 40 }} /> : <PlayArrowRounded sx={{ fontSize: 40 }} />}
          </IconButton>
          <IconButton onClick={() => next()} aria-label="Next"><SkipNextRounded sx={{ fontSize: 36 }} /></IconButton>
          <IconButton onClick={() => useAudio.setState({ repeat: s.repeat === "off" ? "all" : s.repeat === "all" ? "one" : "off" })} color={s.repeat !== "off" ? "primary" : "default"} aria-label="Repeat">
            {s.repeat === "one" ? <RepeatOneRounded /> : <RepeatRounded />}
          </IconButton>
        </Box>
        <Typography variant="subtitle2" sx={{ mt: 2, mb: 0.5 }}>Queue · {s.queue.length}</Typography>
        <List dense sx={{ flex: 1, overflow: "auto" }}>
          {s.queue.map((q, i) => (
            <ListItemButton key={q.key + i} selected={i === s.index} onClick={() => playAt(i)}>
              {i === s.index && <GraphicEqRounded color="primary" sx={{ mr: 1 }} />}
              <ListItemText primary={q.name} primaryTypographyProps={{ noWrap: true }} />
            </ListItemButton>
          ))}
        </List>
      </Box>
      <Menu anchorEl={rateEl} open={!!rateEl} onClose={() => setRateEl(null)}>
        {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => <MenuItem key={r} selected={r === s.rate} onClick={() => { setRate(r); setRateEl(null); }}>{r}x</MenuItem>)}
      </Menu>
    </Dialog>
  );
}
