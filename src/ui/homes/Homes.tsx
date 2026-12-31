// The four home screens (Drive, Dashboard, Browse by type, Search first), for computers and phones.
// Settings → Appearance picks one; the rest of the app (Files, Photos, Transfers, Settings) is the same in all four.
import {
  AddRounded, AutoDeleteRounded, BookmarkRounded, ChevronRightRounded, CloudDoneRounded, CreateNewFolderRounded, FileUploadOutlined, FolderRounded,
  ForumRounded, LockOpenRounded, LockRounded, OfflinePinRounded, PlayArrowRounded, SearchRounded, WorkspacesRounded,
} from "@mui/icons-material";
import { Avatar, Box, Button, IconButton, InputBase, LinearProgress, Typography, useTheme } from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { chatsAvailable } from "../../core/chats";
import { allPositions, recentKeys } from "../../core/history";
import {
  GROUP_TONE, TYPE_GROUPS, badgeFor, chips, duplicateSize, greeting, statusLine, suggestions, toneFor, typeCounts, typeFilters, when,
  type HomeLayout, type Tone,
} from "../../core/homeData";
import { createFolder, useLibrary } from "../../core/library";
import { baseName, joinPath } from "../../core/meta";
import { useOffline } from "../../core/offline";
import { useSettings } from "../../core/settings";
import { spacesAvailable } from "../../core/spaces";
import { useTransfers } from "../../core/transfers";
import type { CloudFile } from "../../core/types";
import { useActivity } from "../Activity";
import { allVerdicts } from "../BackupHealth";
import { CATEGORIES, fmtSize, fmtTime } from "../common";
import { QUICK_SAVE, folderTint, modKey, useLive, useTopFolders } from "../desk/data";
import { catColors, MiniThumb, useDesk, useSharp, useNearScreen } from "../desk/parts";
import { setVisible } from "../desk/select";
import { MemoriesRow } from "../Memories";
import { TIGHT, busy, go, openFolder, pickUpload, prompt, searchFor, setUI, useUI } from "../store";
import { openFile } from "../viewers/open";

const TONES: Record<Tone, string> = {
  red: "#e5484d", green: "#2f9e62", blue: "#3b7bf2", purple: "#8b5cf6", amber: "#c08a06", teal: "#139e96", pink: "#d6409f", lime: "#5f9f16", grey: "#7a7f8c",
};

/** Card, line and hover colours that match the screen: the desktop surfaces, or the phone theme. */
function useSurf() {
  const desk = useUI((s) => s.desk);
  const d = useDesk();
  return desk
    ? { desk, card: d.card, line: d.line, hover: d.cardHover, field: d.field }
    : { desk, card: "background.paper", line: "divider", hover: "action.hover", field: "action.hover" };
}

