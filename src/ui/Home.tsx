import { WorkspacesRounded } from "@mui/icons-material";
import { spacesAvailable } from "../core/spaces";
import {
  BookmarkRounded, CreateNewFolderRounded, FolderRounded, GridViewRounded, MoreVertRounded, PlayArrowRounded,
  RestoreRounded, SearchRounded, ShieldOutlined, ViewListRounded, ForumRounded,
} from "@mui/icons-material";
import { Alert, Avatar, Box, Button, Card, IconButton, LinearProgress, List, ListItem, Menu, MenuItem, Typography } from "@mui/material";
import { useMemo, useState } from "react";
import { APP_NAME } from "../config";
import { allPositions, recentKeys } from "../core/history";
import { createFolder, useLibrary } from "../core/library";
import { baseName, isUnder, joinPath, parentPath } from "../core/meta";
import { useSettings } from "../core/settings";
import { useTransfers } from "../core/transfers";
import { dismissUpdate, installUpdate, updateLabel, updateTitle, useUpdates } from "../core/updates";
import { showWhatsNew } from "../core/whatsNew";
import type { Category, CloudFile } from "../core/types";
import { actDeleteFolder, actFavorite, actRenameFolder } from "./actions";
import { CATEGORIES, CategoryIcon, FileRow, fmtDate, fmtSize, fmtTime, useCategoryColor, useThumb } from "./common";
import { busy, go, notify, openFolder, prompt, setUI } from "./store";
import { chatsAvailable } from "../core/chats";
import { openFile } from "./viewers/open";
import { MemoriesRow } from "./Memories";

const QUICK_SAVE = "/Quick Save";
const WEEK = 7 * 24 * 60 * 60 * 1000;

function relDay(ms: number) {
  const d = new Date(ms).toDateString();
  if (d === new Date().toDateString()) return "today";
  if (d === new Date(Date.now() - 86400000).toDateString()) return "yesterday";
  return fmtDate(ms);
}

function Segment({ cat, flex }: { cat: Category; flex: number }) {
  const { bar } = useCategoryColor(cat);
  return <Box sx={{ flex, bgcolor: bar, minWidth: 4 }} />;
}

/** A suggested file: big thumbnail (or a coloured tile) and why it's suggested. */
function SuggestedCard({ file, why }: { file: CloudFile; why: string }) {
  const url = useThumb(file);
  const { fg, bg } = useCategoryColor(file.category);
  const Icon = CATEGORIES.find((c) => c.key === file.category)!.Icon;
  return (
    <Card component="button" onClick={() => openFile(file)} data-testid="suggested-card"
      sx={{ p: 0, overflow: "hidden", textAlign: "left", cursor: "pointer", bgcolor: "background.paper", color: "text.primary", font: "inherit", minWidth: 0 }}>
      <Box sx={{ height: 96, position: "relative", overflow: "hidden", display: "grid", placeItems: "center", bgcolor: url ? "action.hover" : bg, color: fg }}>
        {/* absolute: in the grid, a percentage height would let a tall photo grow past 96px over the name */}
        {url ? <Box component="img" src={url} alt="" sx={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} /> : <Icon sx={{ fontSize: 32 }} />}
        {file.category === "video" && (
          <Box sx={{ position: "absolute", width: 38, height: 38, borderRadius: "50%", bgcolor: "rgba(0,0,0,.5)", color: "#fff", display: "grid", placeItems: "center" }}>
            <PlayArrowRounded />
          </Box>
        )}
      </Box>
      <Box sx={{ px: 1.5, py: 1.25 }}>
        <Typography variant="body2" fontWeight={600} noWrap>{file.name}</Typography>
        <Typography variant="caption" color="text.secondary" noWrap component="div">{why}</Typography>
      </Box>
    </Card>
  );
}

interface FolderInfo {
  path: string;
  count: number;
  size: number;
  main: Category | null;
  fresh: number;
}

