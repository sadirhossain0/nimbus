// The desktop file browser (grid or list) and the notices above it.
import { PhotoMatches } from "../PhotoMatches";
import { TextMatches } from "../TextMatches";
import { useAnySmartHits } from "../smartHits";
import {
  ArrowDownwardRounded, ArrowUpwardRounded, CloseRounded, ContentCopyRounded, ContentCutRounded, ContentPasteRounded,
  DeleteSweepRounded, FolderCopyRounded, FolderOpenRounded, HistoryRounded, OfflinePinRounded,
  RestoreRounded, SearchOffRounded, StarRounded, WarningAmberRounded
} from "@mui/icons-material";
import { Alert, Box, Button, Chip, IconButton, Typography } from "@mui/material";
import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useLibrary } from "../../core/library";
import { baseName, parentPath } from "../../core/meta";
import { useOffline } from "../../core/offline";
import { useSettings, type SortKey } from "../../core/settings";
import { useTransfers } from "../../core/transfers";
import { dismissUpdate, installUpdate, updateLabel, updateTitle, useUpdates } from "../../core/updates";
import { showWhatsNew } from "../../core/whatsNew";
import type { CloudFile } from "../../core/types";
import { actEmptyTrash, actPaste } from "../actions";
import { Empty, fmtDate, fmtSize, fmtTime, SkeletonGrid, SkeletonRows, SyncAlert, useFirstLoad, useSyncFailedEmpty, FailedEmpty } from "../common";
import { removePart } from "../../core/search";
import { structuredChips, useBrowseData } from "../Files";
import { TIGHT, go, notify, openFolder, setUI, useUI } from "../store";
import { openFile } from "../viewers/open";
import { FileCard, FolderCard, MiniThumb, useDesk, useTight } from "./parts";
import { fileDrag } from "./dragMove";
import { clearSelection, coarse, openContext, selectClick, setVisible } from "./select";
import { openFolderMenu } from "./Details";
import { Glide } from "../Glide";
import { Chunks } from "../Chunks";

const GRID = "repeat(auto-fill, minmax(176px, 1fr))";
// Two next to each other in a narrow window.
const TIGHT_GRID = "repeat(auto-fill, minmax(150px, 1fr))";

export function FileArea({ files, flat, trash, sub }: { files: CloudFile[]; flat?: boolean; trash?: boolean; sub?: (f: CloudFile) => string | undefined }) {
  const view = useSettings((s) => s.deskView);
  const selectedList = useUI((s) => s.selected);
  const selected = useMemo(() => new Set(selectedList), [selectedList]);
  const offline = useOffline((s) => s.keys);
  const tight = useTight();
  const open = (f: CloudFile) => (trash ? undefined : openFile(f, files));
  const click = (e: React.MouseEvent, f: CloudFile) => {
    e.stopPropagation();
    if (coarse() && !e.shiftKey && !e.metaKey && !e.ctrlKey && !trash) return open(f);
    selectClick(e, f, files);
  };
  if (view === "list") return <ListTable files={files} flat={flat} trash={trash} onClick={click} onOpen={open} />;
  return (
    <Box data-testid="file-grid">
      <Glide items={files}>
      <Chunks items={files} guess={60} cols={(w) => Math.floor((w + 20) / (tight ? 170 : 196))} render={(part) => (
        <Box sx={{ display: "grid", gridTemplateColumns: tight ? TIGHT_GRID : GRID, gap: 2.5, rowGap: 3, pb: 3 }}>
          {part.map((f) => (
            <FileCard key={f.key} file={f} selected={selected.has(f.key)} offline={offline.has(f.key)} sub={sub?.(f)}
              onClick={(e) => click(e, f)} onDoubleClick={() => open(f)} onContextMenu={(e) => openContext(e, f)} />
          ))}
        </Box>
      )} />
      </Glide>
    </Box>
  );
}