async function newFolder() {
  const name = await prompt("New folder", "Folder name", "", { ok: "Create" });
  if (name?.trim()) await busy("Creating folder…", () => createFolder(joinPath("/", name.replace(/\//g, "-"))));
}
const openVault = () => go("files", { mode: "vault", category: "all", query: "", searchOpen: false });
const openRecent = () => go("files", { mode: "recent", category: "all", query: "", searchOpen: false });
const fileMenu = (e: React.MouseEvent, f: CloudFile) => {
  e.preventDefault();
  setUI({ ctx: { x: e.clientX, y: e.clientY, keys: [f.key] }, selected: [f.key] });
};

/** A small coloured square with the file type ("PDF", "XLSX"), like a file icon. */
export function TypeBadge({ text, tone, size = 30 }: { text: string; tone: Tone; size?: number }) {
  return (
    <Box aria-hidden sx={{ width: size, height: size, borderRadius: `${Math.round(size / 4)}px`, flexShrink: 0, display: "grid", placeItems: "center", bgcolor: TONES[tone], color: "#fff", fontWeight: 800, fontSize: Math.max(8, Math.round(size * (text.length > 3 ? 0.24 : 0.29))), letterSpacing: ".02em" }}>
      {text}
    </Box>
  );
}

/** Photos and videos show their picture; everything else its type badge. */
function FileIcon({ file, size = 30 }: { file: CloudFile; size?: number }) {
  if (file.category === "photo" || file.category === "video") return <MiniThumb file={file} size={size} radius={Math.round(size / 4)} />;
  return <TypeBadge text={badgeFor(file)} tone={toneFor(file)} size={size} />;
}

/** A tall card: picture (or a big badge) on top, name and a line below. */
function FileTile({ file, sub, highlight }: { file: CloudFile; sub: string; highlight?: boolean }) {
  const s = useSurf();
  const [ref, near] = useNearScreen<HTMLDivElement>();
  const visual = file.category === "photo" || file.category === "video";
  const url = useSharp(file, near && visual, 260);
  const dark = useTheme().palette.mode === "dark";
  return (
    <Box component="button" onClick={() => openFile(file)} onContextMenu={s.desk ? (e: React.MouseEvent) => fileMenu(e, file) : undefined} data-testid="home-file-tile" title={file.name}
      sx={{ all: "unset", boxSizing: "border-box", cursor: "pointer", minWidth: 0, borderRadius: "14px", overflow: "hidden", bgcolor: s.card, border: 1, borderColor: highlight ? "primary.main" : s.line, transition: "transform var(--go-fast), box-shadow var(--go-fast)",
        "&:hover": { transform: "translateY(-2px)", boxShadow: dark ? "0 6px 18px rgba(0,0,0,.35)" : "0 6px 18px rgba(20,30,60,.08)" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 } }}>
      <Box ref={ref} sx={{ height: s.desk ? 104 : 92, display: "grid", placeItems: "center", position: "relative", bgcolor: dark ? "rgba(255,255,255,.04)" : "rgba(20,30,60,.035)" }}>
        {url ? <Box component="img" data-pic={file.key} src={url} alt="" sx={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} /> : visual ? <MiniThumb file={file} size={46} radius={11} /> : <TypeBadge text={badgeFor(file)} tone={toneFor(file)} size={44} />}
        {file.category === "video" && url && (
          <Box sx={{ position: "absolute", width: 34, height: 34, borderRadius: "50%", bgcolor: "rgba(0,0,0,.5)", color: "#fff", display: "grid", placeItems: "center" }}><PlayArrowRounded /></Box>
        )}
      </Box>
      <Box sx={{ px: 1.5, py: 1.1 }}>
        <Typography noWrap fontWeight={650} fontSize={13.5}>{file.name}</Typography>
        <Typography noWrap fontSize={12} color="text.secondary">{sub}</Typography>
      </Box>
    </Box>
  );
}

/** A row: icon, name and a line. */
function FileLine({ file, sub }: { file: CloudFile; sub: string }) {
  const s = useSurf();
  return (
    <Box component="button" onClick={() => openFile(file)} onContextMenu={s.desk ? (e: React.MouseEvent) => fileMenu(e, file) : undefined} data-testid="home-file-row"
      sx={{ all: "unset", boxSizing: "border-box", cursor: "pointer", display: "flex", alignItems: "center", gap: 1.5, px: 1, py: 0.9, mx: -1, borderRadius: "10px", minWidth: 0, transition: "background-color var(--go-fast)", "&:hover": { bgcolor: s.hover }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" } }}>
      <FileIcon file={file} size={32} />
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography noWrap fontWeight={600} fontSize={14}>{file.name}</Typography>
        <Typography noWrap fontSize={12.5} color="text.secondary">{sub}</Typography>
      </Box>
    </Box>
  );
}

function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", mt: 3, mb: 1.25, minHeight: 30 }}>
      <Typography component="h3" fontWeight={700} fontSize={15.5} sx={{ flex: 1 }}>{children}</Typography>
      {action}
    </Box>
  );
}
const SeeAll = ({ onClick, label = "See all" }: { onClick: () => void; label?: string }) => (
  <Button size="small" onClick={onClick} endIcon={<ChevronRightRounded />} sx={{ color: "text.secondary", textTransform: "none", fontWeight: 600 }}>{label}</Button>
);

function Panel({ children, onClick, label, testid, sx }: { children: React.ReactNode; onClick?: () => void; label?: string; testid?: string; sx?: object }) {
  const s = useSurf();
  return (
    <Box component={onClick ? "button" : "section"} onClick={onClick} aria-label={label} data-testid={testid}
      sx={{ all: onClick ? "unset" : undefined, boxSizing: "border-box", display: "block", minWidth: 0, p: 2, borderRadius: "16px", bgcolor: s.card, border: 1, borderColor: s.line, cursor: onClick ? "pointer" : "default",
        transition: "background-color var(--go-fast)", ...(onClick ? { "&:hover": { bgcolor: s.hover }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" } } : {}), ...sx }}>
      {children}
    </Box>
  );
}

/** Folder cards, tinted the same as in the sidebar. */
function FolderChip({ path, count, onMenu }: { path: string; count?: number; onMenu?: (e: React.MouseEvent) => void }) {
  const s = useSurf();
  const quick = path === QUICK_SAVE;
  const theme = useTheme();
  const Icon = quick ? BookmarkRounded : FolderRounded;
  return (
    <Box component="button" onClick={() => openFolder(path)} onContextMenu={onMenu} data-testid="folder-card" title={path}
      sx={{ all: "unset", boxSizing: "border-box", cursor: "pointer", display: "flex", alignItems: "center", gap: 1.25, minWidth: 0, px: 1.5, py: count === undefined ? 1.1 : 1.25, borderRadius: "14px", bgcolor: s.card, border: 1, borderColor: s.line,
        transition: "background-color var(--go-fast), transform var(--go-fast)", "&:hover": { bgcolor: s.hover }, "&:active": { transform: "scale(.985)" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" } }}>
      <Icon sx={{ fontSize: 30, color: quick ? theme.palette.primary.main : folderTint(path), flexShrink: 0 }} />
      <Box sx={{ minWidth: 0 }}>
        <Typography noWrap fontWeight={650} fontSize={14}>{quick ? "Quick Save" : baseName(path)}</Typography>
        {count !== undefined && <Typography noWrap fontSize={12} color="text.secondary">{count.toLocaleString()} file{count === 1 ? "" : "s"}</Typography>}
      </Box>
    </Box>
  );
}

/** A search field that opens the full search with what you typed (and keeps the existing search, suggestions and filters). */
function HomeSearch({ big, placeholder }: { big?: boolean; placeholder: string }) {
  const s = useSurf();
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const go = (text = q) => searchFor(text.trim());
  return (
    <Box component="form" role="search" onSubmit={(e: React.FormEvent) => { e.preventDefault(); go(); }}
      sx={{ display: "flex", alignItems: "center", gap: 1.25, px: big ? 2.25 : 1.75, height: big ? 60 : 48, borderRadius: big ? "18px" : "999px", bgcolor: big ? s.card : s.field, border: big ? 2 : 0, borderColor: "text.primary",
        boxShadow: big ? "0 8px 28px rgba(0,0,0,.08)" : "none", transition: "box-shadow var(--go-fast), border-color var(--go-fast)", "&:focus-within": { borderColor: "primary.main", boxShadow: big ? "0 10px 32px rgba(0,0,0,.12)" : "none" } }}>
      <SearchRounded sx={{ color: "text.secondary", fontSize: big ? 26 : 22 }} />
      <InputBase inputRef={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} fullWidth inputProps={{ "aria-label": placeholder, "data-testid": "home-search-input", enterKeyHint: "search" }}
        sx={{ fontSize: big ? 18 : 15.5 }} />
      {big && s.desk && <Box component="kbd" sx={{ px: 0.9, py: 0.25, borderRadius: "6px", border: 1, borderColor: s.line, fontSize: 12, color: "text.secondary", fontFamily: "inherit", whiteSpace: "nowrap" }}>{modKey()}K</Box>}
    </Box>
  );
}

/** Phone header: a search pill that opens search, shortcuts the app has, and the account button. */
function PhoneHeader({ title }: { title?: React.ReactNode }) {
  const s = useSurf();
  const account = useLibrary((x) => x.account);
  const syncing = useLibrary((x) => x.syncing);
  return (
    <>
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, pt: 1 }}>
        {title ?? (
          <Box component="button" onClick={() => searchFor("")} data-testid="home-search" aria-label="Search in Nimbus"
            sx={{ all: "unset", boxSizing: "border-box", flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 1.25, height: 48, px: 1.75, borderRadius: "999px", bgcolor: s.field, cursor: "pointer", color: "text.secondary" }}>
            <SearchRounded />
            <Typography noWrap fontSize={15.5}>Search in Nimbus</Typography>
          </Box>
        )}
        {spacesAvailable() && <IconButton aria-label="Shared spaces" data-testid="home-spaces" onClick={() => setUI({ page: "spaces" })}><WorkspacesRounded /></IconButton>}
        {chatsAvailable() && <IconButton aria-label="Telegram chats" data-testid="home-chats" onClick={() => setUI({ page: "chats" })}><ForumRounded /></IconButton>}
        <IconButton aria-label="Account and settings" onClick={() => go("settings")} sx={{ p: 0.5 }}>
          <Avatar sx={{ bgcolor: "primary.main", color: "primary.contrastText", width: 34, height: 34, fontWeight: 800, fontSize: 16 }}>{(account?.name || "?").trim()[0]?.toUpperCase()}</Avatar>
        </IconButton>
      </Box>
      {syncing && <LinearProgress sx={{ height: 3, mt: 1, borderRadius: 2 }} aria-label="Syncing" />}
    </>
  );
}

/** Storage in Telegram: total, count and a bar split by kind. */
function StorageSummary({ big }: { big?: boolean }) {
  const live = useLive();
  const backend = useLibrary((s) => s.backend);
  const dark = useTheme().palette.mode === "dark";
  const total = live.reduce((n, f) => n + f.size, 0);
  const parts = CATEGORIES.map((c) => ({ c, size: live.filter((f) => f.category === c.key).reduce((n, f) => n + f.size, 0) })).filter((p) => p.size);
  return (
    <Panel onClick={() => setUI({ page: "insights" })} label="Library health" testid="storage-card">
      <Typography fontWeight={700} fontSize={15}>{backend?.kind === "demo" ? "Demo storage" : "Storage in Telegram"}</Typography>
      <Typography fontWeight={800} fontSize={big ? 34 : 22} letterSpacing="-.02em" sx={{ mt: big ? 1 : 0.5, lineHeight: 1.15 }} data-testid="total-size">{fmtSize(total)}</Typography>
      <Typography fontSize={13} color="text.secondary" data-testid="file-count">No limit · {live.length.toLocaleString()} file{live.length === 1 ? "" : "s"}</Typography>
      <Box sx={{ display: "flex", gap: "2px", height: 8, borderRadius: 4, overflow: "hidden", mt: 1.5, bgcolor: "action.hover" }}>
        {parts.map((p) => <Box key={p.c.key} sx={{ flex: p.size, minWidth: 3, bgcolor: catColors(p.c.key, dark).bar }} />)}
      </Box>
      <Box sx={{ display: "flex", flexWrap: "wrap", columnGap: 1.5, rowGap: 0.25, mt: 1 }}>
        {parts.slice(0, 5).map((p) => (
          <Box key={p.c.key} sx={{ display: "flex", alignItems: "center", gap: 0.5, fontSize: 12, color: "text.secondary" }}>
            <Box sx={{ width: 7, height: 7, borderRadius: "2px", bgcolor: catColors(p.c.key, dark).bar }} />{p.c.label}
          </Box>
        ))}
      </Box>
    </Panel>
  );
}

function useSuggested(limit: number) {
  const live = useLive();
  const list = useMemo(
    () => suggestions(live.filter((f) => !f.missing.length), allPositions(), recentKeys(), limit, Date.now(), (s) => fmtTime(s)),
    [live, limit],
  );
  // Ctrl/Cmd+A on Home selects what's shown here.
  useEffect(() => {
    setVisible(list.map((x) => x.file));
    return () => setVisible([]);
  }, [list]);
  return list;
}

function EmptyLibrary() {
  return (
    <Panel sx={{ textAlign: "center", py: 4, mt: 2 }}>
      <CloudDoneRounded color="primary" sx={{ fontSize: 40 }} />
      <Typography fontWeight={700} sx={{ mt: 1 }}>Nothing here yet</Typography>
      <Typography color="text.secondary" fontSize={14} sx={{ mb: 2 }}>Upload files and they're kept in your Telegram, with no storage limit.</Typography>
      <Button variant="contained" startIcon={<FileUploadOutlined />} onClick={() => pickUpload("/")}>Upload files</Button>
    </Panel>
  );
}

/* ───────────── Drive ───────────── */

function DriveHome() {
  const s = useSurf();
  const folders = useTopFolders();
  const live = useLive();
  const quick = live.filter((f) => f.folder === QUICK_SAVE).length;
  const sugg = useSuggested(s.desk ? 8 : 4);
  const shown = [...folders.slice(0, quick ? 3 : 4)];
  if (!live.length && !folders.length) return <EmptyLibrary />;
  return (
    <Box data-testid="home-drive">
      {s.desk && <Typography component="h2" fontSize={26} fontWeight={800} letterSpacing="-.02em" sx={{ mt: 0.5 }}>Welcome back</Typography>}
      {s.desk ? (
        <>
          <SectionTitle action={<SeeAll label="All files" onClick={() => openFolder("/")} />}>Suggested folders</SectionTitle>
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", [TIGHT]: { gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))" }, gap: 1.5 }}>
            {shown.map((f) => <FolderChip key={f.path} path={f.path} count={f.count} />)}
            {quick > 0 && <FolderChip path={QUICK_SAVE} count={quick} />}
            {!shown.length && !quick && <Button variant="outlined" startIcon={<CreateNewFolderRounded />} onClick={newFolder} sx={{ justifySelf: "start" }}>New folder</Button>}
          </Box>
          {sugg.length > 0 && (
            <>
              <SectionTitle action={<SeeAll onClick={openRecent} />}>Suggested files</SectionTitle>
              <Box role="table" aria-label="Suggested files" sx={{ display: "grid", gridTemplateColumns: "minmax(0, 2.4fr) minmax(0, 1.4fr) minmax(70px, .7fr) minmax(0, 1fr)",
                // The name and why it's here fit in a narrow window.
                [TIGHT]: { gridTemplateColumns: "minmax(0, 1.5fr) minmax(0, 1fr)", "& [role=row] > :nth-of-type(n + 3)": { display: "none" } } }}>
                <Box role="row" sx={{ display: "contents", "& > *": { fontSize: 12.5, color: "text.secondary", pb: 1, borderBottom: 1, borderColor: s.line, px: 1.5 } }}>
                  <Box role="columnheader">Name</Box><Box role="columnheader">Why it's here</Box><Box role="columnheader">Size</Box><Box role="columnheader">Location</Box>
                </Box>
                {sugg.map(({ file, why }) => (
                  <Box key={file.key} role="row" tabIndex={0} data-testid="suggested-row" onClick={() => openFile(file)} onKeyDown={(e) => e.key === "Enter" && openFile(file)} onContextMenu={(e) => fileMenu(e, file)}
                    sx={{ display: "contents", cursor: "pointer", "& > *": { py: 1.1, px: 1.5, borderBottom: 1, borderColor: s.line, display: "flex", alignItems: "center", minWidth: 0, fontSize: 14, transition: "background-color var(--go-fast)" },
                      "&:hover > *": { bgcolor: s.hover }, "&:focus-visible > *": { bgcolor: "action.selected" }, "&:focus-visible": { outline: "none" } }}>
                    <Box role="cell" sx={{ gap: 1.5 }}><FileIcon file={file} size={28} /><Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 550 }}>{file.name}</Box></Box>
                    <Box role="cell" sx={{ color: "text.secondary" }}><Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{why}</Box></Box>
                    <Box role="cell" sx={{ color: "text.secondary", fontVariantNumeric: "tabular-nums" }}>{fmtSize(file.size)}</Box>
                    <Box role="cell" sx={{ color: "text.secondary", gap: 0.75 }}>
                      <FolderRounded sx={{ fontSize: 16, color: file.folder === "/" ? "text.disabled" : folderTint(topOf(file.folder)) }} />
                      <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.folder === "/" ? "All files" : baseName(file.folder)}</Box>
                    </Box>
                  </Box>
                ))}
              </Box>
            </>
          )}
        </>
      ) : (
        <>
          {sugg.length > 0 && (
            <>
              <SectionTitle action={<SeeAll label="More" onClick={openRecent} />}>Suggested</SectionTitle>
              <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 1.25 }}>
                {sugg.map(({ file, why }) => <FileTile key={file.key} file={file} sub={why} />)}
              </Box>
            </>
          )}
          <SectionTitle action={<IconButton size="small" onClick={newFolder} aria-label="New folder"><CreateNewFolderRounded fontSize="small" /></IconButton>}>Folders</SectionTitle>
          <Box sx={{ display: "grid", gap: 1 }}>
            {folders.map((f) => <FolderChip key={f.path} path={f.path} count={f.count} />)}
            {quick > 0 && <FolderChip path={QUICK_SAVE} count={quick} />}
            {!folders.length && !quick && <Typography color="text.secondary" fontSize={14}>No folders yet. Folders keep your cloud tidy.</Typography>}
          </Box>
        </>
      )}
    </Box>
  );
}
const topOf = (p: string) => "/" + (p.split("/").filter(Boolean)[0] || "");

/* ───────────── Dashboard ───────────── */

function QuickAction({ icon, label, onClick, main, testid }: { icon: React.ReactNode; label: string; onClick: () => void; main?: boolean; testid?: string }) {
  const s = useSurf();
  return (
    <Box component="button" onClick={onClick} data-testid={testid}
      sx={{ all: "unset", boxSizing: "border-box", cursor: "pointer", display: "flex", flexDirection: s.desk ? "row" : "column", alignItems: "center", justifyContent: s.desk ? "flex-start" : "center", gap: s.desk ? 1.25 : 0.5,
        px: s.desk ? 2 : 1, py: s.desk ? 1.6 : 1.25, borderRadius: "14px", fontWeight: 650, fontSize: s.desk ? 14.5 : 12.5, minWidth: 0,
        bgcolor: main ? "primary.main" : s.card, color: main ? "primary.contrastText" : "text.primary", border: 1, borderColor: main ? "primary.main" : s.line,
        transition: "transform var(--go-fast), filter var(--go-fast), background-color var(--go-fast)", "&:hover": main ? { filter: "brightness(1.07)" } : { bgcolor: s.hover }, "&:active": { transform: "scale(.97)" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
        "& svg": { fontSize: 21, color: main ? "inherit" : "primary.main" } }}>
      {icon}
      <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }}>{label}</Box>
    </Box>
  );
}

