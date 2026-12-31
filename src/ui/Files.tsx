import { WorkspacesRounded } from "@mui/icons-material";
import { haptic } from "../core/haptics";
import { spacesAvailable } from "../core/spaces";
import {
  ArchiveRounded, ArrowBackRounded, CloseRounded, ContentCopyRounded, ContentCutRounded, ContentPasteRounded,
  CreateNewFolderRounded, DeleteForeverRounded, DeleteRounded, DownloadRounded, DriveFileMoveRounded, FolderCopyRounded,
  GridViewRounded, HistoryRounded, MoreVertRounded, RestoreFromTrashRounded, SearchRounded, SelectAllRounded, SortRounded,
  StarRounded, ViewListRounded, WarningAmberRounded, StarBorderRounded, SearchOffRounded, FolderOpenRounded, DeleteSweepRounded,
  TuneRounded, LocalOfferRounded, NorthWestRounded, FolderRounded, InsightsRounded, OfflinePinRounded, ShieldRounded, SendRounded, EditRounded,
} from "@mui/icons-material";
import {
  Alert, Badge, Box, Breadcrumbs, Button, Chip, Divider, IconButton, InputBase, Link, List, ListItemButton, ListItemIcon,
  ListItemText, ListSubheader, Menu, MenuItem, Paper, Typography,
} from "@mui/material";
import { Glide } from "./Glide";
import { Chunks } from "./Chunks";
import { useMemo, useRef, useState } from "react";
import { addRecentSearch, clearRecentSearches, recentKeys, recentSearches } from "../core/history";
import { createFolder, useLibrary } from "../core/library";
import { baseName, joinPath, normPath, parentPath } from "../core/meta";
import { useOffline } from "../core/offline";
import { Vault } from "./Vault";
import { emptyFilters, hasFilters, matches, mergeFilters, parseQuery, removePart, type Filters } from "../core/search";
import { useSettings, type SortKey } from "../core/settings";
import type { CloudFile } from "../core/types";
import { actAddToSpace,
  actClipboard, actCopy, actDelete, actDeleteFolder, actDeleteForever, actDownload, actEmptyTrash, actFavorite,
  actFavoriteMany, actKeepOffline, actMove, actPaste, actRemoveOffline, actRenameFolder, actRestore, actZip,
} from "./actions";
import { CATEGORIES, Empty, SkeletonGrid, SkeletonRows, SyncAlert, useFirstLoad, useSyncFailedEmpty, FailedEmpty, FileRow, FileThumb, FileTile, FolderRow, fileSecondary, fmtDate, fmtSize } from "./common";
import { PhotoMatches } from "./PhotoMatches";
import { TextMatches } from "./TextMatches";
import { useAnySmartHits } from "./smartHits";
import { FilterSheet } from "./FilterSheet";
import { HitGroup, clearActive, suggestionKeys, useFinderHits } from "./finder";
import { busy, go, openFolder, prompt, setUI, useUI, type FilesMode } from "./store";
import { openFile } from "./viewers/open";

export const MODE_TITLES: Record<FilesMode, string> = {
  browse: "Files", favorites: "Favorites", recent: "Recent files", trash: "Trash", duplicates: "Duplicate finder",
  missing: "Missing parts", offline: "Offline files", vault: "Private vault",
};
const EXAMPLES = ["videos this week", "pdf from last month", "over 1 GB", "photos from 2025", "starred"];


/**
 * Duplicate finder: every copy but one in a set, ready to send to Trash. Kept: a complete one (no
 * missing parts), the one you starred, tagged or wrote a note on, else the oldest (the original).
 */
export function extraCopies(group: CloudFile[]): CloudFile[] {
  const marked = (f: CloudFile) => (f.missing.length ? 0 : 8) + (f.fav ? 4 : 0) + (f.tags.length ? 2 : 0) + (f.note ? 1 : 0);
  const keep = [...group].sort((a, b) => marked(b) - marked(a) || a.date - b.date || a.key.localeCompare(b.key))[0];
  return group.filter((f) => f !== keep);
}

export function sortFiles(list: CloudFile[], key: SortKey, desc: boolean) {
  const cmp: Record<SortKey, (a: CloudFile, b: CloudFile) => number> = {
    date: (a, b) => a.date - b.date,
    name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
    size: (a, b) => a.size - b.size,
    type: (a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name),
  };
  const s = [...list].sort(cmp[key]);
  return desc ? s.reverse() : s;
}

