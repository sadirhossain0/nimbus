// The desktop sidebar: places, library, folders and private spaces.
import { FaceRounded, WorkspacesRounded } from "@mui/icons-material";
import { peopleAvailable } from "../../core/people";
import { spacesAvailable } from "../../core/spaces";
import {
  AddRounded, BookmarkRounded, DeleteOutlineRounded, DescriptionRounded, FolderCopyRounded, FolderRounded,
  HomeRounded, ImageRounded, InsightsRounded, LibraryMusicRounded, LockRounded, MoreHorizRounded, OfflinePinRounded,
  ScheduleRounded, SettingsRounded, StarRounded, SwapVertRounded,
  VideocamRounded, WarningAmberRounded, PlaceRounded, ForumRounded,
} from "@mui/icons-material";
import { Box, CircularProgress, IconButton, ListItemIcon, Menu, MenuItem, Tooltip, Typography } from "@mui/material";
import { Logo } from "../Logo";
import { useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { APP_NAME } from "../../config";
import { EASE_OUT, MID, still } from "../../core/motion";
import { createFolder, useLibrary } from "../../core/library";
import { baseName, isUnder, joinPath } from "../../core/meta";
import { useTransfers } from "../../core/transfers";
import { ActivityLine } from "../Activity";
import { CATEGORIES, fmtSize } from "../common";
import { TIGHT, busy, go, openFolder, prompt, setUI, useUI, type LbScope } from "../store";
import { chatsAvailable } from "../../core/chats";
import { QUICK_SAVE, folderTint, macInset, useCounts, useTopFolders } from "./data";
import { catColors, useDesk } from "./parts";
import { openFolderMenu } from "./Details";
import { useTheme } from "@mui/material";
import { folderDrop } from "./dragMove";

export const SIDEBAR_W = 252;
const TIGHT_W = 196;

/** Where the highlight was a moment ago: it slides from there to the item pressed. */
let highlightWas: number | null = null;

function NavItem({ icon, label, count, active, onClick, testid, end, onContextMenu, drop }: {
  icon: React.ReactNode; label: string; count?: number | string; active?: boolean; onClick: (e: React.MouseEvent<HTMLElement>) => void; testid?: string; end?: React.ReactNode;
  onContextMenu?: (e: React.MouseEvent) => void;
  /** Files dragged here move to this folder. */
  drop?: string;
}) {
  const mark = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = mark.current;
    if (!active || !el) return;
    const item = el.parentElement!, by = highlightWas === null ? 0 : highlightWas - item.getBoundingClientRect().top;
    highlightWas = null;
    if (by && !still()) el.animate?.([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: MID, easing: EASE_OUT });
    return () => { highlightWas = item.isConnected ? item.getBoundingClientRect().top : null; };
  }, [active]);
  return (
    <Box component="button" {...(drop !== undefined ? folderDrop(drop) : {})} onClick={onClick} onContextMenu={onContextMenu} data-testid={testid} aria-current={active ? "page" : undefined}
      sx={{ all: "unset", position: "relative", boxSizing: "border-box", width: "100%", display: "flex", alignItems: "center", gap: 1.25, height: 34, px: 1.25, borderRadius: "9px", cursor: "pointer",
        color: "text.primary", bgcolor: "transparent", fontWeight: active ? 650 : 500, fontSize: 14,
        "&:hover": { bgcolor: active ? "transparent" : "action.hover" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" },
        "& .ico": { color: active ? "primary.main" : "text.secondary", display: "grid", placeItems: "center", width: 22, flexShrink: 0, "& svg": { fontSize: 19 } } }}>
      {active && <Box component="span" ref={mark} sx={{ position: "absolute", inset: 0, zIndex: -1, borderRadius: "9px", bgcolor: "action.selected" }} />}
      <span className="ico">{icon}</span>
      <Box component="span" sx={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</Box>
      {end}
      {count !== undefined && count !== 0 && <Box component="span" sx={{ fontSize: 12, color: "text.secondary", fontWeight: 500, fontVariantNumeric: "tabular-nums" }}>{typeof count === "number" ? count.toLocaleString() : count}</Box>}
    </Box>
  );
}

function Label({ children, caps, action }: { children: React.ReactNode; caps?: boolean; action?: React.ReactNode }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", px: 1.25, mt: 2.25, mb: 0.5, minHeight: 24 }}>
      <Typography sx={{ flex: 1, fontSize: caps ? 11.5 : 12.5, fontWeight: caps ? 700 : 600, color: "text.secondary", letterSpacing: caps ? ".08em" : 0, textTransform: caps ? "uppercase" : "none" }}>{children}</Typography>
      {action}
    </Box>
  );
}