function PhotosPanel() {
  const live = useLive();
  const recent = useMemo(() => live.filter((f) => f.category === "photo" || f.category === "video").sort((a, b) => (b.taken || b.date) - (a.taken || a.date)).slice(0, 8), [live]);
  const backups = allVerdicts();
  const worst = backups.find((x) => ["problem", "stopped", "behind"].includes(x.v.level)) || backups.find((x) => x.v.level === "busy") || backups[0];
  const good = !worst || ["ok", "busy", "waiting"].includes(worst.v.level);
  return (
    <Panel onClick={() => go("media", { lb: { scope: "all" }, lbKind: "all" })} label="Photos" testid="photos-card">
      <Typography fontWeight={700} fontSize={15}>{worst ? "Backups" : "Latest photos"}</Typography>
      {worst && (
        <Typography fontSize={13.5} fontWeight={600} sx={{ color: good ? "success.main" : "warning.main", mt: 0.5 }} noWrap>{worst.v.title}</Typography>
      )}
      {recent.length ? (
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 0.75, mt: 1.25 }}>
          {recent.map((f) => <Box key={f.key} sx={{ aspectRatio: "4 / 3", "& > *": { width: "100% !important", height: "100% !important" } }}><MiniThumb file={f} size={64} radius={8} /></Box>)}
        </Box>
      ) : (
        <Typography fontSize={13} color="text.secondary" sx={{ mt: 1 }}>Photos and videos you upload show up here.</Typography>
      )}
    </Panel>
  );
}