function FolderTile({ info, onMenu, list }: { info: FolderInfo; onMenu: (el: HTMLElement) => void; list: boolean }) {
  const quick = info.path === QUICK_SAVE;
  const colors = useCategoryColor(info.main || "document");
  const fg = quick ? "primary.main" : colors.fg;
  const bg = quick ? "rgba(158,202,255,.16)" : colors.bg;
  const sub = quick && info.fresh
    ? `${info.fresh} new file${info.fresh > 1 ? "s" : ""}`
    : `${info.count} file${info.count === 1 ? "" : "s"}${info.count ? ` · ${fmtSize(info.size)}` : ""}`;
  const icon = (
    <Box sx={{ width: 44, height: 44, borderRadius: "12px", bgcolor: bg, color: fg, display: "grid", placeItems: "center", flexShrink: 0 }}>
      {quick ? <BookmarkRounded /> : <FolderRounded />}
    </Box>
  );
  const more = (
    <IconButton size="small" onClick={(e) => { e.stopPropagation(); onMenu(e.currentTarget); }} aria-label={`${baseName(info.path)} folder actions`}>
      <MoreVertRounded fontSize="small" />
    </IconButton>
  );
  return (
    <Card onClick={() => openFolder(info.path)} data-testid="folder-card"
      sx={{ p: list ? 1.25 : 1.75, cursor: "pointer", display: list ? "flex" : "block", alignItems: "center", gap: 1.5, "&:active": { opacity: 0.85 } }}>
      {list ? icon : <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>{icon}{more}</Box>}
      <Box sx={{ minWidth: 0, flex: 1, mt: list ? 0 : 1.5 }}>
        <Typography fontWeight={700} noWrap>{baseName(info.path)}</Typography>
        <Typography variant="body2" noWrap sx={{ color: quick && info.fresh ? "primary.main" : "text.secondary", fontWeight: quick && info.fresh ? 700 : 400 }}>{sub}</Typography>
      </Box>
      {list && more}
    </Card>
  );
}