/** Chips for the filter-sheet filters, each removable. */
export function structuredChips(f: Filters): { label: string; clear: Partial<Filters> }[] {
  const out: { label: string; clear: Partial<Filters> }[] = [];
  if (f.timeLabel || f.from !== undefined || f.to !== undefined) out.push({ label: f.timeLabel || "Date range", clear: { from: undefined, to: undefined, timeLabel: undefined } });
  if (f.minSize !== undefined) out.push({ label: `Over ${fmtSize(f.minSize)}`, clear: { minSize: undefined } });
  if (f.maxSize !== undefined) out.push({ label: `Under ${fmtSize(f.maxSize)}`, clear: { maxSize: undefined } });
  for (const e of f.exts) out.push({ label: `.${e.toUpperCase()} only`, clear: { exts: f.exts.filter((x) => x !== e) } });
  for (const t of f.tags) out.push({ label: `#${t}`, clear: { tags: f.tags.filter((x) => x !== t) } });
  if (f.fav) out.push({ label: "Starred", clear: { fav: undefined } });
  if (f.offline) out.push({ label: "Offline", clear: { offline: undefined } });
  return out;
}

/** Live suggestions under the search box. */
export function Suggestions({ query, live, folders, onPick }: { query: string; live: CloudFile[]; folders: string[]; onPick: (q: string | null) => void }) {
  const parsed = parseQuery(query);
  const recent = recentSearches();
  const q = query.trim().toLowerCase();
  const allTags = useMemo(() => [...new Set(live.flatMap((f) => f.tags))].sort(), [live]);
  const finder = useFinderHits(query);

  if (!q) {
    return (
      <Box data-testid="suggestions">
        {recent.length > 0 && (
          <List dense subheader={<ListSubheader sx={{ display: "flex", justifyContent: "space-between", bgcolor: "transparent" }}>Recent searches<Link component="button" onClick={() => { clearRecentSearches(); onPick(query); }}>Clear</Link></ListSubheader>}>
            {recent.slice(0, 6).map((r) => (
              <ListItemButton key={r} onClick={() => onPick(r)}>
                <ListItemIcon sx={{ minWidth: 36 }}><HistoryRounded fontSize="small" /></ListItemIcon>
                <ListItemText primary={r} />
                <NorthWestRounded fontSize="small" color="disabled" />
              </ListItemButton>
            ))}
          </List>
        )}
        <Box sx={{ px: 2, py: 1.5 }}>
          <Typography variant="caption" color="text.secondary">Try</Typography>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 0.75 }}>
            {[...EXAMPLES, ...allTags.slice(0, 3).map((t) => `#${t}`)].map((e) => <Chip key={e} label={e} size="small" variant="outlined" onClick={() => onPick(e)} />)}
          </Box>
        </Box>
      </Box>
    );
  }

  const words = parsed.words;
  const folderHits = words.length ? folders.filter((p) => p !== "/" && words.every((w) => p.toLowerCase().includes(w))).slice(0, 3) : [];
  const fileHits = live.filter((f) => matches(f, parsed.filters, words)).slice(0, 5);
  const last = q.split(/\s+/).pop() || "";
  const tagHits = allTags.filter((t) => t.startsWith(last.replace(/^#/, "")) && last.length > 0 && (last.startsWith("#") || last.length > 1)).slice(0, 4);
  const recentHits = recent.filter((r) => r.toLowerCase().includes(q) && r.toLowerCase() !== q).slice(0, 3);
  // Leaving search for a setting, an action or a chat.
  const done = () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    setUI({ query: "", searchOpen: false });
  };
  const others = finder.actions.length + finder.settings.length + finder.chats.length;
  return (
    <List dense data-testid="suggestions" sx={{ "& [data-active=true]": { bgcolor: "action.selected" } }}>
      {parsed.parts.length > 0 && (
        <ListItemButton data-sugg onClick={() => onPick(null)} data-testid="suggest-search">
          <ListItemIcon sx={{ minWidth: 36 }}><SearchRounded fontSize="small" /></ListItemIcon>
          <ListItemText primary={[...parsed.parts.map((p) => p.label), ...(words.length ? [`“${words.join(" ")}”`] : [])].join(" · ")} secondary="Show results" />
        </ListItemButton>
      )}
      <HitGroup title="Actions" hits={finder.actions} onRun={done} />
      <HitGroup title="Settings" hits={finder.settings} onRun={done} />
      {others > 0 && (tagHits.length > 0 || folderHits.length > 0 || fileHits.length > 0) && <ListSubheader sx={{ bgcolor: "transparent", lineHeight: "30px", fontSize: 12 }}>Files</ListSubheader>}
      {tagHits.map((t) => (
        <ListItemButton data-sugg key={t} onClick={() => onPick(query.trim().split(/\s+/).slice(0, -1).concat(`#${t}`).join(" ") + " ")}>
          <ListItemIcon sx={{ minWidth: 36 }}><LocalOfferRounded fontSize="small" /></ListItemIcon>
          <ListItemText primary={`#${t}`} secondary="Tag" />
        </ListItemButton>
      ))}
      {folderHits.map((p) => (
        <ListItemButton data-sugg key={p} onClick={() => { addRecentSearch(query); openFolder(p); }}>
          <ListItemIcon sx={{ minWidth: 36 }}><FolderRounded fontSize="small" color="primary" /></ListItemIcon>
          <ListItemText primary={baseName(p)} secondary={p} />
        </ListItemButton>
      ))}
      {fileHits.map((f) => (
        <ListItemButton data-sugg key={f.key} onClick={() => { addRecentSearch(query); onPick(null); openFile(f); }} data-testid="suggest-file">
          <ListItemIcon sx={{ minWidth: 44 }}><FileThumb file={f} size={32} radius={8} /></ListItemIcon>
          <ListItemText primary={f.name} secondary={fileSecondary(f, true)} primaryTypographyProps={{ noWrap: true }} secondaryTypographyProps={{ noWrap: true }} />
        </ListItemButton>
      ))}
      <HitGroup title="Telegram chats" hits={finder.chats} onRun={done} />
      {recentHits.map((r) => (
        <ListItemButton data-sugg key={r} onClick={() => onPick(r)}>
          <ListItemIcon sx={{ minWidth: 36 }}><HistoryRounded fontSize="small" /></ListItemIcon>
          <ListItemText primary={r} />
        </ListItemButton>
      ))}
      {!parsed.parts.length && !tagHits.length && !folderHits.length && !fileHits.length && !recentHits.length && !others && (
        <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 1.5 }}>No matches yet. Try “videos last week” or “over 1 GB”.</Typography>
      )}
    </List>
  );
}

