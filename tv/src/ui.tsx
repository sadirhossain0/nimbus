import { InfoOutlined, PlayArrowRounded } from "@mui/icons-material";
import { Box, ButtonBase, Button, Typography, useMediaQuery } from "@mui/material";
import type { ReactNode } from "react";
import { titleVideo, useVideoPicture } from "./art";
import { episodeLabel, fmtDuration, isFinished, nextUp, type Title, type Video } from "./model";
import { ACCENT } from "./theme";

export const useWide = () => useMediaQuery("(min-width: 900px)");
export const GUTTER = { xs: 2, md: "4vw" };

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Artwork for titles without pictures: a colour field with the title set in big type. */
export function TitleArt({ name, big }: { name: string; big?: boolean }) {
  const h = hash(name) % 360;
  return (
    <Box sx={{ position: "absolute", inset: 0, display: "flex", alignItems: "flex-end", p: big ? 4 : 1.5,
      background: `radial-gradient(120% 90% at 85% 10%, hsl(${(h + 40) % 360} 70% 32%) 0%, transparent 60%), linear-gradient(145deg, hsl(${h} 55% 20%), hsl(${(h + 300) % 360} 45% 9%))` }}>
      <Typography sx={{ fontWeight: 900, lineHeight: 1.02, letterSpacing: "-0.02em", fontSize: big ? "clamp(32px, 6vw, 84px)" : 20, color: "rgba(255,255,255,0.92)",
        display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden", textShadow: "0 2px 18px rgba(0,0,0,0.4)" }}>
        {name}
      </Typography>
    </Box>
  );
}

export function Img({ url, name, big }: { url: string | null | undefined; name: string; big?: boolean }) {
  if (url) return <Box component="img" src={url} alt="" loading="lazy" draggable={false} sx={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />;
  return <TitleArt name={name} big={big} />;
}

export function ProgressLine({ value }: { value: number }) {
  return (
    <Box sx={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 4, bgcolor: "rgba(255,255,255,0.22)" }}>
      <Box sx={{ height: "100%", width: `${Math.max(2, Math.min(100, value * 100))}%`, background: ACCENT }} />
    </Box>
  );
}

const CARD_W = { xs: "44vw", sm: "30vw", md: "clamp(220px, 17vw, 340px)" };

interface CardProps {
  title: Title;
  video?: Video;
  label?: string;
  sub?: string;
  progress?: number;
  onClick: () => void;
  autofocus?: boolean;
  width?: any;
}

/** A landscape card (16:9) like on streaming services; grows and gets a ring when focused. */
export function Card({ title, video, label, sub, progress, onClick, autofocus, width = CARD_W }: CardProps) {
  const v = video || titleVideo(title);
  const url = useVideoPicture(v);
  return (
    <ButtonBase data-nav data-nav-autofocus={autofocus || undefined} onClick={onClick} data-testid="tv-card" aria-label={label || title.name}
      focusRipple={false}
      sx={{ width, flexShrink: 0, display: "block", textAlign: "left", borderRadius: 2.5, position: "relative", outline: "none",
        transition: "transform .18s ease, box-shadow .18s ease",
        "&:hover, &:focus-visible": { transform: "scale(1.06)", zIndex: 2, boxShadow: "0 0 0 3px #fff, 0 22px 44px rgba(0,0,0,0.65)" } }}>
      <Box sx={{ position: "relative", aspectRatio: "16 / 9", borderRadius: 2.5, overflow: "hidden", bgcolor: "#1d1a27" }}>
        <Img url={url} name={title.name} />
        {(url || label || sub) && (
          <Box sx={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, transparent 45%, rgba(0,0,0,0.85) 100%)", display: "flex", flexDirection: "column", justifyContent: "flex-end", p: 1.25, pb: progress !== undefined ? 1.75 : 1.25 }}>
            {url && <Typography noWrap sx={{ fontWeight: 800, fontSize: { xs: 14, md: 16 }, textShadow: "0 1px 6px rgba(0,0,0,0.6)" }}>{label || title.name}</Typography>}
            {sub && <Typography noWrap sx={{ fontSize: 12.5, color: "rgba(255,255,255,0.78)" }}>{sub}</Typography>}
          </Box>
        )}
        {progress !== undefined && <ProgressLine value={progress} />}
      </Box>
    </ButtonBase>
  );
}

export function Row({ title, children, testid }: { title: string; children: ReactNode; testid?: string }) {
  return (
    <Box data-row data-testid={testid} sx={{ mb: { xs: 2, md: 3 } }}>
      <Typography variant="h6" sx={{ px: GUTTER, fontSize: { xs: 18, md: 22 } }}>{title}</Typography>
      <Box sx={{ display: "flex", gap: { xs: 1.25, md: 1.75 }, overflowX: "auto", px: GUTTER, py: 1.5, scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" }, scrollPaddingInline: "4vw" }}>
        {children}
      </Box>
    </Box>
  );
}

export function titleMeta(t: Title) {
  const bits: string[] = [];
  if (t.year) bits.push(String(t.year));
  if (t.kind === "show") {
    const n = t.seasons.length;
    bits.push(n > 1 ? `${n} seasons` : `${t.videos.length} episode${t.videos.length === 1 ? "" : "s"}`);
  } else {
    const d = t.videos[0]?.progress?.d;
    if (d) bits.push(fmtDuration(d));
  }
  bits.push({ movies: "Movie", series: "TV series", anime: "Anime", unsorted: "Unsorted" }[t.cat]);
  return bits.join(" · ");
}

export function playLabel(t: Title) {
  const up = nextUp(t);
  if (up.how === "resume") return t.kind === "show" ? `Resume ${episodeLabel(up.video)}` : "Resume";
  if (up.how === "next") return `Play ${episodeLabel(up.video)}`;
  return "Play";
}

/** The big banner on Home and title pages. */
export function Hero({ title, onPlay, onInfo, compact }: { title: Title; onPlay: () => void; onInfo?: () => void; compact?: boolean }) {
  const up = nextUp(title);
  const v = titleVideo(title);
  const url = useVideoPicture(v, true);
  const p = up.video.progress;
  return (
    <Box data-testid="tv-hero" sx={{ position: "relative", height: compact ? { xs: "52vw", md: "62vh" } : { xs: "70vw", sm: "56vw", md: "78vh" }, minHeight: 300, maxHeight: 900, overflow: "hidden" }}>
      <Img url={url} name={title.name} big />
      <Box sx={{ position: "absolute", inset: 0, background: "linear-gradient(90deg, rgba(11,10,16,0.92) 0%, rgba(11,10,16,0.55) 38%, transparent 70%), linear-gradient(0deg, #0b0a10 0%, transparent 38%)" }} />
      <Box sx={{ position: "absolute", left: 0, right: 0, bottom: { xs: "8%", md: "14%" }, px: GUTTER, maxWidth: 760 }}>
        <Typography component="h1" sx={{ fontWeight: 900, letterSpacing: "-0.03em", lineHeight: 0.98, fontSize: { xs: 34, sm: 48, md: "clamp(48px, 5.4vw, 96px)" }, textShadow: "0 4px 30px rgba(0,0,0,0.5)" }}>
          {title.name}
        </Typography>
        <Typography sx={{ mt: 1.25, color: "rgba(255,255,255,0.82)", fontWeight: 600, fontSize: { xs: 14, md: 18 } }}>{titleMeta(title)}</Typography>
        {up.how === "resume" && p && (
          <Box sx={{ mt: 1.5, display: "flex", alignItems: "center", gap: 1.5, maxWidth: 360 }}>
            <Box sx={{ flex: 1, height: 4, borderRadius: 2, bgcolor: "rgba(255,255,255,0.25)", overflow: "hidden" }}>
              <Box sx={{ height: "100%", width: `${(p.t / p.d) * 100}%`, background: ACCENT }} />
            </Box>
            <Typography variant="body2" sx={{ color: "rgba(255,255,255,0.8)" }}>{fmtDuration(Math.max(60, p.d - p.t))} left</Typography>
          </Box>
        )}
        <Box sx={{ display: "flex", gap: 1.5, mt: 2.5, flexWrap: "wrap" }}>
          <Button data-nav data-nav-autofocus data-testid="hero-play" onClick={onPlay} startIcon={<PlayArrowRounded sx={{ fontSize: "30px !important" }} />}
            sx={{ bgcolor: "#fff", color: "#000", px: { xs: 2.5, md: 3.5 }, py: { xs: 1, md: 1.4 }, fontSize: { xs: 16, md: 20 }, "&:hover, &:focus-visible": { bgcolor: "rgba(255,255,255,0.82)" } }}>
            {playLabel(title)}
          </Button>
          {onInfo && (
            <Button data-nav data-testid="hero-info" onClick={onInfo} startIcon={<InfoOutlined />}
              sx={{ bgcolor: "rgba(109,109,120,0.55)", color: "#fff", px: { xs: 2.5, md: 3.5 }, py: { xs: 1, md: 1.4 }, fontSize: { xs: 16, md: 20 }, backdropFilter: "blur(8px)", "&:hover, &:focus-visible": { bgcolor: "rgba(109,109,120,0.4)" } }}>
              More info
            </Button>
          )}
        </Box>
      </Box>
    </Box>
  );
}

export function progressOf(v: Video) {
  const p = v.progress;
  if (!p || !p.d || isFinished(p)) return undefined;
  return p.t / p.d;
}
