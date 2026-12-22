// Photos on computers: photos and videos in justified rows by day, with zoom, filters and quick selection.
import { PhotoMatches } from "../PhotoMatches";
import { formatDate } from "../../core/dates";
import { TextMatches } from "../TextMatches";
import { CloseRounded, PhotoLibraryRounded, PhotoSizeSelectSmallRounded, SearchRounded, StarRounded, FileUploadOutlined } from "@mui/icons-material";
import { Box, Button, Chip, CircularProgress, IconButton, InputBase, Slider, Tooltip, Typography } from "@mui/material";
import { Chunks } from "../Chunks";
import { useLibrary } from "../../core/library";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { MemoriesRow } from "../Memories";
import { PeoplePage } from "../People";
import { MapBoundary } from "../MapBoundary";
import { create } from "zustand";
import { NS } from "../../config";
import { baseName } from "../../core/meta";
import { useOffline } from "../../core/offline";
import { matches, parseQuery } from "../../core/search";
import { useSettings } from "../../core/settings";
import type { CloudFile } from "../../core/types";
import { Empty, FADE, fadeOnLoad, SkeletonGrid, FailedEmpty, useSyncFailedEmpty } from "../common";
import { pickUpload, setUI, useUI } from "../store";
import { openFile } from "../viewers/open";
import { isMedia, isScreenshot, macInset, useLive, whenOf } from "./data";
import { Check, DurationBadge, catColors, useDesk, useNearScreen, useSharp, CAT_ICON } from "./parts";
import { clearSelection, openContext, selectClick, setVisible } from "./select";
import { NewButton, TOPBAR_H, lbTitle, uploadFolder } from "./TopBar";
import { useTheme } from "@mui/material";

const GAP = 6;

/** Picture shapes learnt from loaded thumbnails, for files Telegram has no size for (photos uploaded
 *  before 1.3.0). Remembered on this device and applied in batches, so the grid settles once. */
const ASPECTS = `${NS}-aspects`;
const useAspects = create<Record<string, number>>(() => {
  try {
    return JSON.parse(localStorage.getItem(ASPECTS) || "{}");
  } catch {
    return {};
  }
});
let learnt: Record<string, number> = {};
let flushTimer: ReturnType<typeof setTimeout> | null = null;
function learnAspect(key: string, ar: number) {
  learnt[key] = Math.round(ar * 1000) / 1000;
  flushTimer ||= setTimeout(() => {
    flushTimer = null;
    const all = { ...useAspects.getState(), ...learnt };
    learnt = {};
    useAspects.setState(all, true);
    try {
      const keys = Object.keys(all);
      localStorage.setItem(ASPECTS, JSON.stringify(keys.length > 8000 ? Object.fromEntries(keys.slice(-8000).map((k) => [k, all[k]])) : all));
    } catch {
      /* storage full or blocked: the shapes are just learnt again */
    }
  }, 400);
}
const side = (f: CloudFile) => f.rot === 90 || f.rot === 270;
/** Learnt shapes are of the picture as shown, so they're remembered per rotation. */
const aspectKey = (f: CloudFile) => (f.rot ? `${f.key}|${f.rot}` : f.key);
const aspectOf = (f: CloudFile, learnt: Record<string, number>) => {
  const w = f.media?.w, h = f.media?.h;
  const ar = w && h ? (side(f) ? h / w : w / h) : learnt[aspectKey(f)] || (f.category === "video" ? 16 / 9 : 4 / 3);
  return Math.min(2.6, Math.max(0.5, ar));
};

function dayLabel(t: number) {
  const d = new Date(t);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  if (d.toDateString() === new Date(Date.now() - 86400000).toDateString()) return "Yesterday";
  return formatDate(d, undefined, d.getFullYear() === now.getFullYear() ? { weekday: "long", day: "numeric", month: "long" } : { day: "numeric", month: "long", year: "numeric" });
}