export function Home() {
  const { files, folders, account, syncing, backend, error } = useLibrary();
  const pending = useTransfers((s) => s.pending);
  const update = useUpdates();
  const { homeView: view, set } = useSettings();
  const [menu, setMenu] = useState<{ el: HTMLElement; path: string } | null>(null);
  const live = useMemo(() => files.filter((f) => !f.trashed), [files]);
  const total = live.reduce((s, f) => s + f.size, 0);
  const dest = backend?.kind === "demo" ? "Demo storage" : backend?.destinationLabel() || "";

  const catSizes = useMemo(
    () => CATEGORIES.map((c) => ({ key: c.key, size: live.filter((f) => f.category === c.key).reduce((s, f) => s + f.size, 0) })).filter((c) => c.size),
    [live],
  );

  // Top-level folders with recursive totals; coloured by what's mostly inside.
  const topFolders = useMemo<FolderInfo[]>(() => {
    const list = folders.filter((p) => p !== "/" && parentPath(p) === "/").map((path) => {
      const inside = live.filter((f) => isUnder(f.folder, path));
      const bySize = new Map<Category, number>();
      for (const f of inside) bySize.set(f.category, (bySize.get(f.category) || 0) + f.size);
      const main = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
      return {
        path,
        count: inside.length,
        size: inside.reduce((s, f) => s + f.size, 0),
        main,
        fresh: inside.filter((f) => Date.now() - f.date < WEEK).length,
      };
    });
    return list.sort((a, b) => Number(a.path === QUICK_SAVE) - Number(b.path === QUICK_SAVE) || a.path.localeCompare(b.path));
  }, [folders, live]);

  // Suggested: what you were watching, what you opened, what's new.
  const suggested = useMemo(() => {
    const ok = live.filter((f) => !f.missing.length);
    const byKey = new Map(ok.map((f) => [f.key, f]));
    const out: { file: CloudFile; why: string }[] = [];
    const add = (file: CloudFile | undefined, why: string) => {
      if (file && out.length < 2 && !out.some((o) => o.file.key === file.key)) out.push({ file, why });
    };
    const watching = Object.entries(allPositions()).sort((a, b) => b[1].at - a[1].at);
    for (const [k, p] of watching) add(byKey.get(k), `Continue · ${fmtTime(p.d - p.t)} left`);
    for (const k of recentKeys()) add(byKey.get(k), "Opened recently");
    for (const f of ok) {
      if (out.length >= 2) break;
      add(f, `Uploaded ${relDay(f.date)}`);
    }
    return out;
  }, [live]);

  const recent = live.slice(0, 5);
  const newFolder = async () => {
    const name = await prompt("New folder", "Folder name", "", { ok: "Create" });
    if (name?.trim()) await busy("Creating folder…", () => createFolder(joinPath("/", name.replace(/\//g, "-"))));
  };

  return (
    <Box sx={{ px: 2, pb: 18, pt: "max(12px, env(safe-area-inset-top))", maxWidth: 720, mx: "auto" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, py: 1 }}>
        <Typography variant="h5" fontWeight={800} sx={{ flex: 1 }}>{APP_NAME}</Typography>
        <IconButton aria-label="Search" data-testid="home-search" onClick={() => go("files", { searchOpen: true, mode: "browse", category: "all", query: "" })}>
          <SearchRounded />
        </IconButton>
        {spacesAvailable() && (
          <IconButton aria-label="Shared spaces" data-testid="home-spaces" onClick={() => setUI({ page: "spaces" })}>
            <WorkspacesRounded />
          </IconButton>
        )}
        {chatsAvailable() && (
          <IconButton aria-label="Telegram chats" data-testid="home-chats" onClick={() => setUI({ page: "chats" })}>
            <ForumRounded />
          </IconButton>
        )}
        <IconButton aria-label="Account and settings" onClick={() => go("settings")} sx={{ p: 0.5 }}>
          <Avatar sx={{ bgcolor: "primary.main", color: "primary.contrastText", width: 38, height: 38, fontWeight: 800 }}>
            {(account?.name || "?").trim()[0]?.toUpperCase()}
          </Avatar>
        </IconButton>
      </Box>
      {syncing && <LinearProgress sx={{ height: 3, mb: 1 }} aria-label="Syncing" />}

      <Card sx={{ mt: 1, px: 2, py: 1.75, cursor: "pointer" }} data-testid="storage-card" onClick={() => setUI({ page: "insights" })} role="button" aria-label="Storage insights">
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Typography sx={{ flex: 1, minWidth: 0 }} noWrap>
            <b data-testid="total-size">{fmtSize(total)}</b>
            <Box component="span" sx={{ color: "text.secondary" }}> in <span data-testid="file-count">{live.length} files</span></Box>
          </Typography>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, px: 1.25, py: 0.5, borderRadius: 2.5, bgcolor: "rgba(158,202,255,.14)", color: "primary.main", maxWidth: "55%" }}>
            <ShieldOutlined sx={{ fontSize: 16 }} />
            <Typography variant="body2" fontWeight={600} noWrap>{dest}</Typography>
          </Box>
        </Box>
        <Box sx={{ display: "flex", gap: "3px", height: 8, borderRadius: 4, overflow: "hidden", mt: 1.5, bgcolor: "action.hover" }}>
          {catSizes.map((c) => <Segment key={c.key} cat={c.key} flex={c.size} />)}
        </Box>
      </Card>

      {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
      {update.available && update.latest && update.dismissed !== update.latest.version && (
        <Alert severity="success" sx={{ mt: 1.5 }} data-testid="update-banner" onClose={() => dismissUpdate(update.latest!.version)}
          action={<><Button color="inherit" data-testid="banner-whats-new" onClick={() => showWhatsNew("update")}>What's new</Button><Button color="inherit" onClick={async () => { const m = await installUpdate(update.latest!); if (m) notify(m); }} disabled={update.progress !== null}>{updateLabel(update.progress)}</Button></>}>
          {updateTitle(update)}
        </Alert>
      )}
      {pending.length > 0 && (
        <Alert severity="info" icon={<RestoreRounded />} sx={{ mt: 1.5 }} action={<Button color="inherit" onClick={() => go("transfers")}>Resume</Button>}>
          {pending.length} upload{pending.length > 1 ? "s" : ""} didn't finish
        </Alert>
      )}

      <Box sx={{ mt: 2.5 }}><MemoriesRow /></Box>
      {suggested.length > 0 && (
        <>
          <Box sx={{ display: "flex", alignItems: "center", mt: 2.5, mb: 1 }}>
            <Typography variant="subtitle1" fontWeight={700} sx={{ flex: 1 }}>Suggested</Typography>
            <Button size="small" onClick={() => go("files", { mode: "recent", category: "all", query: "" })}>More</Button>
          </Box>
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 1.25 }}>
            {suggested.map((s) => <SuggestedCard key={s.file.key} file={s.file} why={s.why} />)}
          </Box>
        </>
      )}

      <Box sx={{ display: "flex", alignItems: "center", mt: 2.5, mb: 1 }}>
        <Typography variant="subtitle1" fontWeight={700} sx={{ flex: 1 }}>Folders</Typography>
        <IconButton size="small" onClick={newFolder} aria-label="New folder"><CreateNewFolderRounded fontSize="small" /></IconButton>
        <IconButton size="small" onClick={() => set({ homeView: view === "grid" ? "list" : "grid" })} aria-label={view === "grid" ? "Show folders as a list" : "Show folders as a grid"}>
          {view === "grid" ? <ViewListRounded fontSize="small" /> : <GridViewRounded fontSize="small" />}
        </IconButton>
      </Box>
      {topFolders.length ? (
        <Box sx={{ display: "grid", gridTemplateColumns: view === "grid" ? "repeat(2, minmax(0, 1fr))" : "1fr", gap: 1.25 }}>
          {topFolders.map((f) => <FolderTile key={f.path} info={f} list={view !== "grid"} onMenu={(el) => setMenu({ el, path: f.path })} />)}
        </Box>
      ) : (
        <Card sx={{ p: 2.5, textAlign: "center" }}>
          <Typography color="text.secondary" sx={{ mb: 1.5 }}>No folders yet. Folders keep your cloud tidy.</Typography>
          <Button variant="contained" startIcon={<CreateNewFolderRounded />} onClick={newFolder}>Create a folder</Button>
        </Card>
      )}

      <Box sx={{ display: "flex", alignItems: "center", mt: 2.5, mb: 0.5 }}>
        <Typography variant="subtitle1" fontWeight={700} sx={{ flex: 1 }}>Recent files</Typography>
        <Button size="small" onClick={() => go("files", { mode: "browse", category: "all", query: "", folder: "/", searchOpen: false })}>All files</Button>
      </Box>
      <List disablePadding>
        {recent.map((f) => (
          <FileRow key={f.key} file={f} onOpen={() => openFile(f)} onStar={() => actFavorite(f)} onMore={() => setUI({ sheet: f })}
            secondary={`${fmtSize(f.size)} · ${f.folder === "/" ? "Home" : f.folder}`} />
        ))}
        {!recent.length && !syncing && (
          <ListItem><Typography color="text.secondary" sx={{ py: 3, textAlign: "center", width: "100%" }}>No files yet. Tap New to upload your first one.</Typography></ListItem>
        )}
      </List>

      <Menu anchorEl={menu?.el} open={!!menu} onClose={() => setMenu(null)}>
        <MenuItem onClick={() => { const p = menu!.path; setMenu(null); openFolder(p); }}>Open</MenuItem>
        <MenuItem onClick={() => { const p = menu!.path; setMenu(null); actRenameFolder(p); }}>Rename</MenuItem>
        <MenuItem onClick={() => { const p = menu!.path; setMenu(null); setUI({ linkFolder: p }); }}>Upload link…</MenuItem>
        <MenuItem onClick={() => { const p = menu!.path; setMenu(null); setUI({ albumFolder: p }); }}>Album link…</MenuItem>
        <MenuItem onClick={() => { const p = menu!.path; setMenu(null); actDeleteFolder(p); }} sx={{ color: "error.main" }}>Delete folder</MenuItem>
      </Menu>
    </Box>
  );
}