function UploadsPanel() {
  const { jobs, summary } = useActivity();
  const pending = useTransfers((s) => s.pending);
  return (
    <Panel onClick={() => go("transfers")} label="Transfers" testid="uploads-card">
      <Typography fontWeight={700} fontSize={15}>{jobs.length ? "Working on" : "Transfers"}</Typography>
      {jobs.length ? (
        <Box sx={{ mt: 1 }}>
          {jobs.slice(0, 3).map((j) => {
            const pct = j.total ? Math.min(100, Math.floor((j.done / j.total) * 100)) : null;
            return (
              <Box key={j.id} sx={{ mb: 1.25 }}>
                <Box sx={{ display: "flex", gap: 1, fontSize: 13.5 }}>
                  <Box component="span" sx={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600 }}>{j.label}</Box>
                  {pct !== null && <Box component="span" sx={{ color: "text.secondary", fontVariantNumeric: "tabular-nums" }}>{pct}%</Box>}
                </Box>
                <LinearProgress variant={pct === null ? "indeterminate" : "determinate"} value={pct ?? 0} sx={{ height: 5, borderRadius: 3, mt: 0.5 }} />
              </Box>
            );
          })}
          {jobs.length > 3 && <Typography fontSize={12.5} color="text.secondary">and {jobs.length - 3} more</Typography>}
          {summary?.detail && <Typography fontSize={12.5} color="text.secondary">{summary.detail}</Typography>}
        </Box>
      ) : (
        <Typography fontSize={13.5} color="text.secondary" sx={{ mt: 0.75 }}>
          {pending.length ? `${pending.length} upload${pending.length > 1 ? "s" : ""} didn't finish. Open to resume.` : "Nothing uploading right now."}
        </Typography>
      )}
    </Panel>
  );
}