function Tile({ file, w, h, selected, selecting, onClick, onCheck }: {
  file: CloudFile; w: number; h: number; selected: boolean; selecting: boolean; onClick: (e: React.MouseEvent) => void; onCheck: (e: React.MouseEvent) => void;
}) {
  const [ref, near, now] = useNearScreen<HTMLDivElement>();
  const url = useSharp(file, near, Math.max(w, h), now);
  const dark = useTheme().palette.mode === "dark";
  const known = useAspects((s) => s[aspectKey(file)]);
  const { fg, bg } = catColors(file.category, dark);
  const Icon = CAT_ICON[file.category];
  return (
    <Box ref={ref} data-testid="photo-tile" data-key={file.key} aria-selected={selected} onClick={onClick} onContextMenu={(e) => openContext(e, file)}
      sx={{ position: "relative", width: w, height: h, flexShrink: 0, cursor: "pointer", userSelect: "none", bgcolor: selected ? "action.selected" : "transparent", borderRadius: "6px",
        "&:hover .chk, &:focus-within .chk": { opacity: 1 }, "&:hover .shade": { opacity: 1 } }}>
      <Box sx={{ position: "absolute", inset: selected ? 10 : 0, borderRadius: selected ? "10px" : "6px", overflow: "hidden", transition: "inset .14s ease, border-radius .14s ease", bgcolor: url ? (dark ? "#2a2b30" : "#e9e9ee") : bg, display: "grid", placeItems: "center",
        outline: selected ? "3px solid" : "none", outlineColor: "primary.main" }}>
        {url ? (
          <Box component="img" {...FADE} src={url} alt={file.name} draggable={false}
            onLoad={(e) => { const i = e.currentTarget; fadeOnLoad(e); if (!file.media?.w && !known && i.naturalWidth) learnAspect(aspectKey(file), i.naturalWidth / i.naturalHeight); }}
            sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
        ) : (
          <Icon sx={{ fontSize: 36, color: fg }} />
        )}
        <Box className="shade" sx={{ position: "absolute", inset: 0, opacity: selecting ? 1 : 0, transition: "opacity .15s", background: "linear-gradient(180deg, rgba(0,0,0,.38) 0%, rgba(0,0,0,0) 32%)", pointerEvents: "none" }} />
        {file.fav && <StarRounded sx={{ position: "absolute", left: 8, bottom: 8, fontSize: 19, color: "#ffd25e", filter: "drop-shadow(0 1px 2px #0009)" }} aria-label="Favorite" />}
        {file.category === "video" && <DurationBadge sec={file.media?.dur || 0} small={h < 160} />}
      </Box>
      <Box className="chk" role="checkbox" aria-checked={selected} aria-label={`Select ${file.name}`} tabIndex={0} onClick={onCheck}
        onKeyDown={(e) => (e.key === " " || e.key === "Enter") && (e.preventDefault(), onCheck(e as any))}
        sx={{ position: "absolute", top: selected ? 2 : 10, left: selected ? 2 : 10, opacity: selected || selecting ? 1 : 0, transition: "opacity .12s", zIndex: 2 }}>
        <Check on={selected} />
      </Box>
    </Box>
  );
}