function SortHead({ k, label, align, width }: { k: SortKey; label: string; align?: "right"; width?: number | string }) {
  const { sort, sortDesc, set } = useSettings();
  const on = sort === k;
  return (
    <Box component="button" onClick={() => set(on ? { sortDesc: !sortDesc } : { sort: k, sortDesc: k === "date" || k === "size" })}
      sx={{ all: "unset", cursor: "pointer", width, flex: width ? undefined : 1, display: "flex", alignItems: "center", gap: 0.5, justifyContent: align === "right" ? "flex-end" : "flex-start", fontSize: 12.5, fontWeight: 600, color: on ? "text.primary" : "text.secondary", "&:hover": { color: "text.primary" } }}>
      {label}
      {on && (sortDesc ? <ArrowDownwardRounded sx={{ fontSize: 14 }} /> : <ArrowUpwardRounded sx={{ fontSize: 14 }} />)}
    </Box>
  );
}

function ListTable({ files, flat, trash, onClick, onOpen }: {
  files: CloudFile[]; flat?: boolean; trash?: boolean; onClick: (e: React.MouseEvent, f: CloudFile) => void; onOpen: (f: CloudFile) => void;
}) {
  const d = useDesk();
  const tight = useTight();
  const selected = useUI((s) => s.selected);
  const offline = useOffline((s) => s.keys);
  const uploading = useTransfers(useShallow((s) => s.transfers.filter((t) => t.kind === "upload" && t.status !== "done").map((t) => t.name)));
  return (
    <Box role="table" aria-label="Files" data-testid="file-table">
      <Box role="row" sx={{ display: "flex", alignItems: "center", gap: 2, px: 1.5, height: 34, borderBottom: 1, borderColor: d.line, position: "sticky", top: 0, bgcolor: d.main, zIndex: 2 }}>
        <SortHead k="name" label="Name" />
        {flat && !tight && <Box sx={{ width: 200, fontSize: 12.5, fontWeight: 600, color: "text.secondary" }}>Folder</Box>}
        <SortHead k="size" label="Size" align="right" width={tight ? 70 : 90} />
        <SortHead k="date" label={trash ? "Deleted" : "Uploaded"} width={tight ? 92 : 120} />
      </Box>
      <Glide items={files}>
      <Chunks items={files} guess={46} render={(part) => part.map((f) => {
        const on = selected.includes(f.key);
        return (
          <Box role="row" key={f.key} data-testid="file-row" data-key={f.key} aria-selected={on} {...(trash ? {} : fileDrag(f))} onClick={(e) => onClick(e, f)} onDoubleClick={() => onOpen(f)} onContextMenu={(e) => openContext(e, f)}
            sx={{ display: "flex", alignItems: "center", gap: 2, px: 1.5, height: 46, borderRadius: "9px", cursor: "default", userSelect: "none",
              bgcolor: on ? "action.selected" : "transparent", "&:hover": { bgcolor: on ? "action.selected" : "action.hover" } }}>
            <Box sx={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 1.5 }}>
              <MiniThumb file={f} />
              <Typography noWrap fontSize={14} fontWeight={550} sx={{ minWidth: 0 }}>{f.name}</Typography>
              {f.fav && <StarRounded sx={{ fontSize: 16, color: "#f5c04e", flexShrink: 0 }} aria-label="Remove from favorites" />}
              {offline.has(f.key) && <OfflinePinRounded sx={{ fontSize: 16, color: "primary.main", flexShrink: 0 }} aria-label="Available offline" data-testid="offline-badge" />}
              {f.missing.length > 0 && !uploading.includes(f.name) && <WarningAmberRounded sx={{ fontSize: 16, color: "warning.main", flexShrink: 0 }} aria-label="Parts missing" />}
              {f.category === "video" && !!f.media?.dur && <Typography fontSize={12} color="text.secondary" sx={{ flexShrink: 0 }}>{fmtTime(f.media.dur)}</Typography>}
            </Box>
            {flat && !tight && <Typography noWrap fontSize={13} color="text.secondary" sx={{ width: 200 }}>{f.vault ? "Private vault" : f.folder === "/" ? "All files" : f.folder.slice(1)}</Typography>}
            <Typography fontSize={13} color="text.secondary" sx={{ width: tight ? 70 : 90, flexShrink: 0, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{fmtSize(f.size)}</Typography>
            <Typography fontSize={13} color="text.secondary" noWrap sx={{ width: tight ? 92 : 120, flexShrink: 0 }}>{fmtDate(trash && f.trashed ? f.trashed : f.date)}</Typography>
          </Box>
        );
      })} />
      </Glide>
    </Box>
  );
}

export function Notices() {
  const update = useUpdates();
  const pending = useTransfers((s) => s.pending);
  return (
    <>
      <SyncAlert />
      {update.available && update.latest && update.dismissed !== update.latest.version && (
        <Alert severity="success" sx={{ mb: 2 }} data-testid="update-banner" onClose={() => dismissUpdate(update.latest!.version)}
          action={<><Button color="inherit" size="small" data-testid="banner-whats-new" onClick={() => showWhatsNew("update")}>What's new</Button><Button color="inherit" size="small" onClick={async () => { const m = await installUpdate(update.latest!); if (m) notify(m); }} disabled={update.progress !== null}>{updateLabel(update.progress)}</Button></>}>
          {updateTitle(update)}
        </Alert>
      )}
      {pending.length > 0 && (
        <Alert severity="info" icon={<RestoreRounded />} sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={() => go("transfers")}>Resume</Button>}>
          {pending.length} upload{pending.length > 1 ? "s" : ""} didn't finish
        </Alert>
      )}
    </>
  );
}

export function DeskBrowser() {
  const d = useDesk();
  const { folder, mode, query, clipboard, filters: sheetFilters } = useUI();
  const { parsed, searching, flat, list, groups, subfolders, folderCounts, photoWords, photoPool, textPool } = useBrowseData();
  const smartHits = useAnySmartHits();
  const view = useSettings((s) => s.deskView);
  const folderSizes = useLibrary((s) => s.files);
  // Size and main kind of each folder shown, in one pass over the files.
  const sizes = useMemo(() => {
    const out = new Map<string, { size: number; byCat: Map<string, number> }>(subfolders.map((p) => [p, { size: 0, byCat: new Map() }]));
    if (!out.size) return out;
    for (const f of folderSizes) {
      if (f.trashed) continue;
      for (let p = f.folder; p && p !== "/"; p = parentPath(p)) {
        const sum = out.get(p);
        if (!sum) continue;
        sum.size += f.size;
        sum.byCat.set(f.category, (sum.byCat.get(f.category) || 0) + f.size);
        break;
      }
    }
    return out;
  }, [folderSizes, subfolders]);
  useEffect(() => {
    setVisible(list);
    return () => setVisible([]);
  }, [list]);
  const chips = [
    ...parsed.parts.map((p) => ({ key: `p${p.start}`, label: p.label, del: () => setUI({ query: removePart(query, p) }) })),
    ...structuredChips(sheetFilters).map((c) => ({ key: `s${c.label}`, label: c.label, del: () => setUI({ filters: { ...sheetFilters, ...c.clear } }) })),
  ];
  const trash = mode === "trash";
  const firstLoad = useFirstLoad() && mode === "browse" && !searching;
  const empty = !list.length && !subfolders.length && !firstLoad;
  const failedEmpty = useSyncFailedEmpty();
  return (
    <Box onClick={clearSelection} sx={{ minHeight: "100%" }} data-testid="desk-browser">
      {chips.length > 0 && (
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 2 }} data-testid="active-filters">
          {chips.map((c) => <Chip key={c.key} label={c.label} color="primary" variant="outlined" onDelete={c.del} size="small" />)}
        </Box>
      )}
      {searching && mode === "browse" && !(smartHits && !list.length) && (
        <Typography fontSize={13.5} color="text.secondary" sx={{ mb: 2 }} data-testid="result-count">
          {list.length} result{list.length === 1 ? "" : "s"} · {fmtSize(list.reduce((s, f) => s + f.size, 0))}
        </Typography>
      )}
      {photoWords && <Box sx={{ mx: -1, mb: 1 }}><TextMatches words={photoWords} pool={textPool} /></Box>}
      {photoWords && <Box sx={{ mx: -1, mb: 2 }}><PhotoMatches words={photoWords} pool={photoPool} /></Box>}
      {clipboard && mode === "browse" && !flat && (
        <Alert severity="info" icon={clipboard.mode === "cut" ? <ContentCutRounded /> : <ContentCopyRounded />} sx={{ mb: 2 }}
          action={<><Button color="inherit" size="small" startIcon={<ContentPasteRounded />} onClick={() => actPaste(folder)}>Paste here</Button><IconButton color="inherit" size="small" onClick={() => setUI({ clipboard: null })} aria-label="Cancel"><CloseRounded /></IconButton></>}>
          {clipboard.keys.length} file{clipboard.keys.length > 1 ? "s" : ""} to {clipboard.mode === "cut" ? "move" : "copy"}
        </Alert>
      )}
      {trash && list.length > 0 && (
        <Alert severity="warning" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={actEmptyTrash}>Empty trash</Button>}>
          Select files to restore them or delete them forever. Right-click for options.
        </Alert>
      )}
      {mode === "duplicates" && groups.length > 0 && (
        <Typography fontSize={13.5} color="text.secondary" sx={{ mb: 2 }}>
          {groups.length} sets of duplicates · {fmtSize(groups.reduce((s, g) => s + g[0].size * (g.length - 1), 0))} could be freed
        </Typography>
      )}

      {subfolders.length > 0 && (
        <Box sx={{ mb: 3.5 }}>
          <Typography fontSize={13} fontWeight={600} color="text.secondary" sx={{ mb: 1.25 }}>Folders</Typography>
          <Box sx={{ display: "grid", gridTemplateColumns: GRID, [TIGHT]: { gridTemplateColumns: TIGHT_GRID }, gap: 2 }}>
            {subfolders.map((p) => {
              const sum = sizes.get(p);
              const main = sum ? ([...sum.byCat.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] as any) || null : null;
              return <FolderCard key={p} path={p} name={baseName(p)} count={folderCounts.get(p) || 0} size={sum?.size || 0} main={main} onOpen={() => openFolder(p)} onContextMenu={(e) => openFolderMenu(e, p)} />;
            })}
          </Box>
        </Box>
      )}
      {mode === "duplicates"
        ? groups.map((g, i) => (
            <Box key={i} sx={{ mb: 3, pb: 2.5, borderBottom: 1, borderColor: d.line }}>
              <Typography fontSize={13} fontWeight={600} color="text.secondary" sx={{ mb: 1.25 }}>{g.length} copies · {fmtSize(g[0].size)} each</Typography>
              <FileArea files={g} flat />
            </Box>
          ))
        : list.length > 0 && (
            <>
              {subfolders.length > 0 && <Typography fontSize={13} fontWeight={600} color="text.secondary" sx={{ mb: 1.25 }}>Files</Typography>}
              <FileArea files={list} flat={flat} trash={trash} sub={trash ? (f) => `${fmtSize(f.size)} · deleted ${fmtDate(f.trashed!)}` : undefined} />
            </>
          )}
      {firstLoad && (view === "list" ? <SkeletonRows n={10} size={32} /> : <SkeletonGrid n={12} cols={GRID} ratio="176/148" label gap={2.5} />)}
      {empty && (
        mode === "trash" ? <Empty icon={<DeleteSweepRounded />} title="Trash is empty" />
        : mode === "favorites" ? <Empty icon={<StarRounded />} title="No favorites yet" text="Right-click a file and choose Add to favorites." />
        : mode === "recent" ? <Empty icon={<HistoryRounded />} title="Nothing opened yet" />
        : mode === "duplicates" ? <Empty icon={<FolderCopyRounded />} title="No duplicates found" text="Files with the same checksum, or the same name and size, show up here." />
        : mode === "missing" ? <Empty icon={<WarningAmberRounded />} title="All files are complete" text="No split file is missing any parts." />
        : mode === "offline" ? <Empty icon={<OfflinePinRounded />} title="No offline files" text="Right-click a file and choose Keep offline to use it without internet." />
        : searching ? (smartHits ? null : <Empty icon={<SearchOffRounded />} title="No matches" text="Try fewer words or remove a filter." />)
        : failedEmpty ? <FailedEmpty />
        : <Empty icon={<FolderOpenRounded />} title="This folder is empty" text="Drop files here to upload them, or use New." />
      )}
    </Box>
  );
}