function Dot({ path }: { path: string }) {
  return <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: folderTint(path) }} />;
}

/** Top of the sidebar: app name, or room for the Mac window buttons. */
function Brand() {
  if (macInset()) return <Box sx={{ height: 46, WebkitAppRegion: "drag" } as any} />;
  return (
    <Box component="button" data-testid="brand-home" aria-label={`${APP_NAME}: Home`} onClick={() => go("home")}
      sx={{ all: "unset", boxSizing: "border-box", cursor: "pointer", display: "flex", alignItems: "center", gap: 1.25, px: 1.25, pt: 2, pb: 1.5, borderRadius: "9px",
        "& img": { transition: "transform var(--go-fast)" }, "&:hover img": { transform: "rotate(-6deg) scale(1.06)" }, "&:active img": { transform: "scale(.92)" },
        "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" } }}>
      <Logo sx={{ width: 28, height: 28, borderRadius: "8px" }} />
      <Typography fontWeight={800} fontSize={17} letterSpacing="-.01em">{APP_NAME}</Typography>
    </Box>
  );
}

function StorageCard() {
  const d = useDesk();
  const { size, all } = useCounts();
  const files = useLibrary((s) => s.files);
  const backend = useLibrary((s) => s.backend);
  const dark = useTheme().palette.mode === "dark";
  const live = files.filter((f) => !f.trashed);
  const parts = CATEGORIES.map((c) => ({ cat: c.key, size: live.filter((f) => f.category === c.key).reduce((s, f) => s + f.size, 0) })).filter((p) => p.size);
  const where = backend?.kind === "demo" ? "Demo storage" : "In your Telegram";
  return (
    <Box component="button" onClick={() => setUI({ page: "insights" })} data-testid="storage-card" aria-label="Library health"
      sx={{ all: "unset", boxSizing: "border-box", width: "100%", display: "block", cursor: "pointer", p: 1.5, borderRadius: "12px", bgcolor: d.card, border: 1, borderColor: d.line, "&:hover": { bgcolor: d.cardHover } }}>
      <Box sx={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 1 }}>
        <Typography fontWeight={700} fontSize={14} data-testid="total-size">{fmtSize(size)}</Typography>
        <Typography fontSize={12.5} color="text.secondary" data-testid="file-count">{all.toLocaleString()} file{all === 1 ? "" : "s"}</Typography>
      </Box>
      <Box sx={{ display: "flex", gap: "2px", height: 6, borderRadius: 3, overflow: "hidden", my: 1, bgcolor: "action.hover" }}>
        {parts.map((p) => <Box key={p.cat} sx={{ flex: p.size, minWidth: 3, bgcolor: catColors(p.cat, dark).bar }} />)}
      </Box>
      <Typography fontSize={12} color="text.secondary">{where} · no storage limit</Typography>
    </Box>
  );
}

function TransfersItem() {
  const tab = useUI((s) => (s.page ? null : s.tab));
  const active = useTransfers(useShallow((s) => s.transfers.filter((t) => t.status === "running" || t.status === "queued")));
  const pct = active.length ? active.reduce((s, t) => s + (t.size ? t.done / t.size : 0), 0) / active.length : 0;
  return (
    <NavItem icon={<SwapVertRounded />} label="Transfers" active={tab === "transfers"} onClick={() => go("transfers")} testid="nav-transfers"
      end={active.length > 0 ? (
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, color: "primary.main", fontSize: 12, fontWeight: 700 }}>
          <CircularProgress size={14} thickness={6} variant={pct > 0 ? "determinate" : "indeterminate"} value={pct * 100} />
          {active.length}
        </Box>
      ) : undefined} />
  );
}