function DashboardHome() {
  const s = useSurf();
  const live = useLive();
  const { jobs } = useActivity();
  const pending = useTransfers((x) => x.pending);
  const error = useLibrary((x) => x.error);
  const vault = useLibrary((x) => x.vaultStatus);
  const recent = useSuggested(6);
  const behind = allVerdicts().filter((x) => ["problem", "stopped", "behind"].includes(x.v.level)).length;
  const uploading = jobs.filter((j) => j.unit === "bytes").length;
  const line = statusLine({ uploading, unfinished: pending.length, backupsBehind: behind, offline: !navigator.onLine, error: error || undefined });
  const actions = [
    <QuickAction key="up" main icon={<FileUploadOutlined />} label="Upload" onClick={() => pickUpload("/")} testid="qa-upload" />,
    <QuickAction key="nf" icon={<AddRounded />} label={s.desk ? "New folder" : "Folder"} onClick={newFolder} testid="qa-folder" />,
    <QuickAction key="v" icon={vault === "unlocked" ? <LockOpenRounded /> : <LockRounded />} label={s.desk ? "Open vault" : "Vault"} onClick={openVault} testid="qa-vault" />,
    ...(chatsAvailable() ? [<QuickAction key="c" icon={<ForumRounded />} label={s.desk ? "Telegram chats" : "Chats"} onClick={() => setUI({ page: "chats" })} testid="qa-chats" />] : []),
    ...(spacesAvailable() ? [<QuickAction key="sp" icon={<WorkspacesRounded />} label={s.desk ? "Shared spaces" : "Shared"} onClick={() => setUI({ page: "spaces" })} testid="qa-spaces" />] : []),
  ].slice(0, s.desk ? 5 : 4);
  return (
    <Box data-testid="home-dashboard">
      <Typography component="h2" fontSize={s.desk ? 28 : 26} fontWeight={800} letterSpacing="-.02em" sx={{ mt: s.desk ? 0.5 : 2, lineHeight: 1.15 }}>{greeting(new Date().getHours())}</Typography>
      <Typography color="text.secondary" fontSize={14.5} sx={{ mt: 0.25 }} data-testid="home-status">{line}</Typography>
      <Box sx={{ display: "grid", gridTemplateColumns: `repeat(${actions.length}, minmax(0, 1fr))`, gap: s.desk ? 1.5 : 1, mt: 2.25 }}>{actions}</Box>
      <Box sx={{ display: "grid", gridTemplateColumns: s.desk ? "repeat(auto-fit, minmax(250px, 1fr))" : "1fr", gap: s.desk ? 2 : 1.25, mt: s.desk ? 2.5 : 1.5 }}>
        <StorageSummary big={s.desk} />
        <PhotosPanel />
        <UploadsPanel />
      </Box>
      {recent.length > 0 ? (
        <Panel sx={{ mt: s.desk ? 2.5 : 1.5 }}>
          <Box sx={{ display: "flex", alignItems: "center" }}>
            <Typography component="h3" fontWeight={700} fontSize={15} sx={{ flex: 1 }}>Recent files</Typography>
            <SeeAll onClick={openRecent} />
          </Box>
          <Box sx={{ display: "grid", gridTemplateColumns: s.desk ? "repeat(2, minmax(0, 1fr))" : "1fr", columnGap: 4, mt: 0.5 }}>
            {recent.map(({ file }) => <FileLine key={file.key} file={file} sub={`${when(Math.max(file.date, 0))} · ${fmtSize(file.size)}`} />)}
          </Box>
        </Panel>
      ) : !live.length ? <EmptyLibrary /> : null}
    </Box>
  );
}