function Rows({ items, width, height, list }: { items: CloudFile[]; width: number; height: number; list: CloudFile[] }) {
  const learnt = useAspects();
  const selectedList = useUI((s) => s.selected);
  const selected = useMemo(() => new Set(selectedList), [selectedList]);
  const selecting = selected.size > 0;
  const rows = useMemo(() => {
    const out: { items: CloudFile[]; h: number }[] = [];
    let cur: CloudFile[] = [];
    let sum = 0;
    for (const f of items) {
      cur.push(f);
      sum += aspectOf(f, learnt);
      if (sum * height + GAP * (cur.length - 1) >= width) {
        out.push({ items: cur, h: (width - GAP * (cur.length - 1)) / sum });
        cur = [];
        sum = 0;
      }
    }
    if (cur.length) out.push({ items: cur, h: height });
    return out;
  }, [items, width, height, learnt]);
  const click = (e: React.MouseEvent, f: CloudFile) => {
    e.stopPropagation();
    if (e.shiftKey || e.metaKey || e.ctrlKey) return selectClick(e, f, list);
    if (selecting) return selectClick(e, f, list, true);
    openFile(f, list);
  };
  const check = (e: React.MouseEvent, f: CloudFile) => {
    e.stopPropagation();
    selectClick(e, f, list, !e.shiftKey);
  };
  return (
    <Chunks items={rows} size={10} guess={height + GAP} render={(part) => (
      <Box sx={{ display: "flex", flexDirection: "column", gap: `${GAP}px`, pb: `${GAP}px` }}>
        {part.map((r, i) => (
          <Box key={i} sx={{ display: "flex", gap: `${GAP}px` }}>
            {r.items.map((f) => (
              <Tile key={f.key} file={f} w={Math.floor(aspectOf(f, learnt) * r.h)} h={Math.floor(r.h)} selected={selected.has(f.key)} selecting={selecting}
                onClick={(e) => click(e, f)} onCheck={(e) => check(e, f)} />
            ))}
          </Box>
        ))}
      </Box>
    )} />
  );
}

const PlacesMap = lazy(() => import("../PlacesMap"));

function PlacesPage({ withTitle }: { withTitle: boolean }) {
  const live = useLive();
  return (
    <Box sx={{ height: withTitle ? "100dvh" : `calc(100dvh - ${TOPBAR_H}px)`, display: "flex", flexDirection: "column", pt: withTitle ? 3 : 2, pb: 2.5, boxSizing: "border-box" }} data-testid="places-page">
      {withTitle && <Typography component="h1" sx={{ fontSize: 30, fontWeight: 800, letterSpacing: "-.02em", mb: 2 }} data-testid="place-title">Places</Typography>}
      <Box sx={{ flex: 1, minHeight: 0, position: "relative" }}>
        <MapBoundary>
          <Suspense fallback={<Box sx={{ height: "100%", display: "grid", placeItems: "center" }}><CircularProgress /></Box>}>
            <PlacesMap files={live} />
          </Suspense>
        </MapBoundary>
      </Box>
    </Box>
  );
}

function PeopleScope({ withTitle }: { withTitle: boolean }) {
  const person = useUI((s) => s.lb.person);
  return (
    <Box sx={{ pt: withTitle ? 3 : 2, pb: 4 }} data-testid="people-page">
      {withTitle && !person && <Typography component="h1" sx={{ fontSize: 30, fontWeight: 800, letterSpacing: "-.02em", mb: 2.5 }} data-testid="place-title">People</Typography>}
      <PeoplePage pid={person} setPid={(p) => setUI({ lb: { scope: "people", person: p || undefined } })} />
    </Box>
  );
}

export function MediaView({ withTitle }: { withTitle: boolean }) {
  const scope = useUI((s) => s.lb.scope);
  if (scope === "places") return <PlacesPage withTitle={withTitle} />;
  if (scope === "people") return <PeopleScope withTitle={withTitle} />;
  return <MediaGrid withTitle={withTitle} />;
}