export function Files() {
  const mode = useUI((s) => s.mode);
  return mode === "vault" ? <Vault /> : <FileBrowser />;
}

/** What the Files screen shows for the current place, search and filters (shared with the desktop layouts). */
export function useBrowseData() {
  const { folder, category, mode, query, filters: sheetFilters } = useUI();
  const files = useLibrary((s) => s.files);
  const folders = useLibrary((s) => s.folders);
  const offlineKeys = useOffline((s) => s.keys);
  const { sort, sortDesc } = useSettings();

  const live = useMemo(() => files.filter((f) => !f.trashed).map((f) => (offlineKeys.has(f.key) ? { ...f, offline: true } : f)), [files, offlineKeys]);
  const parsed = useMemo(() => parseQuery(query), [query]);
  const filters = useMemo(() => {
    const m = mergeFilters(sheetFilters, parsed.filters);
    if (category !== "all" && !m.cats.includes(category)) m.cats = [...m.cats, category];
    return m;
  }, [sheetFilters, parsed, category]);
  const searching = !!parsed.words.length || hasFilters(filters);
  const flat = mode !== "browse" || searching;

  const { list, groups, subfolders } = useMemo(() => {
    let list: CloudFile[] = [];
    let groups: CloudFile[][] = [];
    let subfolders: string[] = [];
    if (mode === "browse") list = flat ? live : live.filter((f) => f.folder === folder);
    if (mode === "favorites") list = live.filter((f) => f.fav);
    if (mode === "recent") list = recentKeys().map((k) => live.find((f) => f.key === k)).filter(Boolean) as CloudFile[];
    if (mode === "trash") list = files.filter((f) => f.trashed).sort((a, b) => (b.trashed || 0) - (a.trashed || 0));
    if (mode === "missing") list = live.filter((f) => f.missing.length);
    if (mode === "offline") list = live.filter((f) => offlineKeys.has(f.key));
    if (mode !== "duplicates") list = list.filter((f) => matches(f, filters, parsed.words));
    if (mode !== "recent" && mode !== "trash") list = sortFiles(list, sort, sortDesc);
    if (mode === "browse" && !flat) subfolders = folders.filter((p) => p !== folder && parentPath(p) === folder);
    if (mode === "duplicates") {
      const by = new Map<string, CloudFile[]>();
      for (const f of live) {
        const k = f.hash ? `h:${f.hash}` : `n:${f.name.toLowerCase()}|${f.size}`;
        by.set(k, [...(by.get(k) || []), f]);
      }
      groups = [...by.values()].filter((g) => g.length > 1).sort((a, b) => b[0].size * b.length - a[0].size * a.length);
      list = groups.flat();
    }
    return { list, groups, subfolders };
  }, [files, live, folders, mode, folder, filters, parsed, sort, sortDesc, flat, offlineKeys]);

  // Photos that show the search words (photo search by content), found among those the filters allow.
  const photoWords = mode === "browse" ? parsed.words.join(" ") : "";
  const photoPool = useMemo(() => (photoWords ? live.filter((f) => f.category === "photo" && matches(f, filters, [])) : []), [photoWords, live, filters]);

  const folderCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of live) m.set(f.folder, (m.get(f.folder) || 0) + 1);
    for (const p of folders) if (p !== "/") m.set(parentPath(p), (m.get(parentPath(p)) || 0) + 1);
    return m;
  }, [live, folders]);
  // files with the words written in them, apart from those already found by name
  const textPool = useMemo(() => {
    if (!photoWords) return [];
    const shown = new Set(list.map((f) => f.key));
    return live.filter((f) => !shown.has(f.key) && matches(f, filters, []));
  }, [photoWords, live, filters, list]);
  return { live, parsed, filters, searching, flat, list, groups, subfolders, folderCounts, offlineKeys, folders, files, photoWords, photoPool, textPool };
}