/* ───────────── Browse by type ───────────── */

function TypesHome() {
  const s = useSurf();
  const live = useLive();
  const dark = useTheme().palette.mode === "dark";
  const offline = useOffline((x) => x.keys);
  const vault = useLibrary((x) => x.vaultStatus);
  const counts = useMemo(() => typeCounts(live), [live]);
  const dup = useMemo(() => duplicateSize(live), [live]);
  const kept = live.filter((f) => offline.has(f.key)).length;
  const recent = useSuggested(s.desk ? 5 : 4);
  const soft = (c: string) => (dark ? `${c}26` : `${c}33`);
  const cards = [
    dup.count
      ? { key: "clean", title: "Clean up", text: `Free ${fmtSize(dup.size)} of duplicates`, color: "#f2c94c", icon: <AutoDeleteRounded />, run: () => go("files", { mode: "duplicates", category: "all", query: "", searchOpen: false }) }
      : { key: "clean", title: "All tidy", text: "No duplicate files", color: "#f2c94c", icon: <AutoDeleteRounded />, run: () => setUI({ page: "insights" }) },
    { key: "offline", title: "Offline", text: kept ? `${kept.toLocaleString()} file${kept === 1 ? "" : "s"} kept on this device` : "Open files without internet", color: "#4cd39a", icon: <OfflinePinRounded />, run: () => go("files", { mode: "offline", category: "all", query: "", searchOpen: false }) },
    { key: "vault", title: "Vault", text: vault === "unlocked" ? "Open · locks when you leave" : vault === "locked" ? "Locked" : "Set up a private, encrypted vault", color: "#a98bf5", icon: vault === "unlocked" ? <LockOpenRounded /> : <LockRounded />, run: openVault },
  ];
  return (
    <Box data-testid="home-types">
      <Box sx={{ display: "grid", gridTemplateColumns: s.desk ? "repeat(3, minmax(0, 1fr))" : "1fr", gap: s.desk ? 2 : 1, mt: s.desk ? 0 : 2 }}>
        {(s.desk ? cards : cards.slice(0, dup.count ? 1 : 0)).map((c) => (
          <Box key={c.key} component="button" onClick={c.run} data-testid={`home-${c.key}`}
            sx={{ all: "unset", boxSizing: "border-box", cursor: "pointer", display: "flex", alignItems: "center", gap: 1.5, p: 2, borderRadius: "16px", bgcolor: soft(c.color), border: 1, borderColor: "transparent",
              transition: "transform var(--go-fast), border-color var(--go-fast)", "&:hover": { borderColor: c.color }, "&:active": { transform: "scale(.985)" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" }, "& svg": { color: c.color, fontSize: 26 } }}>
            {c.icon}
            <Box sx={{ minWidth: 0 }}>
              <Typography fontWeight={750} fontSize={16}>{c.title}</Typography>
              <Typography fontSize={13} color="text.secondary" noWrap>{c.text}</Typography>
            </Box>
          </Box>
        ))}
      </Box>
      <SectionTitle>{s.desk ? "Browse by type" : "Categories"}</SectionTitle>
      <Box sx={{ display: "grid", gridTemplateColumns: s.desk ? "repeat(auto-fill, minmax(200px, 1fr))" : "repeat(2, minmax(0, 1fr))", gap: s.desk ? 1.5 : 1 }}>
        {TYPE_GROUPS.map((g) => (
          <Box key={g.key} component="button" onClick={() => searchFor("", { filters: typeFilters(g) })} data-testid={`type-${g.key}`} aria-label={`${g.label}, ${counts[g.key]}`}
            sx={{ all: "unset", boxSizing: "border-box", cursor: "pointer", display: "flex", alignItems: "center", gap: 1.5, p: s.desk ? 1.75 : 1.25, borderRadius: "14px", bgcolor: s.card, border: 1, borderColor: s.line, minWidth: 0, opacity: counts[g.key] ? 1 : 0.6,
              transition: "background-color var(--go-fast), transform var(--go-fast)", "&:hover": { bgcolor: s.hover }, "&:active": { transform: "scale(.985)" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" } }}>
            <TypeBadge text={g.badge} tone={GROUP_TONE[g.key]} size={s.desk ? 40 : 34} />
            <Box sx={{ minWidth: 0 }}>
              <Typography fontWeight={650} fontSize={s.desk ? 15.5 : 14} noWrap>{g.label}</Typography>
              <Typography fontSize={12.5} color="text.secondary">{counts[g.key].toLocaleString()}</Typography>
            </Box>
          </Box>
        ))}
      </Box>
      {recent.length > 0 && (
        <>
          <SectionTitle action={<SeeAll onClick={openRecent} />}>Recent</SectionTitle>
          <Box sx={{ display: "grid", gridTemplateColumns: s.desk ? "repeat(5, minmax(0, 1fr))" : "repeat(2, minmax(0, 1fr))", gap: 1.25 }}>
            {recent.map(({ file }) => <FileTile key={file.key} file={file} sub={when(file.date)} />)}
          </Box>
        </>
      )}
    </Box>
  );
}

/* ───────────── Search first ───────────── */

function SearchHome() {
  const s = useSurf();
  const live = useLive();
  const folders = useTopFolders();
  const list = useMemo(() => chips(live, new Date(), s.desk ? 5 : 4), [live, s.desk]);
  const recent = useSuggested(s.desk ? 4 : 5);
  return (
    <Box data-testid="home-search-first" sx={{ maxWidth: 920, mx: "auto" }}>
      <Typography component="h2" fontWeight={800} letterSpacing="-.025em" sx={{ fontSize: s.desk ? 40 : 30, lineHeight: 1.12, textAlign: s.desk ? "center" : "left", mt: s.desk ? 4 : 2.5, mb: s.desk ? 3 : 2 }}>
        What are you looking for?
      </Typography>
      <Box sx={{ maxWidth: 720, mx: "auto" }}><HomeSearch big placeholder={s.desk ? "Search files, photos, text inside PDFs, chats…" : "Search everything"} /></Box>
      {list.length > 0 && (
        <Box sx={{ display: "flex", flexWrap: "wrap", justifyContent: s.desk ? "center" : "flex-start", gap: 1, mt: 2 }}>
          {list.map((c) => (
            <Box key={c.label} component="button" onClick={() => searchFor(c.query)} data-testid="search-chip"
              sx={{ all: "unset", cursor: "pointer", px: 1.75, py: 0.75, borderRadius: "999px", fontSize: 14, fontWeight: 550, bgcolor: s.field, transition: "background-color var(--go-fast)", "&:hover": { bgcolor: "action.selected" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" } }}>
              {c.label}
            </Box>
          ))}
        </Box>
      )}
      {recent.length > 0 && (
        <>
          <SectionTitle action={<SeeAll onClick={openRecent} />}>Pick up where you left off</SectionTitle>
          {s.desk ? (
            <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 1.5 }}>
              {recent.map(({ file, why }) => <FileTile key={file.key} file={file} sub={why} />)}
            </Box>
          ) : (
            <Box sx={{ display: "grid" }}>{recent.map(({ file, why }) => <FileLine key={file.key} file={file} sub={why} />)}</Box>
          )}
        </>
      )}
      {folders.length > 0 && (
        <Box sx={{ display: "grid", gridTemplateColumns: s.desk ? "repeat(auto-fill, minmax(150px, 1fr))" : "repeat(2, minmax(0, 1fr))", gap: 1.25, mt: 2.5 }}>
          {folders.slice(0, 6).map((f) => <FolderChip key={f.path} path={f.path} />)}
        </Box>
      )}
      {!live.length && <EmptyLibrary />}
    </Box>
  );
}

const HOMES: Record<HomeLayout, () => React.ReactElement> = { drive: DriveHome, dashboard: DashboardHome, types: TypesHome, search: SearchHome };

/** The home screen for the chosen layout. `notices` are the app's banners (update, unfinished uploads, errors). */
export function HomeScreen({ notices }: { notices?: React.ReactNode }) {
  const layout = useSettings((s) => s.layout);
  const desk = useUI((s) => s.desk);
  const Body = HOMES[layout] || DriveHome;
  return (
    <Box key={layout} data-testid="home" data-layout={layout}
      sx={{ ...(desk ? { maxWidth: 1180, mx: "auto" } : { px: 2, pb: 18, pt: "max(8px, env(safe-area-inset-top))", maxWidth: 720, mx: "auto" }), animation: "homeIn var(--go-mid) both", "@media (prefers-reduced-motion: reduce)": { animation: "none" } }}
      onClick={desk ? (e) => e.target === e.currentTarget && setUI({ selected: [] }) : undefined}>
      <style>{"@keyframes homeIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}"}</style>
      {!desk && <PhoneHeader title={layout === "search" ? <Box sx={{ flex: 1 }}><Typography fontWeight={800} fontSize={20}>Nimbus</Typography></Box> : undefined} />}
      {notices && <Box sx={{ mt: desk ? 0 : 1.5 }}>{notices}</Box>}
      {layout !== "search" && <Box sx={{ mt: desk ? 0 : 1.5, "&:empty": { display: "none" } }}><MemoriesRow /></Box>}
      <Body />
    </Box>
  );
}