function MediaGrid({ withTitle }: { withTitle: boolean }) {
  const d = useDesk();
  const live = useLive();
  const lb = useUI((s) => s.lb);
  const kind = useUI((s) => s.lbKind);
  const offline = useOffline((s) => s.keys);
  const zoom = useSettings((s) => s.lbZoom);
  const syncing = useLibrary((s) => s.syncing);
  const set = useSettings((s) => s.set);
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    setQ("");
  }, [lb.scope, lb.folder]);

  const inScope = useMemo(() => {
    let m = live.filter(isMedia);
    if (lb.scope === "fav") m = m.filter((f) => f.fav);
    if (lb.scope === "video") m = m.filter((f) => f.category === "video");
    if (lb.scope === "offline") m = m.filter((f) => offline.has(f.key));
    if (lb.scope === "album") m = m.filter((f) => f.folder === lb.folder);
    return m;
  }, [live, lb, offline]);
  const hasShots = inScope.some(isScreenshot);
  const failedEmpty = useSyncFailedEmpty();
  const shown = useMemo(() => {
    let m = inScope;
    if (kind === "photo") m = m.filter((f) => f.category === "photo");
    if (kind === "video") m = m.filter((f) => f.category === "video");
    if (kind === "shot") m = m.filter(isScreenshot);
    if (q.trim()) {
      const p = parseQuery(q);
      m = m.filter((f) => matches(f, p.filters, p.words));
    }
    const when = lb.scope === "added" ? (f: CloudFile) => f.date : whenOf;
    return [...m].sort((a, b) => when(b) - when(a));
  }, [inScope, kind, q, lb.scope]);
  // Photos that show the search words (photo search by content)
  const qp = useMemo(() => parseQuery(q), [q]);
  const photoWords = qp.words.join(" ");
  const photoPool = useMemo(() => (photoWords && kind !== "video" ? inScope.filter((f) => f.category === "photo" && matches(f, qp.filters, [])) : []), [photoWords, inScope, kind, qp]);
  useEffect(() => {
    setVisible(shown);
    return () => setVisible([]);
  }, [shown]);

  const groups = useMemo(() => {
    const when = lb.scope === "added" ? (f: CloudFile) => f.date : whenOf;
    const out: { key: string; label: string; items: CloudFile[] }[] = [];
    for (const f of shown) {
      const t = when(f);
      const key = new Date(t).toDateString();
      let g = out[out.length - 1];
      if (!g || g.key !== key) out.push((g = { key, label: dayLabel(t), items: [] }));
      g.items.push(f);
    }
    return out;
  }, [shown, lb.scope]);

  const chips: { k: typeof kind; label: string }[] = [
    { k: "all", label: "All" },
    ...(lb.scope === "video" ? [] : [{ k: "photo" as const, label: "Photos" }, { k: "video" as const, label: "Videos" }]),
    ...(hasShots && lb.scope !== "video" ? [{ k: "shot" as const, label: "Screenshots" }] : []),
  ];
  const title = lbTitle(lb.scope, lb.folder);
  return (
    <Box onClick={clearSelection} sx={{ minHeight: "100%" }} data-testid="media-view">
      <Box sx={{ position: "sticky", top: 0, zIndex: 5, mx: -4, px: 4, pt: withTitle ? 3 : 1.5, pb: 1.75, mb: 0.5, bgcolor: `${d.main}e6`, backdropFilter: "saturate(1.4) blur(14px)", WebkitAppRegion: macInset() && withTitle ? "drag" : undefined } as any}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
          {withTitle && <Typography component="h1" sx={{ fontSize: 30, fontWeight: 800, letterSpacing: "-.02em", mr: 1 }} data-testid="place-title">{title}</Typography>}
          <Box sx={{ display: "flex", gap: 1, WebkitAppRegion: "no-drag" } as any}>
            {chips.map((c) => (
              <Chip key={c.k} label={c.label} onClick={(e) => { e.stopPropagation(); setUI({ lbKind: c.k }); }} data-testid={`lb-chip-${c.k}`}
                sx={{ height: 34, px: 0.5, fontSize: 14, bgcolor: kind === c.k ? "text.primary" : d.field, color: kind === c.k ? d.main : "text.secondary", "&:hover": { bgcolor: kind === c.k ? "text.primary" : d.cardHover } }} />
            ))}
          </Box>
          <Box sx={{ flex: 1 }} />
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, WebkitAppRegion: "no-drag" } as any} onClick={(e) => e.stopPropagation()}>
            {searching ? (
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, height: 36, px: 1.25, borderRadius: "10px", bgcolor: d.field, width: 260 }}>
                <SearchRounded sx={{ fontSize: 19, color: "text.secondary" }} />
                <InputBase autoFocus fullWidth value={q} placeholder={`Search ${title.toLowerCase()}`} onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && (setQ(""), setSearching(false))} sx={{ fontSize: 14 }} inputProps={{ "aria-label": "Search photos", "data-testid": "lb-search" }} />
                <IconButton size="small" onClick={() => { setQ(""); setSearching(false); }} aria-label="Close search" sx={{ p: 0.25 }}><CloseRounded sx={{ fontSize: 18 }} /></IconButton>
              </Box>
            ) : (
              <Tooltip title="Search"><IconButton onClick={() => setSearching(true)} aria-label="Search photos"><SearchRounded /></IconButton></Tooltip>
            )}
            <Tooltip title="Picture size">
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, width: 170 }}>
                <PhotoSizeSelectSmallRounded sx={{ fontSize: 18, color: "text.secondary" }} />
                <Slider size="small" min={130} max={380} step={10} value={zoom} onChange={(_, v) => set({ lbZoom: v as number })} aria-label="Picture size" data-testid="lb-zoom" />
              </Box>
            </Tooltip>
            {withTitle && (
              <>
                <Tooltip title="Upload photos"><IconButton onClick={() => pickUpload(uploadFolder())} aria-label="Upload files"><FileUploadOutlined /></IconButton></Tooltip>
                <NewButton compact />
              </>
            )}
          </Box>
        </Box>
      </Box>
      <Box ref={box}>
        {lb.scope === "all" && kind === "all" && !q.trim() && <MemoriesRow big />}
        {photoWords && kind !== "video" && <Box sx={{ mx: -1, mb: 1 }}><TextMatches words={photoWords} pool={photoPool} /></Box>}
        {photoWords && kind !== "video" && <Box sx={{ mx: -1, mb: 2 }}><PhotoMatches words={photoWords} pool={photoPool} /></Box>}
        {groups.map((g) => (
          <Box key={g.key} component="section" sx={{ mb: 3 }} data-testid="lb-day">
            <Box sx={{ display: "flex", alignItems: "baseline", gap: 1.25, mb: 1.25 }}>
              <Typography fontSize={18} fontWeight={700}>{g.label}</Typography>
              <Typography fontSize={13.5} color="text.secondary">
                {g.items.length} item{g.items.length === 1 ? "" : "s"}
                {lb.scope !== "album" && new Set(g.items.map((f) => f.folder)).size === 1 && g.items[0].folder !== "/" ? ` · ${baseName(g.items[0].folder)}` : ""}
              </Typography>
            </Box>
            <Rows items={g.items} width={width} height={zoom} list={shown} />
          </Box>
        ))}
        {!shown.length && syncing && !live.length ? (
          <Box data-testid="lb-loading" sx={{ pt: 1 }}>
            <SkeletonGrid n={18} cols="repeat(auto-fill, minmax(180px, 1fr))" ratio="4/3" radius={6} gap={0.5} />
          </Box>
        ) : !shown.length && failedEmpty ? <FailedEmpty /> : !shown.length && (inScope.length || q ? (
          <Empty icon={<PhotoLibraryRounded />} title="Nothing here" text={q ? "No photos or videos match your search." : "Try another filter."} />
        ) : (
          <Empty icon={<PhotoLibraryRounded />} title={lb.scope === "all" ? "No photos or videos yet" : "Nothing here yet"}
            text={lb.scope === "fav" ? "Star photos to see them here." : lb.scope === "offline" ? "Photos you keep offline show up here." : "Drop photos anywhere in this window to upload them."}
            action={lb.scope === "all" || lb.scope === "album" ? <Button variant="contained" startIcon={<FileUploadOutlined />} onClick={(e) => { e.stopPropagation(); pickUpload(uploadFolder()); }}>Upload photos</Button> : undefined} />
        ))}
      </Box>
    </Box>
  );
}
