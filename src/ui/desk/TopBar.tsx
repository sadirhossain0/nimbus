// The desktop top bar: back/forward, where you are, search, view options, upload and New.
import {
  AddRounded, BookmarkAddRounded, ChevronLeftRounded, ChevronRightRounded, CloseRounded, CreateNewFolderRounded, DocumentScannerRounded,
  DriveFolderUploadRounded, FileUploadOutlined, GridViewRounded, InfoOutlined, SearchRounded, SortRounded, TuneRounded,
  UploadFileRounded, ViewListRounded,
} from "@mui/icons-material";
import { Badge, Box, Button, IconButton, InputBase, ListItemIcon, ListItemText, Menu, MenuItem, Paper, Tooltip, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { isAndroidApp } from "../../core/android";
import { addRecentSearch } from "../../core/history";
import { createFolder, useLibrary } from "../../core/library";
import { baseName, joinPath, normPath } from "../../core/meta";
import { useSettings, type SortKey } from "../../core/settings";
import { FilterSheet } from "../FilterSheet";
import { MODE_TITLES, Suggestions, structuredChips, useBrowseData } from "../Files";
import { busy, openFolder, pickUpload, prompt, setUI, ui, useUI } from "../store";
import { macInset, modKey, QUICK_SAVE } from "./data";
import { navBack, navForward, useNav } from "./nav";
import { useDesk, useTight } from "./parts";
import { clearActive, suggestionKeys } from "../finder";
import { folderDrop } from "./dragMove";

export const TOPBAR_H = 60;

export function placeTitle(s = ui()): string {
  if (s.page === "insights") return "Library health";
  if (s.tab === "home") return "Home";
  if (s.tab === "transfers") return "Transfers";
  if (s.tab === "settings") return "Settings";
  if (s.tab === "media") return lbTitle(s.lb.scope, s.lb.folder);
  if (s.mode !== "browse") return MODE_TITLES[s.mode];
  if (s.category === "audio") return "Music";
  if (s.category === "document") return "Documents";
  if (s.category !== "all") return s.category[0].toUpperCase() + s.category.slice(1);
  return s.folder === "/" ? "All files" : baseName(s.folder);
}

export function lbTitle(scope: string, folder?: string) {
  return scope === "places" ? "Places" : scope === "people" ? "People" : scope === "fav" ? "Favorites" : scope === "added" ? "Recently added" : scope === "video" ? "Videos" : scope === "offline" ? "Kept offline" : scope === "album" ? baseName(folder || "/") : "Photos & videos";
}

/** Where uploads from the top bar go. */
export function uploadFolder() {
  const s = ui();
  if (s.tab === "files" && s.mode === "browse" && s.category === "all") return s.folder;
  if (s.tab === "media" && s.lb.scope === "album" && s.lb.folder) return s.lb.folder;
  return "/";
}

function Crumbs() {
  const folder = useUI((s) => s.folder);
  const parts = normPath(folder).split("/").filter(Boolean);
  return (
    <Box sx={{ display: "flex", alignItems: "center", minWidth: 0, gap: 0.25 }} data-testid="crumbs">
      <Box component="button" {...folderDrop("/")} onClick={() => openFolder("/")} sx={{ all: "unset", cursor: "pointer", color: "text.secondary", fontSize: 17, px: 0.5, mx: -0.5, borderRadius: "6px", fontWeight: 600, "&:hover": { color: "text.primary" } }}>All files</Box>
      {parts.map((p, i) => {
        const path = "/" + parts.slice(0, i + 1).join("/");
        const last = i === parts.length - 1;
        return (
          <Box key={path} sx={{ display: "flex", alignItems: "center", minWidth: 0 }}>
            <ChevronRightRounded sx={{ color: "text.disabled", fontSize: 20 }} />
            <Box component={last ? "span" : "button"} {...(last ? {} : folderDrop(path))} onClick={last ? undefined : () => openFolder(path)}
              sx={{ all: "unset", cursor: last ? "default" : "pointer", fontSize: 17, fontWeight: last ? 700 : 600, color: last ? "text.primary" : "text.secondary", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", "&:hover": last ? undefined : { color: "text.primary" } }}>
              {path === QUICK_SAVE ? "Quick Save" : p}
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}

/** `small`: only the magnifier, until it's used; then it goes over the whole bar. */
export function SearchBox({ small }: { small?: boolean }) {
  const d = useDesk();
  const tight = useTight();
  const query = useUI((s) => s.query);
  const live = useLibrary((s) => s.files).filter((f) => !f.trashed);
  const folders = useLibrary((s) => s.folders);
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const sugg = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const setQuery = (q: string) => {
    const s = ui();
    // Typing anywhere searches everything, like the phone's search.
    if (s.tab !== "files" || s.mode !== "browse" || s.category !== "all") setUI({ tab: "files", mode: "browse", category: "all", folder: "/", page: null, selected: [], query: q, searchOpen: true });
    else setUI({ query: q, searchOpen: true, selected: [] });
  };
  const pick = (q: string | null) => {
    if (q === null) {
      addRecentSearch(ui().query);
      input.current?.blur();
      return;
    }
    setQuery(q);
    input.current?.focus();
  };
  const icon = small && !focused && !query;
  return (
    <Box sx={{ position: "relative", width: tight ? "clamp(100px, calc(100vw - 500px), 260px)" : "clamp(240px, 32vw, 440px)", WebkitAppRegion: "no-drag",
      ...(small && (icon ? { width: 38, flexShrink: 0 } : { position: "absolute", left: 10, right: 10, width: "auto", zIndex: 9, borderRadius: "11px", bgcolor: d.main })) } as any}>
      <Box onClick={icon ? () => input.current?.focus() : undefined} sx={{ display: "flex", alignItems: "center", gap: 1, height: 38, px: icon ? 1.125 : 1.5, overflow: icon ? "hidden" : undefined, cursor: icon ? "pointer" : undefined, borderRadius: "11px", bgcolor: icon ? "transparent" : d.field, "&:hover": icon ? { bgcolor: "action.hover" } : undefined, border: 1, borderColor: focused ? "primary.main" : "transparent", transition: "border-color var(--go-fast)" }}>
        <SearchRounded sx={{ fontSize: 20, color: "text.secondary" }} />
        <InputBase inputRef={input} fullWidth value={query} placeholder={tight && !small ? "Search" : "Search files, settings, chats…"}
          onChange={(e) => { clearActive(sugg.current); setQuery(e.target.value); }} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (suggestionKeys(e, sugg.current)) return;
            if (e.key === "Enter") pick(null);
            if (e.key === "Escape") {
              setUI({ query: "", searchOpen: false });
              input.current?.blur();
            }
          }}
          sx={{ fontSize: 14 }} inputProps={{ "aria-label": "Search", "data-testid": "search-input", enterKeyHint: "search" }} />
        {query ? (
          <IconButton size="small" onClick={() => { setUI({ query: "", searchOpen: false }); input.current?.focus(); }} aria-label="Clear search" sx={{ p: 0.25 }}><CloseRounded sx={{ fontSize: 18 }} /></IconButton>
        ) : !tight && (
          <Box sx={{ fontSize: 11.5, fontWeight: 600, color: "text.secondary", border: 1, borderColor: d.line, borderRadius: 1.25, px: 0.75, py: 0.125, whiteSpace: "nowrap" }}>{modKey()}K</Box>
        )}
      </Box>
      {focused && (
        <Paper ref={sugg} elevation={12} onMouseDown={(e) => e.preventDefault()} sx={{ position: "absolute", left: 0, right: 0, top: 44, maxHeight: "60vh", overflow: "auto", zIndex: 30, borderRadius: "14px", border: 1, borderColor: d.line }}>
          <Suggestions query={query} live={live} folders={folders} onPick={pick} />
        </Paper>
      )}
    </Box>
  );
}

export function NewButton({ compact, plus }: { compact?: boolean; /** Only the plus. */ plus?: boolean }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const mode = useUI((s) => s.mode);
  const tab = useUI((s) => s.tab);
  const vaultStatus = useLibrary((s) => s.vaultStatus);
  const inVault = tab === "files" && mode === "vault";
  const folder = uploadFolder();
  const where = folder === "/" ? "All files" : baseName(folder);
  if (inVault) {
    if (vaultStatus !== "unlocked") return null;
    return <Button variant="contained" startIcon={<AddRounded />} onClick={() => pickUpload("/", "main", false, true)} data-testid="upload-fab" sx={{ WebkitAppRegion: "no-drag" } as any}>Add to vault</Button>;
  }
  const close = () => setEl(null);
  return (
    <>
      <Button variant="contained" startIcon={<AddRounded />} onClick={(e) => setEl(e.currentTarget)} data-testid="upload-fab" aria-label="New" title={plus ? "New" : undefined}
        sx={{ px: compact ? 1.5 : 2, flexShrink: 0, ...(plus && { minWidth: 38, px: 1, "& .MuiButton-startIcon": { m: 0 } }), WebkitAppRegion: "no-drag" } as any}>{plus ? null : "New"}</Button>
      <Menu anchorEl={el} open={!!el} onClose={close} anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }} slotProps={{ paper: { sx: { mt: 0.75, minWidth: 260 } } }}>
        <MenuItem onClick={() => { close(); pickUpload(folder); }}>
          <ListItemIcon><UploadFileRounded fontSize="small" /></ListItemIcon>
          <ListItemText primary="Upload files" secondary={`To ${where}`} secondaryTypographyProps={{ fontSize: 12 }} />
        </MenuItem>
        {!isAndroidApp && (
          <MenuItem onClick={() => { close(); pickUpload(folder, "main", true); }}>
            <ListItemIcon><DriveFolderUploadRounded fontSize="small" /></ListItemIcon>
            <ListItemText primary="Upload a folder" secondary="Keeps the folder structure" secondaryTypographyProps={{ fontSize: 12 }} />
          </MenuItem>
        )}
        <MenuItem onClick={() => { close(); setUI({ scan: folder }); }}>
          <ListItemIcon><DocumentScannerRounded fontSize="small" /></ListItemIcon>
          <ListItemText primary="Scan a document" secondary="Photos of pages become a PDF" secondaryTypographyProps={{ fontSize: 12 }} />
        </MenuItem>
        <MenuItem onClick={async () => {
          close();
          const name = await prompt("New folder", "Folder name", "", { ok: "Create" });
          if (name?.trim()) await busy("Creating folder…", () => createFolder(joinPath(folder, name.replace(/\//g, "-"))));
        }}>
          <ListItemIcon><CreateNewFolderRounded fontSize="small" /></ListItemIcon>
          <ListItemText primary="New folder" secondary={`In ${where}`} secondaryTypographyProps={{ fontSize: 12 }} />
        </MenuItem>
        <MenuItem onClick={() => { close(); pickUpload(QUICK_SAVE, "saved"); }}>
          <ListItemIcon><BookmarkAddRounded fontSize="small" /></ListItemIcon>
          <ListItemText primary="Quick save" secondary="To Saved Messages" secondaryTypographyProps={{ fontSize: 12 }} />
        </MenuItem>
      </Menu>
    </>
  );
}

function NavButtons() {
  const canBack = useNav((n) => n.past.length > 0);
  const canFwd = useNav((n) => n.future.length > 0);
  return (
    <Box sx={{ display: "flex", flexShrink: 0, gap: 0.25, WebkitAppRegion: "no-drag" } as any}>
      <Tooltip title="Back"><span><IconButton size="small" disabled={!canBack} onClick={navBack} aria-label="Back"><ChevronLeftRounded /></IconButton></span></Tooltip>
      <Tooltip title="Forward"><span><IconButton size="small" disabled={!canFwd} onClick={navForward} aria-label="Forward"><ChevronRightRounded /></IconButton></span></Tooltip>
    </Box>
  );
}

export function TopBar({ details, overDetails }: { details: boolean; /** The details over the files, in a narrow window. */ overDetails?: { on: boolean; set: (on: boolean) => void } }) {
  const tight = useTight();
  const d = useDesk();
  const s = useUI();
  const { deskView: view, sort, sortDesc, detailsPane, layout, set } = useSettings();
  const [sortEl, setSortEl] = useState<HTMLElement | null>(null);
  const [filters, setFilters] = useState(false);
  const browsing = s.tab === "files" && s.mode !== "vault";
  const showCrumbs = browsing && s.mode === "browse" && s.category === "all" && !s.query && s.folder !== "/";
  const sheetCount = structuredChips(s.filters).length;
  const { list } = useBrowseData();
  const fileView = browsing;
  // Search first has its own big search box on Home.
  const homeSearch = s.tab === "home" && layout === "search";
  // In a narrow window the files' buttons need the room: the search is a magnifier, the folders get a line of their own.
  const small = tight && fileView;
  const paneOn = overDetails ? overDetails.on : detailsPane;
  const other = view === "grid" ? "list" : "grid";
  return (
    <>
    <Box component="header" data-testid="desk-topbar"
      sx={{ position: "relative", height: TOPBAR_H, flexShrink: 0, display: "flex", alignItems: "center", gap: small ? 0.5 : 1.5, px: tight ? 1.25 : 2.5, borderBottom: 1, borderColor: d.line, WebkitAppRegion: macInset() ? "drag" : undefined } as any}>
      <NavButtons />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        {showCrumbs && !tight ? <Crumbs /> : <Typography noWrap fontSize={17} fontWeight={700} data-testid="place-title">{s.query ? `Results for “${s.query.trim()}”` : placeTitle(s)}</Typography>}
      </Box>
      {!homeSearch && <SearchBox small={small} />}
      {small && (
        <Tooltip title={other === "grid" ? "Grid" : "List"}>
          <IconButton onClick={() => set({ deskView: other })} aria-label={other === "grid" ? "Grid view" : "List view"} sx={{ WebkitAppRegion: "no-drag" } as any}>
            {other === "grid" ? <GridViewRounded sx={{ fontSize: 20 }} /> : <ViewListRounded sx={{ fontSize: 21 }} />}
          </IconButton>
        </Tooltip>
      )}
      {fileView && !tight && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.25, p: 0.375, borderRadius: "10px", bgcolor: d.field, WebkitAppRegion: "no-drag" } as any}>
          {(["grid", "list"] as const).map((v) => (
            <Tooltip key={v} title={v === "grid" ? "Grid" : "List"}>
              <IconButton size="small" onClick={() => set({ deskView: v })} aria-label={v === "grid" ? "Grid view" : "List view"} aria-pressed={view === v}
                sx={{ borderRadius: "8px", width: 32, height: 30, bgcolor: view === v ? d.card : "transparent", boxShadow: view === v ? "0 1px 2px rgba(0,0,0,.25)" : "none", color: view === v ? "text.primary" : "text.secondary" }}>
                {v === "grid" ? <GridViewRounded sx={{ fontSize: 18 }} /> : <ViewListRounded sx={{ fontSize: 18 }} />}
              </IconButton>
            </Tooltip>
          ))}
        </Box>
      )}
      {browsing && (
        <Box sx={{ display: "flex", flexShrink: 0, gap: 0.25, WebkitAppRegion: "no-drag" } as any}>
          <Tooltip title="Filters"><IconButton onClick={() => setFilters(true)} aria-label="Filters" data-testid="filters-button"><Badge color="primary" badgeContent={sheetCount}><TuneRounded sx={{ fontSize: 21 }} /></Badge></IconButton></Tooltip>
          <Tooltip title="Sort"><IconButton onClick={(e) => setSortEl(e.currentTarget)} aria-label="Sort"><SortRounded sx={{ fontSize: 21 }} /></IconButton></Tooltip>
        </Box>
      )}
      {/* New has it too, where there's no room. */}
      {!tight && <Tooltip title="Upload files"><IconButton onClick={() => (s.mode === "vault" && s.tab === "files" ? pickUpload("/", "main", false, true) : pickUpload(uploadFolder()))} aria-label="Upload files" sx={{ WebkitAppRegion: "no-drag" } as any} disabled={s.tab === "files" && s.mode === "vault" && useLibrary.getState().vaultStatus !== "unlocked"}><FileUploadOutlined sx={{ fontSize: 22 }} /></IconButton></Tooltip>}
      <NewButton plus={small} />
      {details && (
        <Tooltip title={paneOn ? "Hide details" : "Show details"}>
          <IconButton onClick={() => (overDetails ? overDetails.set(!paneOn) : set({ detailsPane: !detailsPane }))} aria-label="Details pane" aria-pressed={paneOn} sx={{ color: paneOn ? "primary.main" : "text.secondary", WebkitAppRegion: "no-drag" } as any}><InfoOutlined /></IconButton>
        </Tooltip>
      )}
      <FilterSheet open={filters} onClose={() => setFilters(false)} results={list.length} />
      <Menu anchorEl={sortEl} open={!!sortEl} onClose={() => setSortEl(null)}>
        {(["date", "name", "size", "type"] as SortKey[]).map((k) => (
          <MenuItem key={k} selected={sort === k} onClick={() => { set(sort === k ? { sortDesc: !sortDesc } : { sort: k, sortDesc: k === "date" || k === "size" }); setSortEl(null); }}>
            {k === "date" ? "Date" : k === "name" ? "Name" : k === "size" ? "Size" : "Type"}{sort === k ? (sortDesc ? "  ↓" : "  ↑") : ""}
          </MenuItem>
        ))}
      </Menu>
    </Box>
    {showCrumbs && tight && <Box sx={{ flexShrink: 0, display: "flex", alignItems: "center", height: 38, px: 2, borderBottom: 1, borderColor: d.line, whiteSpace: "nowrap" }}><Crumbs /></Box>}
    </>
  );
}
