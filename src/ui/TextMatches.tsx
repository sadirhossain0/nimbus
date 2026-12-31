// Search results: photos and PDFs with the typed words written in them (text search).
import { TextSnippetRounded } from "@mui/icons-material";
import { Box, ButtonBase, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { canSearchText, searchText, useTextSearch, type TextHit } from "../core/textSearch";
import type { CloudFile } from "../core/types";
import { CategoryIcon, useThumb } from "./common";
import { useReportHits } from "./smartHits";
import { openFile } from "./viewers/open";

function Row({ hit, list }: { hit: TextHit; list: CloudFile[] }) {
  const f = hit.file;
  const url = useThumb(f);
  const [before, word, after] = hit.snippet;
  return (
    <ButtonBase onClick={() => openFile(f, list)} data-testid="text-match" data-name={f.name}
      sx={{ width: "100%", justifyContent: "flex-start", gap: 1.5, px: 1, py: 0.75, borderRadius: 2, textAlign: "left", transition: "background-color var(--go-fast)", "&:hover, &:focus-visible": { bgcolor: "action.hover" } }}>
      <Box data-pic={f.key} sx={{ width: 44, height: 44, flex: "none", borderRadius: 1.5, overflow: "hidden", display: "grid", placeItems: "center", bgcolor: "action.hover" }}>
        {url ? <Box component="img" src={url} alt="" loading="lazy" sx={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <CategoryIcon cat={f.category} size={44} />}
      </Box>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>{f.name}</Typography>
        <Typography variant="body2" color="text.secondary" noWrap data-testid="text-snippet">
          {before}<Box component="mark" sx={{ bgcolor: "primary.main", color: "primary.contrastText", borderRadius: 0.5, px: 0.25 }}>{word}</Box>{after}
        </Typography>
      </Box>
    </ButtonBase>
  );
}

/** Files among `pool` with `words` written in them, as their own section of the results. */
export function TextMatches({ words, pool }: { words: string; pool: CloudFile[] }) {
  const { on, phase, done, total } = useTextSearch();
  const [hits, setHits] = useState<TextHit[]>([]);
  const ready = on && (phase === "index" || phase === "ready");
  useEffect(() => {
    if (!words.trim() || !ready) return setHits([]);
    const t = setTimeout(() => setHits(searchText(words, pool)), 200);
    return () => clearTimeout(t);
    // `done` re-runs the search as more files are read
  }, [words, pool, ready, phase === "index" ? Math.floor(done / 10) : done]);
  const show = !!words.trim() && ready && canSearchText() && hits.length > 0;
  useReportHits("text", show ? hits.length : 0);
  if (!show) return null;
  const list = hits.map((h) => h.file);
  return (
    <Box sx={{ px: 1, pb: 1 }} data-testid="text-matches">
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, py: 1 }}>
        <TextSnippetRounded fontSize="small" color="primary" />
        <Typography variant="subtitle2" sx={{ flex: 1 }} noWrap>Written in photos and PDFs</Typography>
        {phase === "index" && <Typography variant="caption" color="text.secondary">{done} of {total} read</Typography>}
      </Box>
      {hits.map((h) => <Row key={h.file.key} hit={h} list={list} />)}
    </Box>
  );
}
