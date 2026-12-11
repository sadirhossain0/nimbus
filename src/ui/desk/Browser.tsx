// Studio's pages: Home (folders + recent files) and the file browser (grid or list).
import { PhotoMatches } from "../PhotoMatches";
import { TextMatches } from "../TextMatches";
import { useAnySmartHits } from "../smartHits";
import {
  ArrowDownwardRounded, ArrowUpwardRounded, CloseRounded, ContentCopyRounded, ContentCutRounded, ContentPasteRounded,
  CreateNewFolderRounded, DeleteSweepRounded, FolderCopyRounded, FolderOpenRounded, HistoryRounded, OfflinePinRounded,
  RestoreRounded, SearchOffRounded, StarRounded, WarningAmberRounded,
} from "@mui/icons-material";
import { Alert, Box, Button, Chip, IconButton, Typography } from "@mui/material";
import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { allPositions, recentKeys } from "../../core/history";
import { createFolder, useLibrary } from "../../core/library";
import { baseName, joinPath, parentPath } from "../../core/meta";
import { useOffline } from "../../core/offline";
import { useSettings, type SortKey } from "../../core/settings";
import { useTransfers } from "../../core/transfers";
import { dismissUpdate, installUpdate, updateLabel, useUpdates } from "../../core/updates";
import { showWhatsNew } from "../../core/whatsNew";
import type { CloudFile } from "../../core/types";
import { actEmptyTrash, actPaste } from "../actions";
import { Empty, fmtDate, fmtSize, fmtTime } from "../common";
import { removePart } from "../../core/search";
import { structuredChips, useBrowseData } from "../Files";
import { busy, go, notify, openFolder, prompt, setUI, useUI } from "../store";
import { openFile } from "../viewers/open";
import { QUICK_SAVE, useLive, useTopFolders } from "./data";
import { FileCard, FolderCard, MiniThumb, useDesk } from "./parts";
import { clearSelection, coarse, openContext, selectClick, setVisible } from "./select";
import { openFolderMenu } from "./Details";
import { MemoriesRow } from "../Memories";
import { Chunks } from "../Chunks";

const GRID = "repeat(auto-fill, minmax(176px, 1fr))";

function relDay(ms: number) {
  const d = new Date(ms).toDateString();
  if (d === new Date().toDateString()) return "today";
  if (d === new Date(Date.now() - 86400000).toDateString()) return "yesterday";
  return "";
}

