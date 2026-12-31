import { PhotoLibraryRounded, PlayArrowRounded, PlayCircleRounded, ShuffleRounded, VideoLibraryRounded, LibraryMusicRounded, GraphicEqRounded } from "@mui/icons-material";
import { formatDate } from "../core/dates";
import { Box, Button, LinearProgress, List, Tab, Tabs, Typography } from "@mui/material";
import { Suspense, lazy, useMemo, useRef, useState } from "react";
const PlacesMap = lazy(() => import("./PlacesMap"));
import { MapBoundary } from "./MapBoundary";
import { Chunks, useWidth } from "./Chunks";
import { PeoplePage } from "./People";
import { peopleAvailable } from "../core/people";
import { allPositions } from "../core/history";
import { useLibrary } from "../core/library";
import type { CloudFile } from "../core/types";
import { actFavorite } from "./actions";
import { Empty, FADE, FileRow, fmtSize, fmtTime, SkeletonGrid, useFirstLoad, useSyncFailedEmpty, SyncAlert, FailedEmpty, useThumb, CategoryIcon } from "./common";
import { setUI, useUI } from "./store";
import { playQueue, useAudio } from "./viewers/audio";
import { openFile } from "./viewers/open";

function PhotoCell({ file, list }: { file: CloudFile; list: CloudFile[] }) {
  const url = useThumb(file);
  return (
    <Box onClick={() => openFile(file, list)} data-testid="photo-cell" data-pic={file.key} sx={{ aspectRatio: "1", bgcolor: "action.hover", cursor: "pointer", overflow: "hidden", borderRadius: 1.5, display: "grid", placeItems: "center" }}>
      {url ? <Box component="img" {...FADE} src={url} alt={file.name} loading="lazy" sx={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <CategoryIcon cat="photo" size={40} />}
    </Box>
  );
}

function VideoCard({ file, list, pos }: { file: CloudFile; list: CloudFile[]; pos?: { t: number; d: number } }) {
  const url = useThumb(file);
  return (
    <Box onClick={() => openFile(file, list)} sx={{ cursor: "pointer", minWidth: 200, maxWidth: 240 }}>
      <Box sx={{ position: "relative", aspectRatio: "16/9", borderRadius: 3, overflow: "hidden", bgcolor: "action.hover", display: "grid", placeItems: "center" }}>
        {url ? <Box component="img" {...FADE} src={url} alt="" sx={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <CategoryIcon cat="video" size={48} />}
        <PlayCircleRounded sx={{ position: "absolute", fontSize: 44, color: "#fffd", filter: "drop-shadow(0 1px 4px #0008)" }} />
        {pos && <LinearProgress variant="determinate" value={(pos.t / pos.d) * 100} sx={{ position: "absolute", left: 0, right: 0, bottom: 0, borderRadius: 0, height: 4 }} />}
      </Box>
      <Typography variant="body2" fontWeight={600} noWrap sx={{ mt: 0.75 }}>{file.name}</Typography>
      <Typography variant="caption" color="text.secondary">{pos ? `${fmtTime(pos.t)} of ${fmtTime(pos.d)}` : fmtSize(file.size)}</Typography>
    </Box>
  );
}

/** "Today", "Yesterday", "Mon, 3 Nov", "3 Nov 2025" */
function dayLabel(t: number) {
  const d = new Date(t);
  const today = new Date();
  const y = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return formatDate(d, "en-GB", d.getFullYear() === today.getFullYear() ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

function Timeline({ photos }: { photos: CloudFile[] }) {
  const { ordered, groups } = useMemo(() => {
    const when = (f: CloudFile) => f.taken || f.date;
    const ordered = [...photos].sort((a, b) => when(b) - when(a));
    const groups: { key: string; label: string; month?: string; items: CloudFile[] }[] = [];
    let lastMonth = "";
    for (const f of ordered) {
      const d = new Date(when(f));
      const key = d.toDateString();
      let g = groups[groups.length - 1];
      if (!g || g.key !== key) {
        const month = formatDate(d, "en-GB", { month: "long", year: "numeric" });
        g = { key, label: dayLabel(when(f)), month: month !== lastMonth ? month : undefined, items: [] };
        lastMonth = month;
        groups.push(g);
      }
      g.items.push(f);
    }
    return { ordered, groups };
  }, [photos]);
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const cols = Math.max(1, Math.floor((width + 4) / 108));
  const cell = (width - 4 * (cols - 1)) / cols + 4;
  // A day's height, for the days not drawn yet: its titles and rows of photos.
  const guess = groups.length ? groups.reduce((s, g) => s + (g.month ? 100 : 40) + Math.ceil(g.items.length / cols) * cell, 0) / groups.length : 100;
  return (
    <Box ref={box} sx={{ px: 0.5, pb: 2 }} data-testid="timeline">
      {width > 0 && (
        <Chunks items={groups} size={6} guess={guess} render={(part) => part.map((g) => (
          <Box key={g.key}>
            {g.month && <Typography variant="h6" sx={{ px: 1, pt: 2 }} data-testid="timeline-month">{g.month}</Typography>}
            <Typography variant="subtitle2" color="text.secondary" sx={{ px: 1, pt: 1, pb: 0.75 }} data-testid="timeline-day">{g.label} · {g.items.length}</Typography>
            <Chunks items={g.items} guess={cell / cols} cols={cols} render={(part) => (
              <Box sx={{ display: "grid", gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: 0.5, pb: 0.5 }}>
                {part.map((p) => <PhotoCell key={p.key} file={p} list={ordered} />)}
              </Box>
            )} />
          </Box>
        ))} />
      )}
    </Box>
  );
}

export function Media() {
  const [tab, setTab] = useState(() => (useUI.getState().lb.scope === "people" && peopleAvailable() ? 4 : 0));
  const firstLoad = useFirstLoad();
  const failedEmpty = useSyncFailedEmpty();
  const files = useLibrary((s) => s.files);
  const playingKey = useAudio((s) => s.queue[s.index]?.key);
  const { photos, videos, audio } = useMemo(() => {
    const live = files.filter((f) => !f.trashed && !f.missing.length);
    return { photos: live.filter((f) => f.category === "photo"), videos: live.filter((f) => f.category === "video"), audio: live.filter((f) => f.category === "audio") };
  }, [files]);
  const positions = allPositions();
  const continuing = videos.filter((v) => positions[v.key]).sort((a, b) => positions[b.key].at - positions[a.key].at);

  return (
    <Box sx={{ pb: 16, maxWidth: 900, mx: "auto" }}>
      <Box sx={{ position: "sticky", top: 0, zIndex: 10, bgcolor: "background.default", pt: "max(8px, env(safe-area-inset-top))" }}>
        <Typography variant="h6" sx={{ px: 2, py: 1 }}>Media</Typography>
        <Tabs value={tab} onChange={(_, v) => setTab(v)} variant={peopleAvailable() ? "scrollable" : "fullWidth"} scrollButtons={false}>
          <Tab label={`Photos · ${photos.length}`} />
          <Tab label={`Videos · ${videos.length}`} />
          <Tab label={`Audio · ${audio.length}`} />
          <Tab label="Places" data-testid="media-places" />
          {peopleAvailable() && <Tab label="People" value={4} data-testid="media-people" />}
        </Tabs>
      </Box>
      <SyncAlert sx={{ mx: 1.5, mt: 1.5, mb: 0 }} />
      {tab === 0 && (photos.length ? <Timeline photos={photos} /> : firstLoad ? <Box sx={{ px: 0.5, py: 1 }}><SkeletonGrid n={15} cols="repeat(3, 1fr)" ratio="1" radius={6} gap={0.5} /></Box> : failedEmpty ? <FailedEmpty /> : <Empty icon={<PhotoLibraryRounded />} title="No photos yet" />)}
      {tab === 1 && (
        <Box sx={{ p: 2 }}>
          {continuing.length > 0 && (
            <>
              <Typography variant="subtitle1" sx={{ mb: 1 }}>Continue watching</Typography>
              <Box sx={{ display: "flex", gap: 1.5, overflowX: "auto", pb: 2 }}>
                {continuing.map((v) => <VideoCard key={v.key} file={v} list={videos} pos={positions[v.key]} />)}
              </Box>
            </>
          )}
          {videos.length ? (
            <>
              <Typography variant="subtitle1" sx={{ mb: 1 }}>All videos</Typography>
              <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 1.5 }}>
                {videos.map((v) => <VideoCard key={v.key} file={v} list={videos} />)}
              </Box>
            </>
          ) : failedEmpty ? <FailedEmpty /> : <Empty icon={<VideoLibraryRounded />} title="No videos yet" />}
        </Box>
      )}
      {tab === 3 && (
        <Box sx={{ height: "calc(100dvh - 210px)", position: "relative", mx: 1 }}>
          <MapBoundary><Suspense fallback={<Box sx={{ p: 4, textAlign: "center" }}>Loading the map…</Box>}><PlacesMap files={files} /></Suspense></MapBoundary>
        </Box>
      )}
      {tab === 4 && <Box sx={{ p: 2 }}><PeoplePage compact /></Box>}
      {tab === 2 && (audio.length ? (
        <Box sx={{ p: 1 }}>
          <Box sx={{ display: "flex", gap: 1, p: 1 }}>
            <Button variant="contained" startIcon={<PlayArrowRounded />} onClick={() => playQueue(audio, 0)}>Play all</Button>
            <Button variant="outlined" startIcon={<ShuffleRounded />} onClick={() => playQueue(audio, 0, true)}>Shuffle</Button>
          </Box>
          <List>
            {audio.map((a, i) => (
              <Box key={a.key} sx={{ position: "relative" }}>
                <FileRow file={a} onOpen={() => playQueue(audio, i)} onStar={() => actFavorite(a)} onMore={() => setUI({ sheet: a })} />
                {playingKey === a.key && <GraphicEqRounded color="primary" sx={{ position: "absolute", left: 22, top: 20, pointerEvents: "none" }} />}
              </Box>
            ))}
          </List>
        </Box>
      ) : failedEmpty ? <FailedEmpty /> : <Empty icon={<LibraryMusicRounded />} title="No audio yet" />)}
    </Box>
  );
}
