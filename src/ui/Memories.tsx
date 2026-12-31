// "On this day": photos and videos taken on this date in earlier years.
import { AutoAwesomeRounded } from "@mui/icons-material";
import { Box, Typography } from "@mui/material";
import { useMemo } from "react";
import { useLibrary } from "../core/library";
import { memories } from "../core/places";
import type { CloudFile } from "../core/types";
import { useThumb } from "./common";
import { openFile } from "./viewers/open";

function MemoryCard({ items, label, sub, big }: { items: CloudFile[]; label: string; sub: string; big?: boolean }) {
  const cover = items.find((f) => f.category === "photo") || items[0];
  const url = useThumb(cover);
  return (
    <Box component="button" onClick={(e) => { e.stopPropagation(); openFile(cover, items); }} data-testid="memory-card" data-pic={cover.key}
      sx={{ all: "unset", cursor: "pointer", position: "relative", flex: "0 0 auto", width: big ? 300 : 220, height: big ? 190 : 150, borderRadius: "16px", overflow: "hidden", bgcolor: "action.hover",
        "&:hover img": { transform: "scale(1.04)" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" } }}>
      {url && <Box component="img" src={url} alt="" sx={{ width: "100%", height: "100%", objectFit: "cover", transition: "transform var(--go-slow)" }} />}
      <Box sx={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(0,0,0,0) 40%, rgba(0,0,0,.72) 100%)" }} />
      <Box sx={{ position: "absolute", left: 14, right: 14, bottom: 12, color: "#fff" }}>
        <Typography fontWeight={800} fontSize={big ? 19 : 16} lineHeight={1.2}>{label}</Typography>
        <Typography fontSize={12.5} sx={{ opacity: 0.85 }}>{sub} · {items.length} item{items.length === 1 ? "" : "s"}</Typography>
      </Box>
    </Box>
  );
}

/** A row of memory cards; renders nothing when there are none. */
export function MemoriesRow({ big }: { big?: boolean }) {
  const files = useLibrary((s) => s.files);
  const m = useMemo(() => memories(files), [files]);
  if (!m.years.length) return null;
  return (
    <Box component="section" sx={{ mb: 3.5 }} data-testid="memories">
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1.5 }}>
        <AutoAwesomeRounded sx={{ fontSize: 18, color: "#f5b941" }} />
        <Typography fontSize={15} fontWeight={700}>{m.week ? "This week in earlier years" : "On this day"}</Typography>
      </Box>
      <Box sx={{ display: "flex", gap: 1.5, overflowX: "auto", pb: 0.5, "&::-webkit-scrollbar": { height: 6 } }}>
        {m.years.map((y) => (
          <MemoryCard key={y.year} items={y.items} big={big} label={y.ago === 1 ? "1 year ago" : `${y.ago} years ago`}
            sub={new Date(y.items[0].taken!).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })} />
        ))}
      </Box>
    </Box>
  );
}