function FileBrowser() {
  const { folder, category, mode, query, searchOpen, selected, clipboard, filters: sheetFilters } = useUI();
  const { view, sort, sortDesc, set } = useSettings();
  const [sortEl, setSortEl] = useState<HTMLElement | null>(null);
  const [moreEl, setMoreEl] = useState<HTMLElement | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ el: HTMLElement; path: string } | null>(null);
  const [copyEl, setCopyEl] = useState<HTMLElement | null>(null);
  const [focused, setFocused] = useState(false);
  const [sheet, setSheet] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const sugg = useRef<HTMLDivElement>(null);
  const { live, parsed, searching, flat, list, groups, subfolders, folderCounts, offlineKeys, folders, photoWords, photoPool, textPool } = useBrowseData();
  const smartHits = useAnySmartHits();
  const firstLoad = useFirstLoad() && mode === "browse" && !searching;
  const failedEmpty = useSyncFailedEmpty();

  const selecting = selected.length > 0;
  const selFiles = list.filter((f) => selected.includes(f.key));
  const toggleSel = (f: CloudFile) => setUI({ selected: selected.includes(f.key) ? selected.filter((k) => k !== f.key) : [...selected, f.key] });
  const open = (f: CloudFile) => {
    if (selecting || mode === "trash") { haptic(); return toggleSel(f); }
    if (query.trim()) addRecentSearch(query);
    openFile(f, list);
  };
  const back = () => {
    if (searchOpen || query || hasFilters(sheetFilters)) return setUI({ searchOpen: false, query: "", filters: emptyFilters() });
    if (category !== "all") return setUI({ category: "all" });
    if (mode !== "browse") return setUI({ mode: "browse" });
    if (folder !== "/") return setUI({ folder: parentPath(folder) });
    go("home");
  };
  const pick = (q: string | null) => {
    if (q === null) {
      addRecentSearch(query);
      input.current?.blur();
      return;
    }
    setUI({ query: q });
    input.current?.focus();
  };
  const title = mode === "browse" ? (category !== "all" ? CATEGORIES.find((c) => c.key === category)!.label : folder === "/" ? "Files" : baseName(folder)) : MODE_TITLES[mode];
  const crumbs = normPath(folder).split("/").filter(Boolean);
  const sheetCount = structuredChips(sheetFilters).length;
  const newFolder = async () => {
    const name = await prompt("New folder", "Folder name", "", { ok: "Create" });
    if (name?.trim()) await busy("Creating folder…", () => createFolder(joinPath(folder, name.replace(/\//g, "-"))));
  };

  const header = selecting ? (
    <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minHeight: 56 }} data-testid="selection-bar">
      <IconButton onClick={() => setUI({ selected: [] })} aria-label="Clear selection"><CloseRounded /></IconButton>
      <Typography fontWeight={700} sx={{ flex: 1 }}>{selected.length} selected</Typography>
      <IconButton onClick={() => setUI({ selected: list.map((f) => f.key) })} aria-label="Select all"><SelectAllRounded /></IconButton>
      {mode === "trash" ? (
        <>
          <IconButton onClick={() => actRestore(selFiles)} aria-label="Restore"><RestoreFromTrashRounded /></IconButton>
          <IconButton onClick={() => actDeleteForever(selFiles)} aria-label="Delete forever" color="error"><DeleteForeverRounded /></IconButton>
        </>
      ) : (
        <>
          <IconButton onClick={() => actFavoriteMany(selFiles)} aria-label="Favorite"><StarBorderRounded /></IconButton>
          <IconButton onClick={() => setUI({ tagTarget: selFiles })} aria-label="Add tags"><LocalOfferRounded /></IconButton>
          <IconButton onClick={() => actMove(selFiles)} aria-label="Move"><DriveFileMoveRounded /></IconButton>
          <IconButton onClick={(e) => setCopyEl(e.currentTarget)} aria-label="Copy or cut"><ContentCopyRounded /></IconButton>
          <IconButton onClick={() => actDownload(selFiles)} aria-label="Download"><DownloadRounded /></IconButton>
          {spacesAvailable() && <IconButton onClick={() => actAddToSpace(selFiles)} aria-label="Add to a shared space" data-testid="sel-to-space"><WorkspacesRounded /></IconButton>}
          <IconButton onClick={() => actDelete(selFiles)} aria-label="Delete"><DeleteRounded /></IconButton>
        </>
      )}
    </Box>
  ) : (
    <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minHeight: 56 }}>
      {(mode !== "browse" || folder !== "/" || category !== "all" || searchOpen) && <IconButton onClick={back} aria-label="Back"><ArrowBackRounded /></IconButton>}
      {searchOpen ? (
        <InputBase inputRef={input} autoFocus fullWidth placeholder="Search files, settings, chats…" value={query}
          onChange={(e) => { clearActive(sugg.current); setUI({ query: e.target.value }); }} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onKeyDown={(e) => { if (!suggestionKeys(e, sugg.current) && e.key === "Enter") pick(null); }}
          sx={{ flex: 1, px: 1, fontSize: 17 }} inputProps={{ "aria-label": "Search", "data-testid": "search-input", enterKeyHint: "search" }} />
      ) : (
        <Typography variant="h6" noWrap sx={{ flex: 1, pl: mode !== "browse" || folder !== "/" || category !== "all" ? 0 : 1 }}>{title}</Typography>
      )}
      {!searchOpen && <IconButton onClick={() => setUI({ searchOpen: true })} aria-label="Search"><SearchRounded /></IconButton>}
      {searchOpen && query && <IconButton onClick={() => { setUI({ query: "" }); input.current?.focus(); }} aria-label="Clear search"><CloseRounded /></IconButton>}
      <IconButton onClick={() => setSheet(true)} aria-label="Filters" data-testid="filters-button">
        <Badge color="primary" badgeContent={sheetCount}><TuneRounded /></Badge>
      </IconButton>
      {!searchOpen && <IconButton onClick={() => set({ view: view === "list" ? "grid" : "list" })} aria-label="Toggle grid">{view === "list" ? <GridViewRounded /> : <ViewListRounded />}</IconButton>}
      <IconButton onClick={(e) => setSortEl(e.currentTarget)} aria-label="Sort"><SortRounded /></IconButton>
      {!searchOpen && <IconButton onClick={(e) => setMoreEl(e.currentTarget)} aria-label="More"><MoreVertRounded /></IconButton>}
    </Box>
  );

  const renderFile = (f: CloudFile) => {
    const props = {
      file: f, onOpen: () => open(f), onMore: mode === "trash" ? undefined : () => setUI({ sheet: f }),
      selecting: selecting || mode === "trash", selected: selected.includes(f.key), onLongPress: () => toggleSel(f),
      onStar: mode === "trash" ? undefined : () => actFavorite(f),
      secondary: mode === "trash" ? `${fmtSize(f.size)} · deleted ${fmtDate(f.trashed!)}` : flat ? fileSecondary(f, true) : undefined,
    };
    return view === "grid" ? <FileTile key={f.key} {...props} /> : <FileRow key={f.key} {...props} />;
  };
  const container = (items: CloudFile[]) =>
    <Glide items={items}>{view === "grid" ? (
      <Box sx={{ px: 0.5 }}>
        <Chunks items={items} guess={70} cols={(w) => Math.floor((w + 10) / 150)} render={(part) => (
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 1.25, pb: 1.25 }}>{part.map(renderFile)}</Box>
        )} />
      </Box>
    ) : (
      <Chunks items={items} guess={72} render={(part) => <List disablePadding>{part.map(renderFile)}</List>} />
    )}</Glide>;
  const activeChips = [
    ...parsed.parts.map((p) => ({ key: `p${p.start}`, label: p.label, del: () => setUI({ query: removePart(query, p) }) })),
    ...structuredChips(sheetFilters).map((c) => ({ key: `s${c.label}`, label: c.label, del: () => setUI({ filters: { ...sheetFilters, ...c.clear } }) })),
  ];

  return (
    <Box sx={{ pb: 21, maxWidth: 900, mx: "auto" }}>
      <Box sx={{ position: "sticky", top: 0, zIndex: 10, bgcolor: "background.default", px: 1, pt: "max(4px, env(safe-area-inset-top))" }}>
        {header}
        {searchOpen && focused && (
          <Paper ref={sugg} elevation={8} onMouseDown={(e) => e.preventDefault()} sx={{ position: "absolute", left: 8, right: 8, top: "100%", mt: -1, maxHeight: "60vh", overflow: "auto", zIndex: 20, borderRadius: 4 }}>
            <Suggestions query={query} live={live} folders={folders} onPick={pick} />
          </Paper>
        )}
        {activeChips.length > 0 && (
          <Box sx={{ display: "flex", gap: 1, overflowX: "auto", pb: 1, px: 0.5 }} data-testid="active-filters">
            {activeChips.map((c) => <Chip key={c.key} label={c.label} color="primary" variant="outlined" onDelete={c.del} size="small" />)}
          </Box>
        )}
        {mode !== "duplicates" && (
          <Box sx={{ display: "flex", gap: 1, overflowX: "auto", pb: 1, px: 0.5, "&::-webkit-scrollbar": { display: "none" } }}>
            <Chip label="All" color={category === "all" ? "primary" : "default"} variant={category === "all" ? "filled" : "outlined"} onClick={() => setUI({ category: "all" })} />
            {CATEGORIES.map((c) => (
              <Chip key={c.key} label={c.label} color={category === c.key ? "primary" : "default"} variant={category === c.key ? "filled" : "outlined"} onClick={() => setUI({ category: c.key })} />
            ))}
          </Box>
        )}
      </Box>
      <Box sx={{ px: 1 }}>
        {searching && mode === "browse" && !(smartHits && !list.length) && (
          <Typography variant="body2" color="text.secondary" sx={{ px: 1.5, pb: 1 }} data-testid="result-count">
            {list.length} result{list.length === 1 ? "" : "s"} · {fmtSize(list.reduce((s, f) => s + f.size, 0))}
          </Typography>
        )}
        {photoWords && <TextMatches words={photoWords} pool={textPool} />}
        {photoWords && <PhotoMatches words={photoWords} pool={photoPool} />}
        {mode === "browse" && !flat && crumbs.length > 0 && (
          <Breadcrumbs sx={{ px: 1.5, pb: 1 }} maxItems={4}>
            <Link component="button" underline="hover" onClick={() => setUI({ folder: "/" })}>Home</Link>
            {crumbs.map((c, i) => {
              const path = "/" + crumbs.slice(0, i + 1).join("/");
              return i === crumbs.length - 1 ? <Typography key={path} color="text.primary">{c}</Typography> : <Link key={path} component="button" underline="hover" onClick={() => setUI({ folder: path })}>{c}</Link>;
            })}
          </Breadcrumbs>
        )}
        {clipboard && mode === "browse" && !flat && (
          <Alert severity="info" icon={clipboard.mode === "cut" ? <ContentCutRounded /> : <ContentCopyRounded />} sx={{ mb: 1, mx: 0.5 }}
            action={<><Button color="inherit" startIcon={<ContentPasteRounded />} onClick={() => actPaste(folder)}>Paste here</Button><IconButton color="inherit" size="small" onClick={() => setUI({ clipboard: null })} aria-label="Cancel"><CloseRounded /></IconButton></>}>
            {clipboard.keys.length} file{clipboard.keys.length > 1 ? "s" : ""} to {clipboard.mode === "cut" ? "move" : "copy"}
          </Alert>
        )}
        {mode === "trash" && list.length > 0 && (
          <Alert severity="warning" sx={{ mb: 1, mx: 0.5 }} action={<Button color="inherit" onClick={actEmptyTrash}>Empty</Button>}>
            Tap files to select, then restore or delete them forever.
          </Alert>
        )}
        {mode === "duplicates" && groups.length > 0 && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap", px: 1.5, pb: 1 }}>
            <Typography variant="body2" color="text.secondary" sx={{ flex: 1, minWidth: 200 }}>
              {groups.length} sets of duplicates · {fmtSize(groups.reduce((s, g) => s + g[0].size * (g.length - 1), 0))} could be freed
            </Typography>
            <Button size="small" variant="outlined" data-testid="select-extra-copies" onClick={() => setUI({ selected: groups.flatMap(extraCopies).map((f) => f.key) })}>
              Select extra copies
            </Button>
          </Box>
        )}

        {mode === "browse" && <SyncAlert sx={{ mx: 1.5, mb: 1.5 }} />}
        {subfolders.length > 0 && (
          <List disablePadding>
            {subfolders.map((p) => <FolderRow key={p} path={p} count={folderCounts.get(p) || 0} onOpen={() => setUI({ folder: p, selected: [] })} onMore={(el) => setFolderMenu({ el, path: p })} />)}
          </List>
        )}
        {mode === "duplicates"
          ? groups.map((g, i) => (
              <Box key={i} sx={{ mb: 1 }}>
                <Typography variant="overline" sx={{ px: 1.5 }} color="text.secondary">{g.length} copies · {fmtSize(g[0].size)} each</Typography>
                {container(g)}
                <Divider sx={{ mt: 1 }} />
              </Box>
            ))
          : list.length > 0 && container(list)}

        {firstLoad && (view === "grid" ? <Box sx={{ px: 1.5, py: 1 }}><SkeletonGrid n={8} cols="repeat(auto-fill, minmax(140px, 1fr))" label gap={1.25} radius={16} /></Box> : <SkeletonRows />)}
        {!list.length && !subfolders.length && !firstLoad && (
          mode === "trash" ? <Empty icon={<DeleteSweepRounded />} title="Trash is empty" />
          : mode === "favorites" ? <Empty icon={<StarRounded />} title="No favorites yet" text="Tap the star next to a file to add it here." />
          : mode === "recent" ? <Empty icon={<HistoryRounded />} title="Nothing opened yet" />
          : mode === "duplicates" ? <Empty icon={<FolderCopyRounded />} title="No duplicates found" text="Files with the same checksum, or the same name and size, show up here." />
          : mode === "missing" ? <Empty icon={<WarningAmberRounded />} title="All files are complete" text="No split file is missing any parts." />
          : mode === "offline" ? <Empty icon={<OfflinePinRounded />} title="No offline files" text="Open a file's menu and choose “Keep offline” to use it without internet." />
          : searching ? (smartHits ? null : <Empty icon={<SearchOffRounded />} title="No matches" text="Try fewer words or remove a filter." />)
          : failedEmpty ? <FailedEmpty />
          : <Empty icon={<FolderOpenRounded />} title="This folder is empty" text="Upload files or create a folder." action={<Button variant="contained" onClick={() => setUI({ uploadMenu: true })}>Upload</Button>} />
        )}
      </Box>

      <FilterSheet open={sheet} onClose={() => setSheet(false)} results={list.length} />
      <Menu anchorEl={sortEl} open={!!sortEl} onClose={() => setSortEl(null)}>
        {(["date", "name", "size", "type"] as SortKey[]).map((k) => (
          <MenuItem key={k} selected={sort === k} onClick={() => { set(sort === k ? { sortDesc: !sortDesc } : { sort: k, sortDesc: k === "date" || k === "size" }); setSortEl(null); }}>
            {k === "date" ? "Date" : k === "name" ? "Name" : k === "size" ? "Size" : "Type"}{sort === k ? (sortDesc ? "  ↓" : "  ↑") : ""}
          </MenuItem>
        ))}
      </Menu>
      <Menu anchorEl={moreEl} open={!!moreEl} onClose={() => setMoreEl(null)}>
        {mode === "browse" && <MenuItem onClick={() => { setMoreEl(null); newFolder(); }}><ListItemIcon><CreateNewFolderRounded fontSize="small" /></ListItemIcon>New folder</MenuItem>}
        <MenuItem onClick={() => { setMoreEl(null); setUI({ selected: list.slice(0, 1).map((f) => f.key) }); }} disabled={!list.length}><ListItemIcon><SelectAllRounded fontSize="small" /></ListItemIcon>Select</MenuItem>
        <Divider />
        <MenuItem onClick={() => { setMoreEl(null); setUI({ mode: "favorites", category: "all", query: "" }); }}><ListItemIcon><StarRounded fontSize="small" /></ListItemIcon>Favorites</MenuItem>
        <MenuItem onClick={() => { setMoreEl(null); setUI({ mode: "recent", category: "all", query: "" }); }}><ListItemIcon><HistoryRounded fontSize="small" /></ListItemIcon>Recent</MenuItem>
        <MenuItem onClick={() => { setMoreEl(null); setUI({ mode: "offline", category: "all", query: "" }); }}><ListItemIcon><OfflinePinRounded fontSize="small" /></ListItemIcon>Offline files</MenuItem>
        <MenuItem onClick={() => { setMoreEl(null); setUI({ mode: "vault", category: "all", query: "", searchOpen: false, selected: [] }); }} data-testid="open-vault"><ListItemIcon><ShieldRounded fontSize="small" /></ListItemIcon>Private vault</MenuItem>
        <MenuItem onClick={() => { setMoreEl(null); setUI({ mode: "duplicates", category: "all", query: "" }); }}><ListItemIcon><FolderCopyRounded fontSize="small" /></ListItemIcon>Find duplicates</MenuItem>
        <MenuItem onClick={() => { setMoreEl(null); setUI({ mode: "missing", category: "all", query: "" }); }}><ListItemIcon><WarningAmberRounded fontSize="small" /></ListItemIcon>Missing parts check</MenuItem>
        <MenuItem onClick={() => { setMoreEl(null); setUI({ page: "insights" }); }}><ListItemIcon><InsightsRounded fontSize="small" /></ListItemIcon>Library health</MenuItem>
        <MenuItem onClick={() => { setMoreEl(null); setUI({ mode: "trash", category: "all", query: "" }); }}><ListItemIcon><DeleteRounded fontSize="small" /></ListItemIcon>Trash</MenuItem>
      </Menu>
      <Menu anchorEl={copyEl} open={!!copyEl} onClose={() => setCopyEl(null)}>
        <MenuItem onClick={() => { setCopyEl(null); actCopy(selFiles); }}><ListItemIcon><ContentCopyRounded fontSize="small" /></ListItemIcon>Copy to…</MenuItem>
        <MenuItem onClick={() => { setCopyEl(null); actClipboard(selFiles, "copy"); }}><ListItemIcon><ContentCopyRounded fontSize="small" /></ListItemIcon>Copy to clipboard</MenuItem>
        <MenuItem onClick={() => { setCopyEl(null); actClipboard(selFiles, "cut"); }}><ListItemIcon><ContentCutRounded fontSize="small" /></ListItemIcon>Cut to clipboard</MenuItem>
        <MenuItem onClick={() => { setCopyEl(null); setUI({ renameMany: selFiles }); }}><ListItemIcon><EditRounded fontSize="small" /></ListItemIcon>Rename all…</MenuItem>
        <MenuItem onClick={() => { setCopyEl(null); actZip(selFiles, folder); }}><ListItemIcon><ArchiveRounded fontSize="small" /></ListItemIcon>Compress to ZIP</MenuItem>
        <MenuItem onClick={() => { setCopyEl(null); setUI({ sendTarget: selFiles }); }}><ListItemIcon><SendRounded fontSize="small" /></ListItemIcon>Send to a Telegram chat</MenuItem>
        {selFiles.some((f) => !offlineKeys.has(f.key)) && <MenuItem onClick={() => { setCopyEl(null); actKeepOffline(selFiles); }}><ListItemIcon><OfflinePinRounded fontSize="small" /></ListItemIcon>Keep offline</MenuItem>}
        {selFiles.some((f) => offlineKeys.has(f.key)) && <MenuItem onClick={() => { setCopyEl(null); actRemoveOffline(selFiles); }}><ListItemIcon><OfflinePinRounded fontSize="small" /></ListItemIcon>Remove offline copies</MenuItem>}
      </Menu>
      <Menu anchorEl={folderMenu?.el} open={!!folderMenu} onClose={() => setFolderMenu(null)}>
        <MenuItem onClick={() => { const p = folderMenu!.path; setFolderMenu(null); setUI({ folder: p }); }}>Open</MenuItem>
        <MenuItem onClick={() => { const p = folderMenu!.path; setFolderMenu(null); actRenameFolder(p); }}>Rename</MenuItem>
        <MenuItem onClick={() => { const p = folderMenu!.path; setFolderMenu(null); setUI({ linkFolder: p }); }}>Upload link…</MenuItem>
        <MenuItem onClick={() => { const p = folderMenu!.path; setFolderMenu(null); setUI({ albumFolder: p }); }}>Album link…</MenuItem>
        <MenuItem onClick={() => { const p = folderMenu!.path; setFolderMenu(null); actDeleteFolder(p); }} sx={{ color: "error.main" }}>Delete folder</MenuItem>
      </Menu>
    </Box>
  );
}
