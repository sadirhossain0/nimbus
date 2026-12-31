// Search results: photos that show what was typed (photo search by content).
import { AutoAwesomeRounded } from "@mui/icons-material";
import { Box, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { canSearchPhotos, searchPhotos, usePhotoAI } from "../core/photoAI";
import type { CloudFile } from "../core/types";
import { CategoryIcon, useThumb } from "./common";
import { useReportHits } from "./smartHits";
import { openFile } from "./viewers/open";

function Cell({ file, list, score }: { file: CloudFile; list: CloudFile[]; score?: number }) {
  const url = useThumb(file);
  return (
    <Box component="button" onClick={() => openFile(file, list)} data-testid="photo-match" data-pic={file.key} data-name={file.name} data-score={score?.toFixed(3)} aria-label={file.name}
      sx={{ p: 0, border: 0, aspectRatio: "1", bgcolor: "action.hover", cursor: "pointer", overflow: "hidden", borderRadius: 1.5, display: "grid", placeItems: "center", "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" } }}>
      {url ? <Box component="img" src={url} alt="" loading="lazy" sx={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <CategoryIcon cat="photo" size={32} />}
    </Box>
  );
}

/** Photos among `pool` that show `words`, as their own section of the results. */
export function PhotoMatches({ words, pool }: { words: string; pool: CloudFile[] }) {
  const { on, phase, done, total } = usePhotoAI();
  const [hits, setHits] = useState<CloudFile[]>([]);
  const [scores, setScores] = useState<Record<string, number>>({});
  const ready = on && (phase === "index" || phase === "ready");
  useEffect(() => {
    let live = true;
    if (!words.trim() || !ready) return setHits([]);
    const t = setTimeout(() => {
      searchPhotos(words, pool).then((r) => { if (!live) return; setHits(r.map((x) => x.file)); setScores(Object.fromEntries(r.map((x) => [x.file.key, x.score]))); }, () => live && setHits([]));
    }, 250);
    return () => { live = false; clearTimeout(t); };
    // `done` re-runs the search as more photos are looked at
  }, [words, pool, ready, phase === "index" ? Math.floor(done / 25) : done]);
  const show = !!words.trim() && ready && canSearchPhotos() && hits.length > 0;
  useReportHits("photo", show ? hits.length : 0);
  if (!show) return null;
  return (
    <Box sx={{ px: 1, pb: 1 }} data-testid="photo-matches">
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, py: 1 }}>
        <AutoAwesomeRounded fontSize="small" color="primary" />
        <Typography variant="subtitle2" sx={{ flex: 1 }} noWrap>
          Photos showing “{words.trim()}”
        </Typography>
        {phase === "index" && <Typography variant="caption" color="text.secondary">{done} of {total} photos looked at</Typography>}
      </Box>
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: 0.5 }}>
        {hits.map((f) => <Cell key={f.key} file={f} list={hits} score={scores[f.key]} />)}
      </Box>
    </Box>
  );
}