function ToolsMenu() {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const tool = (mode: "duplicates" | "missing") => {
    setEl(null);
    go("files", { mode, category: "all", query: "", searchOpen: false });
  };
  return (
    <>
      <NavItem icon={<MoreHorizRounded />} label="More tools" onClick={(e) => setEl(e.currentTarget)} testid="nav-tools" />
      <Menu anchorEl={el} open={!!el} onClose={() => setEl(null)} anchorOrigin={{ vertical: "top", horizontal: "right" }} transformOrigin={{ vertical: "bottom", horizontal: "left" }}>
        <MenuItem onClick={() => { setEl(null); setUI({ page: "insights" }); }}><ListItemIcon><InsightsRounded fontSize="small" /></ListItemIcon>Library health</MenuItem>
        <MenuItem onClick={() => tool("duplicates")}><ListItemIcon><FolderCopyRounded fontSize="small" /></ListItemIcon>Find duplicates</MenuItem>
        <MenuItem onClick={() => tool("missing")}><ListItemIcon><WarningAmberRounded fontSize="small" /></ListItemIcon>Missing parts check</MenuItem>
      </Menu>
    </>
  );
}

function Frame({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) {
  const d = useDesk();
  return (
    <Box component="nav" aria-label="Places" data-testid="desk-sidebar"
      sx={{ width: SIDEBAR_W, [TIGHT]: { width: TIGHT_W }, flexShrink: 0, height: "100dvh", display: "flex", flexDirection: "column", isolation: "isolate", bgcolor: d.side, borderRight: 1, borderColor: d.line }}>
      <Box sx={{ px: 1.25, [TIGHT]: { px: 0.75 } }}><Brand /></Box>
      <Box sx={{ flex: 1, overflowY: "auto", px: 1.25, [TIGHT]: { px: 0.75 }, pb: 1.5, scrollbarWidth: "thin" }}>{children}</Box>
      <Box sx={{ px: 1.25, [TIGHT]: { px: 0.75 }, pb: 1.5, pt: 1, borderTop: 1, borderColor: d.line }}>{footer}</Box>
    </Box>
  );
}

async function newTopFolder() {
  const name = await prompt("New folder", "Folder name", "", { ok: "Create" });
  if (name?.trim()) {
    const path = joinPath("/", name.replace(/\//g, "-"));
    await busy("Creating folder…", () => createFolder(path));
    openFolder(path);
  }
}

function useWhere() {
  const s = useUI();
  // A page over the tabs is where you are, not the tab under it.
  const tab = s.page ? null : s.tab;
  return {
    tab, mode: s.mode, folder: s.folder, category: s.category, lb: s.lb, lbKind: s.lbKind, page: s.page,
    files: (m: string, cat = "all") => tab === "files" && s.mode === m && s.category === cat && !s.query,
  };
}

export function Sidebar() {
  const w = useWhere();
  const c = useCounts();
  const folders = useTopFolders();
  const inFolder = (p: string) => w.tab === "files" && w.mode === "browse" && w.category === "all" && isUnder(w.folder, p);
  const media = (scope: LbScope["scope"]) => w.tab === "media" && w.lb.scope === scope;
  return (
    <Frame footer={<><ActivityLine variant="sidebar" /><TransfersItem /><NavItem icon={<DeleteOutlineRounded />} label="Trash" active={w.files("trash")} onClick={() => go("files", { mode: "trash", category: "all", query: "" })} testid="nav-trash" /><ToolsMenu /><NavItem icon={<SettingsRounded />} label="Settings" active={w.tab === "settings"} onClick={() => go("settings")} testid="nav-settings" /><Box sx={{ mt: 1.25 }}><StorageCard /></Box></>}>
      <NavItem icon={<HomeRounded />} label="Home" active={w.tab === "home"} onClick={() => go("home")} testid="nav-home" />
      <NavItem icon={<ScheduleRounded />} label="Recent" active={w.files("recent")} onClick={() => go("files", { mode: "recent", category: "all", query: "" })} testid="nav-recent" />
      <NavItem icon={<StarRounded />} label="Favorites" count={c.fav} active={w.files("favorites")} onClick={() => go("files", { mode: "favorites", category: "all", query: "" })} testid="nav-starred" />
      <NavItem icon={<BookmarkRounded />} label="Quick Save" count={c.quick} active={inFolder(QUICK_SAVE)} onClick={() => openFolder(QUICK_SAVE)} testid="nav-quick" drop={QUICK_SAVE} />
      {chatsAvailable() && <NavItem icon={<ForumRounded />} label="Telegram chats" active={w.page === "chats"} onClick={() => setUI({ page: "chats" })} testid="nav-chats" />}
      {spacesAvailable() && <NavItem icon={<WorkspacesRounded />} label="Shared spaces" active={w.page === "spaces"} onClick={() => setUI({ page: "spaces" })} testid="nav-spaces" />}

      <Label>Library</Label>
      <NavItem icon={<FolderRounded />} label="All files" count={c.all} active={w.tab === "files" && w.mode === "browse" && w.folder === "/" && w.category === "all"} onClick={() => openFolder("/")} testid="nav-files" drop="/" />
      <NavItem icon={<ImageRounded />} label="Photos" count={c.photo} active={media("all")} onClick={() => go("media", { lb: { scope: "all" }, lbKind: "photo" })} testid="nav-photos" />
      <NavItem icon={<VideocamRounded />} label="Videos" count={c.video} active={media("video")} onClick={() => go("media", { lb: { scope: "video" }, lbKind: "all" })} testid="nav-videos" />
      {peopleAvailable() && <NavItem icon={<FaceRounded />} label="People" active={media("people")} onClick={() => go("media", { lb: { scope: "people" }, lbKind: "all" })} testid="nav-people" />}
      <NavItem icon={<PlaceRounded />} label="Places" active={media("places")} onClick={() => go("media", { lb: { scope: "places" }, lbKind: "all" })} testid="nav-places" />
      <NavItem icon={<LibraryMusicRounded />} label="Music" count={c.audio} active={w.files("browse", "audio")} onClick={() => go("files", { mode: "browse", category: "audio", folder: "/", query: "" })} testid="nav-music" />
      <NavItem icon={<DescriptionRounded />} label="Documents" count={c.document} active={w.files("browse", "document")} onClick={() => go("files", { mode: "browse", category: "document", folder: "/", query: "" })} testid="nav-documents" />

      <Label action={<Tooltip title="New folder"><IconButton size="small" onClick={newTopFolder} aria-label="New folder" sx={{ p: 0.25 }}><AddRounded sx={{ fontSize: 18 }} /></IconButton></Tooltip>}>Folders</Label>
      {folders.map((f) => (
        <NavItem key={f.path} icon={<Dot path={f.path} />} label={baseName(f.path)} count={f.count} active={inFolder(f.path)} onClick={() => openFolder(f.path)} onContextMenu={(e) => openFolderMenu(e, f.path)} testid="nav-folder" drop={f.path} />
      ))}
      {!folders.length && <Typography fontSize={12.5} color="text.secondary" sx={{ px: 1.25, py: 0.5 }}>No folders yet</Typography>}

      <Label>Private</Label>
      <NavItem icon={<LockRounded />} label="Vault" active={w.files("vault")} onClick={() => go("files", { mode: "vault", category: "all", query: "", searchOpen: false })} testid="open-vault" />
      <NavItem icon={<OfflinePinRounded />} label="Offline" count={c.offline} active={w.files("offline")} onClick={() => go("files", { mode: "offline", category: "all", query: "" })} testid="nav-offline" />
    </Frame>
  );
}