/** Files as cards or a table, with desktop selection. */
export function FileArea({ files, flat, trash, sub }: { files: CloudFile[]; flat?: boolean; trash?: boolean; sub?: (f: CloudFile) => string | undefined }) {
  const view = useSettings((s) => s.deskView);
  const selectedList = useUI((s) => s.selected);
  const selected = useMemo(() => new Set(selectedList), [selectedList]);
  const offline = useOffline((s) => s.keys);
  const open = (f: CloudFile) => (trash ? undefined : openFile(f, files));
  const click = (e: React.MouseEvent, f: CloudFile) => {
    e.stopPropagation();
    if (coarse() && !e.shiftKey && !e.metaKey && !e.ctrlKey && !trash) return open(f);
    selectClick(e, f, files);
  };
  if (view === "list") return <ListTable files={files} flat={flat} trash={trash} onClick={click} onOpen={open} />;
  return (
    <Box data-testid="file-grid">
      <Chunks items={files} guess={60} cols={(w) => Math.floor((w + 20) / 196)} render={(part) => (
        <Box sx={{ display: "grid", gridTemplateColumns: GRID, gap: 2.5, rowGap: 3, pb: 3 }}>
          {part.map((f) => (
            <FileCard key={f.key} file={f} selected={selected.has(f.key)} offline={offline.has(f.key)} sub={sub?.(f)}
              onClick={(e) => click(e, f)} onDoubleClick={() => open(f)} onContextMenu={(e) => openContext(e, f)} />
          ))}
        </Box>
      )} />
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
  const selected = useUI((s) => s.selected);
  const offline = useOffline((s) => s.keys);
  const uploading = useTransfers(useShallow((s) => s.transfers.filter((t) => t.kind === "upload" && t.status !== "done").map((t) => t.name)));
  return (
    <Box role="table" aria-label="Files" data-testid="file-table">
      <Box role="row" sx={{ display: "flex", alignItems: "center", gap: 2, px: 1.5, height: 34, borderBottom: 1, borderColor: d.line, position: "sticky", top: 0, bgcolor: d.main, zIndex: 2 }}>
        <SortHead k="name" label="Name" />
        {flat && <Box sx={{ width: 200, fontSize: 12.5, fontWeight: 600, color: "text.secondary" }}>Folder</Box>}
        <SortHead k="size" label="Size" align="right" width={90} />
        <SortHead k="date" label={trash ? "Deleted" : "Uploaded"} width={120} />
      </Box>
      <Chunks items={files} guess={46} render={(part) => part.map((f) => {
        const on = selected.includes(f.key);
        return (
          <Box role="row" key={f.key} data-testid="file-row" data-key={f.key} aria-selected={on} onClick={(e) => onClick(e, f)} onDoubleClick={() => onOpen(f)} onContextMenu={(e) => openContext(e, f)}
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
            {flat && <Typography noWrap fontSize={13} color="text.secondary" sx={{ width: 200 }}>{f.vault ? "Private vault" : f.folder === "/" ? "All files" : f.folder.slice(1)}</Typography>}
            <Typography fontSize={13} color="text.secondary" sx={{ width: 90, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{fmtSize(f.size)}</Typography>
            <Typography fontSize={13} color="text.secondary" sx={{ width: 120 }}>{fmtDate(trash && f.trashed ? f.trashed : f.date)}</Typography>
          </Box>
        );
      })} />
    </Box>
  );
}

function Section({ title, aside, action, children }: { title: string; aside?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Box component="section" sx={{ mb: 4 }}>
      <Box sx={{ display: "flex", alignItems: "baseline", gap: 1, mb: 1.75 }}>
        <Typography fontSize={15} fontWeight={700}>{title}</Typography>
        {aside && <Typography fontSize={13.5} color="text.secondary">· {aside}</Typography>}
        <Box sx={{ flex: 1 }} />
        {action}
      </Box>
      {children}
    </Box>
  );
}

export function Notices() {
  const update = useUpdates();
  const pending = useTransfers((s) => s.pending);
  const error = useLibrary((s) => s.error);
  return (
    <>
      {error && <Alert severity="warning" sx={{ mb: 2 }}>{error}</Alert>}
      {update.available && update.latest && update.dismissed !== update.latest.version && (
        <Alert severity="success" sx={{ mb: 2 }} data-testid="update-banner" onClose={() => dismissUpdate(update.latest!.version)}
          action={<><Button color="inherit" size="small" data-testid="banner-whats-new" onClick={() => showWhatsNew("update")}>What's new</Button><Button color="inherit" size="small" onClick={async () => { const m = await installUpdate(update.latest!); if (m) notify(m); }} disabled={update.progress !== null}>{updateLabel(update.progress)}</Button></>}>
          Nimbus {update.latest.version} is available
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

async function newFolderIn(folder: string) {
  const name = await prompt("New folder", "Folder name", "", { ok: "Create" });
  if (name?.trim()) await busy("Creating folder…", () => createFolder(joinPath(folder, name.replace(/\//g, "-"))));
}

export function StudioHome() {
  const live = useLive();
  const syncing = useLibrary((s) => s.syncing);
  const folders = useTopFolders();
  const quick = live.filter((f) => f.folder === QUICK_SAVE).length;
  const recent = useMemo(() => {
    // What you were watching or opened first, then the newest uploads.
    const byKey = new Map(live.map((f) => [f.key, f]));
    const seen = new Set<string>();
    const out: CloudFile[] = [];
    const add = (f?: CloudFile) => f && !seen.has(f.key) && out.length < 15 && (seen.add(f.key), out.push(f));
    for (const [k] of Object.entries(allPositions()).sort((a, b) => b[1].at - a[1].at).slice(0, 3)) add(byKey.get(k));
    for (const k of recentKeys().slice(0, 3)) add(byKey.get(k));
    for (const f of live) add(f);
    return out;
  }, [live]);
  useEffect(() => {
    setVisible(recent);
    return () => setVisible([]);
  }, [recent]);
  const positions = allPositions();
  const newest = recent.find((f) => !positions[f.key]);
  const day = newest ? relDay(newest.date) : "";
  return (
    <Box onClick={clearSelection} sx={{ minHeight: "100%" }}>
      <MemoriesRow />
      <Section title="Folders" action={<Button size="small" startIcon={<CreateNewFolderRounded />} onClick={(e) => { e.stopPropagation(); newFolderIn("/"); }} sx={{ color: "text.secondary" }}>New folder</Button>}>
        {folders.length || quick ? (
          <Box sx={{ display: "grid", gridTemplateColumns: GRID, gap: 2 }}>
            {folders.map((f) => <FolderCard key={f.path} path={f.path} name={baseName(f.path)} count={f.count} size={f.size} main={f.main} onOpen={() => openFolder(f.path)} onContextMenu={(e) => openFolderMenu(e, f.path)} />)}
            {quick > 0 && <FolderCard path={QUICK_SAVE} name="Quick Save" count={quick} main={null} quick onOpen={() => openFolder(QUICK_SAVE)} onContextMenu={(e) => openFolderMenu(e, QUICK_SAVE)} />}
          </Box>
        ) : (
          <Box sx={{ p: 3, borderRadius: "14px", border: 1, borderStyle: "dashed", borderColor: "divider", textAlign: "center" }}>
            <Typography color="text.secondary" sx={{ mb: 1.5 }}>Folders keep your cloud tidy.</Typography>
            <Button variant="outlined" startIcon={<CreateNewFolderRounded />} onClick={() => newFolderIn("/")}>Create a folder</Button>
          </Box>
        )}
      </Section>
      <Section title="Recent" aside={day || undefined} action={<Button size="small" onClick={() => openFolder("/")} sx={{ color: "text.secondary" }}>All files</Button>}>
        {recent.length ? (
          <FileArea files={recent} flat sub={(f) => (positions[f.key] ? `Continue · ${fmtTime(positions[f.key].d - positions[f.key].t)} left` : undefined)} />
        ) : !syncing ? (
          <Empty icon={<FolderOpenRounded />} title="No files yet" text="Drop files anywhere in this window, or use New → Upload files." />
        ) : null}
      </Section>
    </Box>
  );
}

export function DeskBrowser() {
  const d = useDesk();
  const { folder, mode, query, clipboard, filters: sheetFilters } = useUI();
  const { parsed, searching, flat, list, groups, subfolders, folderCounts, photoWords, photoPool, textPool } = useBrowseData();
  const smartHits = useAnySmartHits();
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
  const empty = !list.length && !subfolders.length;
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
          <Box sx={{ display: "grid", gridTemplateColumns: GRID, gap: 2 }}>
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
      {empty && (
        mode === "trash" ? <Empty icon={<DeleteSweepRounded />} title="Trash is empty" />
        : mode === "favorites" ? <Empty icon={<StarRounded />} title="No favorites yet" text="Right-click a file and choose Add to favorites." />
        : mode === "recent" ? <Empty icon={<HistoryRounded />} title="Nothing opened yet" />
        : mode === "duplicates" ? <Empty icon={<FolderCopyRounded />} title="No duplicates found" text="Files with the same checksum, or the same name and size, show up here." />
        : mode === "missing" ? <Empty icon={<WarningAmberRounded />} title="All files are complete" text="No split file is missing any parts." />
        : mode === "offline" ? <Empty icon={<OfflinePinRounded />} title="No offline files" text="Right-click a file and choose Keep offline to use it without internet." />
        : searching ? (smartHits ? null : <Empty icon={<SearchOffRounded />} title="No matches" text="Try fewer words or remove a filter." />)
        : <Empty icon={<FolderOpenRounded />} title="This folder is empty" text="Drop files here to upload them, or use New." />
      )}
    </Box>
  );
}
