// The details pane, the right-click menu and the floating bar for selected files.
import { LinkRounded,
  AddRounded, CloseRounded, ContentCopyRounded, DeleteForeverRounded, DeleteRounded, DownloadRounded, DriveFileMoveRounded,
  EditRounded, LocalOfferRounded, OpenInNewRounded, RestoreFromTrashRounded, SendRounded, ShareRounded, StarBorderRounded,
  ArchiveRounded, PhotoLibraryRounded, OfflinePinRounded, InfoOutlined, MoreHorizRounded, CreateNewFolderRounded, RotateRightRounded,
} from "@mui/icons-material";
import { Box, Button, Chip, Divider, IconButton, LinearProgress, ListItemIcon, Menu, MenuItem, Switch, Tooltip, Typography } from "@mui/material";
import { useState } from "react";
import { useLibrary, versionsOf } from "../../core/library";
import { baseName } from "../../core/meta";
import { useOffline } from "../../core/offline";
import type { CloudFile } from "../../core/types";
import { WorkspacesRounded } from "@mui/icons-material";
import { spacesAvailable } from "../../core/spaces";
import { actAddToSpace,
  actCopy, actDelete, actDeleteForever, actDownload, actFavorite, actFavoriteMany, actKeepOffline, actMove, actRemoveOffline,
  actDeleteFolder, actRename, actRenameFolder, actRestore, actRotate, actShare, actZip,
} from "../actions";
import { createFolder } from "../../core/library";
import { joinPath } from "../../core/meta";
import { fileActions } from "../FileSheet";
import { fmtDate, fmtSize, fmtTime } from "../common";
import { busy, openFolder, prompt, setUI, useUI } from "../store";
import { EASE_OUT } from "../../core/motion";
import { openFile } from "../viewers/open";
import { deviceWord } from "./data";
import { CAT_ICON, MiniThumb, catColors, typeName, useDesk, useNearScreen, useSharp, useTight } from "./parts";
import { useTheme } from "@mui/material";
import { placeTitle } from "./TopBar";

export const DETAILS_W = 340;

/** Selected files, looked up live so the pane follows renames, stars and moves. */
export function useSelectedFiles(): CloudFile[] {
  const keys = useUI((s) => s.selected);
  const files = useLibrary((s) => s.files);
  const vault = useLibrary((s) => s.vaultFiles);
  if (!keys.length) return [];
  const by = new Map([...files, ...vault].map((f) => [f.key, f]));
  return keys.map((k) => by.get(k)).filter(Boolean) as CloudFile[];
}

function Row({ k, v, onClick }: { k: string; v: React.ReactNode; onClick?: () => void }) {
  const d = useDesk();
  return (
    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2, py: 1.1, borderBottom: 1, borderColor: d.line, fontSize: 13.5 }}>
      <Box sx={{ color: "text.secondary", flexShrink: 0 }}>{k}</Box>
      <Box component={onClick ? "button" : "div"} onClick={onClick}
        sx={{ all: onClick ? "unset" : undefined, cursor: onClick ? "pointer" : "default", textAlign: "right", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500, "&:hover": onClick ? { color: "primary.main" } : undefined }}>
        {v}
      </Box>
    </Box>
  );
}

function BigAction({ icon, label, onClick, disabled }: { icon: React.ReactNode; label: string; onClick: () => void; disabled?: boolean }) {
  const d = useDesk();
  return (
    <Box component="button" onClick={onClick} disabled={disabled}
      sx={{ all: "unset", flex: 1, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.45 : 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 0.5, py: 1.25, borderRadius: "12px", bgcolor: d.card, border: 1, borderColor: d.line, fontSize: 12.5, fontWeight: 500,
        "&:hover": disabled ? undefined : { bgcolor: d.cardHover }, "& svg": { fontSize: 20 } }}>
      {icon}
      {label}
    </Box>
  );
}

function Preview({ file }: { file: CloudFile }) {
  const [ref, near] = useNearScreen<HTMLDivElement>("0px");
  const url = useSharp(file, near, DETAILS_W - 40);
  const dark = useTheme().palette.mode === "dark";
  const { fg, bg } = catColors(file.category, dark);
  const Icon = CAT_ICON[file.category];
  const turned = file.rot === 90 || file.rot === 270;
  const w = turned ? file.media?.h : file.media?.w, h = turned ? file.media?.w : file.media?.h;
  const ratio = w && h ? Math.min(1.6, Math.max(0.7, w / h)) : file.category === "photo" || file.category === "video" ? 4 / 3 : 1.6;
  return (
    <Box ref={ref} onDoubleClick={() => openFile(file)} sx={{ position: "relative", aspectRatio: String(ratio), borderRadius: "14px", overflow: "hidden", bgcolor: url ? "action.hover" : bg, display: "grid", placeItems: "center", cursor: "zoom-in" }}>
      {url ? <Box component="img" src={url} alt="" sx={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <Icon sx={{ fontSize: 64, color: fg }} />}
    </Box>
  );
}

function One({ file }: { file: CloudFile }) {
  const offline = useOffline((s) => s.keys.has(file.key));
  const saving = useOffline((s) => s.saving[file.key]);
  const backend = useLibrary((s) => s.backend);
  const trash = !!file.trashed;
  const turned = file.rot === 90 || file.rot === 270;
  const dims = file.media?.w && file.media?.h ? (turned ? `${file.media.h} × ${file.media.w}` : `${file.media.w} × ${file.media.h}`) : "";
  return (
    <Box data-testid="details-one">
      <Preview file={file} />
      <Typography fontWeight={700} fontSize={17} sx={{ mt: 2, wordBreak: "break-word" }} data-testid="details-name">{file.name}</Typography>
      <Typography fontSize={13.5} color="text.secondary" sx={{ mt: 0.25 }}>
        {[typeName(file), fmtSize(file.size), dims].filter(Boolean).join(" · ")}
      </Typography>
      {!file.vault && !trash && (
        <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap", mt: 1.5 }}>
          {file.tags.map((t) => <Chip key={t} label={`#${t}`} size="small" color="primary" variant="outlined" onClick={() => setUI({ tagTarget: [file] })} />)}
          <Chip label="tag" icon={<AddRounded />} size="small" variant="outlined" onClick={() => setUI({ tagTarget: [file] })} sx={{ borderStyle: "dashed", color: "text.secondary" }} aria-label="Add tags & note" />
        </Box>
      )}
      {file.note && <Typography fontSize={13.5} sx={{ mt: 1.25, whiteSpace: "pre-wrap" }}>{file.note}</Typography>}
      <Box sx={{ mt: 1.5 }}>
        <Row k="Folder" v={file.vault ? "Private vault" : file.folder === "/" ? "All files" : baseName(file.folder)} onClick={file.vault || trash ? undefined : () => openFolder(file.folder)} />
        {file.taken && <Row k="Taken" v={new Date(file.taken).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} />}
        <Row k="Uploaded" v={new Date(file.date).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} />
        {file.category === "video" && !!file.media?.dur && <Row k="Length" v={fmtTime(file.media.dur)} />}
        {!file.vault && !trash && versionsOf(file).length > 0 && <Row k="Versions" v={`${versionsOf(file).length} earlier · View`} onClick={() => setUI({ historyOf: file })} />}
        {file.partCount > 1 && <Row k="Stored as" v={`${file.partCount} parts${file.missing.length ? ` · ${file.missing.length} missing` : ""}`} />}
        {trash && <Row k="Deleted" v={fmtDate(file.trashed!)} />}
        <Row k="Stored in" v={backend?.kind === "demo" ? "Demo storage" : backend?.destinationLabel() || "Telegram"} />
      </Box>
      {trash ? (
        <Box sx={{ display: "flex", gap: 1, mt: 2 }}>
          <BigAction icon={<RestoreFromTrashRounded />} label="Restore" onClick={() => actRestore([file])} />
          <BigAction icon={<DeleteForeverRounded />} label="Delete forever" onClick={() => actDeleteForever([file])} />
        </Box>
      ) : (
        <>
          <Box sx={{ display: "flex", gap: 1, mt: 2 }}>
            <BigAction icon={<ShareRounded />} label="Share" onClick={() => actShare(file)} />
            {!file.vault && <BigAction icon={<SendRounded />} label="Send to chat" onClick={() => setUI({ sendTarget: [file] })} />}
            <BigAction icon={<DownloadRounded />} label="Download" onClick={() => actDownload([file])} />
          </Box>
          <Box sx={{ mt: 1.5 }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", py: 0.5 }}>
              <Typography fontSize={14}>Keep offline on {deviceWord()}</Typography>
              <Switch checked={offline || saving !== undefined} disabled={saving !== undefined} onChange={() => (offline ? actRemoveOffline([file]) : actKeepOffline([file]))} inputProps={{ "aria-label": "Keep offline" }} />
            </Box>
            {saving !== undefined && <LinearProgress variant="determinate" value={saving * 100} sx={{ height: 4, mb: 1 }} />}
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", py: 0.5 }}>
              <Typography fontSize={14}>Favorite</Typography>
              <Switch checked={file.fav} onChange={() => actFavorite(file)} inputProps={{ "aria-label": "Favorite" }} />
            </Box>
          </Box>
          <Divider sx={{ my: 1.5 }} />
          <Box sx={{ display: "flex", gap: 0.5 }}>
            <Tooltip title="Open"><IconButton onClick={() => openFile(file)} aria-label="Open"><OpenInNewRounded fontSize="small" /></IconButton></Tooltip>
            <Tooltip title="Rename"><IconButton onClick={() => actRename(file)} aria-label="Rename"><EditRounded fontSize="small" /></IconButton></Tooltip>
            {!file.vault && <Tooltip title="Move to…"><IconButton onClick={() => actMove([file])} aria-label="Move"><DriveFileMoveRounded fontSize="small" /></IconButton></Tooltip>}
            <Tooltip title="File info"><IconButton onClick={() => setUI({ viewer: { kind: "info", file } })} aria-label="File info"><InfoOutlined fontSize="small" /></IconButton></Tooltip>
            <Box sx={{ flex: 1 }} />
            <Tooltip title={file.vault ? "Delete forever" : "Move to trash"}>
              <IconButton onClick={() => (file.vault ? actDeleteForever([file]) : actDelete([file]))} aria-label="Delete" sx={{ color: "error.main" }}><DeleteRounded fontSize="small" /></IconButton>
            </Tooltip>
          </Box>
        </>
      )}
    </Box>
  );
}

function Many({ files }: { files: CloudFile[] }) {
  const total = files.reduce((s, f) => s + f.size, 0);
  const trash = files.every((f) => f.trashed);
  return (
    <Box data-testid="details-many">
      <Box sx={{ position: "relative", height: 150, mb: 2 }}>
        {files.slice(0, 3).reverse().map((f, i, arr) => (
          <Box key={f.key} sx={{ position: "absolute", left: "50%", top: 10 + (arr.length - 1 - i) * 8, transform: `translateX(-50%) rotate(${(i - (arr.length - 1) / 2) * 6}deg)`, boxShadow: 6, borderRadius: "14px" }}>
            <MiniThumb file={f} size={118} radius={14} />
          </Box>
        ))}
      </Box>
      <Typography fontWeight={700} fontSize={17} textAlign="center">{files.length} files selected</Typography>
      <Typography fontSize={13.5} color="text.secondary" textAlign="center" sx={{ mt: 0.25 }}>{fmtSize(total)} in total</Typography>
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 1, mt: 2.5 }}>
        {trash ? (
          <>
            <BigAction icon={<RestoreFromTrashRounded />} label="Restore" onClick={() => actRestore(files)} />
            <BigAction icon={<DeleteForeverRounded />} label="Delete" onClick={() => actDeleteForever(files)} />
          </>
        ) : (
          <>
            <BigAction icon={<DownloadRounded />} label="Download" onClick={() => actDownload(files)} />
            {!files.some((f) => f.vault) && <BigAction icon={<SendRounded />} label="Send" onClick={() => setUI({ sendTarget: files })} />}
            {!files.some((f) => f.vault) && <BigAction icon={<DriveFileMoveRounded />} label="Move" onClick={() => actMove(files)} />}
            {!files.some((f) => f.vault) && spacesAvailable() && <BigAction icon={<WorkspacesRounded />} label="To a space" onClick={() => actAddToSpace(files)} />}
            <BigAction icon={<StarBorderRounded />} label="Favorite" onClick={() => actFavoriteMany(files)} />
            {!files.some((f) => f.vault) && <BigAction icon={<LocalOfferRounded />} label="Tag" onClick={() => setUI({ tagTarget: files })} />}
            <BigAction icon={<DeleteRounded />} label="Delete" onClick={() => (files.some((f) => f.vault) ? actDeleteForever(files) : actDelete(files))} />
          </>
        )}
      </Box>
    </Box>
  );
}

function Nothing() {
  const s = useUI();
  return (
    <Box sx={{ textAlign: "center", pt: 6, px: 2, color: "text.secondary" }} data-testid="details-none">
      <InfoOutlined sx={{ fontSize: 40, opacity: 0.6 }} />
      <Typography fontWeight={600} color="text.primary" sx={{ mt: 1 }}>{placeTitle(s)}</Typography>
      <Typography fontSize={13.5} sx={{ mt: 0.75 }}>Select a file to see its details here. Double-click to open it, right-click for more.</Typography>
    </Box>
  );
}

export function DetailsPane({ over }: { /** Over the files, in a narrow window. */ over?: boolean }) {
  const d = useDesk();
  const files = useSelectedFiles();
  return (
    <Box component="aside" aria-label="Details" data-testid="details-pane"
      sx={{ width: DETAILS_W, flexShrink: 0, height: "100%", overflowY: "auto", bgcolor: d.pane, borderLeft: 1, borderColor: d.line, p: 2.5, scrollbarWidth: "thin",
        ...(over && { position: "absolute", top: 0, right: 0, zIndex: 8, maxWidth: "100%", boxShadow: "-12px 0 32px rgba(0,0,0,.28)", animation: `paneIn .24s ${EASE_OUT} both`,
          "@keyframes paneIn": { from: { transform: "translateX(40px)", opacity: 0 }, to: { transform: "none", opacity: 1 } }, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }) }}>
      {files.length === 1 ? <One file={files[0]} /> : files.length > 1 ? <Many files={files} /> : <Nothing />}
    </Box>
  );
}

/** Right-click menu: the phone's action sheet for one file, bulk actions for several. */
export function ContextMenu() {
  const ctx = useUI((s) => s.ctx);
  const files = useLibrary((s) => s.files);
  const vault = useLibrary((s) => s.vaultFiles);
  const offlineKeys = useOffline((s) => s.keys);
  const saving = useOffline((s) => s.saving);
  if (!ctx) return null;
  const by = new Map([...files, ...vault].map((f) => [f.key, f]));
  const list = ctx.keys.map((k) => by.get(k)).filter(Boolean) as CloudFile[];
  const close = () => setUI({ ctx: null });
  const run = (fn: () => any) => () => {
    close();
    fn();
  };
  if (!list.length) return null;
  const trash = list.every((f) => f.trashed);
  const isVault = list.some((f) => f.vault);
  let items: { icon: React.ReactNode; label: string; run: () => any; danger?: boolean; disabled?: boolean; divider?: boolean }[];
  if (trash) {
    items = [
      { icon: <RestoreFromTrashRounded />, label: list.length > 1 ? `Restore ${list.length} files` : "Restore", run: () => actRestore(list) },
      { icon: <DeleteForeverRounded />, label: "Delete forever", run: () => actDeleteForever(list), danger: true },
    ];
  } else if (list.length === 1) {
    items = fileActions(list[0], offlineKeys.has(list[0].key), saving[list[0].key]);
  } else {
    items = [
      { icon: <DownloadRounded />, label: `Download ${list.length} files`, run: () => actDownload(list) },
      ...(isVault ? [] : [
        { icon: <SendRounded />, label: "Send to a Telegram chat", run: () => setUI({ sendTarget: list }) },
        { icon: <OfflinePinRounded />, label: "Keep offline", run: () => actKeepOffline(list) },
        { icon: <StarBorderRounded />, label: "Add to favorites", run: () => actFavoriteMany(list) },
        ...(list.every((f) => f.category === "photo") ? [{ icon: <RotateRightRounded />, label: "Rotate right", run: () => actRotate(list, 90) }] : []),
        { icon: <LocalOfferRounded />, label: "Add tags", run: () => setUI({ tagTarget: list }) },
        { icon: <EditRounded />, label: "Rename…", run: () => setUI({ renameMany: list }) },
        { icon: <DriveFileMoveRounded />, label: "Move to…", run: () => actMove(list) },
        { icon: <ContentCopyRounded />, label: "Copy to…", run: () => actCopy(list) },
        ...(spacesAvailable() ? [{ icon: <WorkspacesRounded />, label: "Add to a shared space…", run: () => actAddToSpace(list) }] : []),
        { icon: <ArchiveRounded />, label: "Compress to ZIP", run: () => actZip(list, list[0].folder) },
      ]),
      { icon: <DeleteRounded />, label: isVault ? "Delete forever" : "Move to trash", run: () => (isVault ? actDeleteForever(list) : actDelete(list)), danger: true },
    ];
  }
  return (
    <Menu open onClose={close} anchorReference="anchorPosition" anchorPosition={{ top: ctx.y, left: ctx.x }} data-testid="context-menu"
      slotProps={{ paper: { sx: { maxHeight: "80vh" } } }} onContextMenu={(e) => { e.preventDefault(); close(); }}>
      {items.map((it, i) => [
        it.danger && i > 0 ? <Divider key={`d${i}`} /> : null,
        <MenuItem key={it.label} onClick={run(it.run)} disabled={it.disabled} sx={{ color: it.danger ? "error.main" : undefined }}>
          <ListItemIcon sx={{ color: it.danger ? "error.main" : undefined, "& svg": { fontSize: 19 } }}>{it.icon}</ListItemIcon>
          {it.label}
        </MenuItem>,
      ])}
    </Menu>
  );
}

/** Right-click on a folder: open, rename, new folder inside, delete. */
export function openFolderMenu(e: React.MouseEvent, path: string) {
  e.preventDefault();
  e.stopPropagation();
  setUI({ fctx: { x: e.clientX, y: e.clientY, path } });
}

export function FolderMenu() {
  const fctx = useUI((s) => s.fctx);
  if (!fctx) return null;
  const close = () => setUI({ fctx: null });
  const run = (fn: () => any) => () => {
    close();
    fn();
  };
  const special = fctx.path === "/Quick Save";
  return (
    <Menu open onClose={close} anchorReference="anchorPosition" anchorPosition={{ top: fctx.y, left: fctx.x }} data-testid="folder-menu" onContextMenu={(e) => { e.preventDefault(); close(); }}>
      <MenuItem onClick={run(() => openFolder(fctx.path))}><ListItemIcon><OpenInNewRounded fontSize="small" /></ListItemIcon>Open</MenuItem>
      <MenuItem onClick={run(async () => {
        const name = await prompt("New folder", "Folder name", "", { ok: "Create" });
        if (name?.trim()) await busy("Creating folder…", () => createFolder(joinPath(fctx.path, name.replace(/\//g, "-"))));
      })}><ListItemIcon><CreateNewFolderRounded fontSize="small" /></ListItemIcon>New folder inside</MenuItem>
      {!special && <MenuItem onClick={run(() => actRenameFolder(fctx.path))}><ListItemIcon><EditRounded fontSize="small" /></ListItemIcon>Rename</MenuItem>}
      {!special && <MenuItem onClick={run(() => setUI({ linkFolder: fctx.path }))}><ListItemIcon><LinkRounded fontSize="small" /></ListItemIcon>Upload link…</MenuItem>}
      {!special && <MenuItem onClick={run(() => setUI({ albumFolder: fctx.path }))}><ListItemIcon><PhotoLibraryRounded fontSize="small" /></ListItemIcon>Album link…</MenuItem>}
      {!special && <Divider />}
      {!special && <MenuItem onClick={run(() => actDeleteFolder(fctx.path))} sx={{ color: "error.main" }}><ListItemIcon sx={{ color: "error.main" }}><DeleteRounded fontSize="small" /></ListItemIcon>Delete folder</MenuItem>}
    </Menu>
  );
}

/** Floating bar while files are selected (photos, and folders without the details pane). */
export function SelectionBar() {
  const files = useSelectedFiles();
  const [more, setMore] = useState<HTMLElement | null>(null);
  const tight = useTight();
  if (!files.length) return null;
  const trash = files.every((f) => f.trashed);
  const isVault = files.some((f) => f.vault);
  // Only the icons in a narrow window: the names stay for screen readers and as tooltips.
  const btn = { color: "text.primary", px: 1.5, minHeight: 38, fontWeight: 600, ...(tight && { minWidth: 40, px: 1, fontSize: 0, "& .MuiButton-startIcon": { m: 0 }, "& svg": { fontSize: "22px !important" } }) };
  return (
    <Box data-testid="selection-bar" onClick={(e) => e.stopPropagation()}
      sx={{ position: "absolute", left: "50%", bottom: 24, transform: "translateX(-50%)", zIndex: 20, display: "flex", alignItems: "center", gap: 0.5, pl: 1, pr: 0.75, py: 0.75, borderRadius: "16px", bgcolor: "background.paper", border: 1, borderColor: "divider", boxShadow: "0 12px 40px rgba(0,0,0,.35)", whiteSpace: "nowrap" }}>
      <Tooltip title="Clear selection"><IconButton size="small" onClick={() => setUI({ selected: [], anchor: null })} aria-label="Clear selection"><CloseRounded fontSize="small" /></IconButton></Tooltip>
      <Typography fontWeight={700} fontSize={14.5} sx={{ px: 1 }}>{files.length} selected</Typography>
      {trash ? (
        <>
          <Button sx={btn} startIcon={<RestoreFromTrashRounded />} onClick={() => actRestore(files)}>Restore</Button>
          <Button sx={{ ...btn, color: "error.main" }} startIcon={<DeleteForeverRounded />} onClick={() => actDeleteForever(files)}>Delete forever</Button>
        </>
      ) : (
        <>
          <Button sx={btn} title={tight ? "Download" : undefined} startIcon={<DownloadRounded />} onClick={() => actDownload(files)}>Download</Button>
          {files.length === 1 && <Button sx={btn} title={tight ? "Share" : undefined} startIcon={<ShareRounded />} onClick={() => actShare(files[0])}>Share</Button>}
          {!isVault && <Button sx={btn} title={tight ? "Move" : undefined} startIcon={<DriveFileMoveRounded />} onClick={() => actMove(files)}>Move</Button>}
          <Tooltip title="More"><IconButton onClick={(e) => setMore(e.currentTarget)} aria-label="More actions"><MoreHorizRounded /></IconButton></Tooltip>
          <Tooltip title={isVault ? "Delete forever" : "Move to trash"}><IconButton onClick={() => (isVault ? actDeleteForever(files) : actDelete(files))} aria-label="Delete"><DeleteRounded /></IconButton></Tooltip>
          {!isVault && <Button variant="contained" title={tight ? "Send to chat" : undefined} startIcon={<SendRounded />} onClick={() => setUI({ sendTarget: files })} sx={{ ...(tight && { ...btn, color: undefined }), ml: 0.5 }}>Send to chat</Button>}
        </>
      )}
      <Menu anchorEl={more} open={!!more} onClose={() => setMore(null)} anchorOrigin={{ vertical: "top", horizontal: "center" }} transformOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <MenuItem onClick={() => { setMore(null); actFavoriteMany(files); }}><ListItemIcon><StarBorderRounded fontSize="small" /></ListItemIcon>Favorite</MenuItem>
        {files.every((f) => f.category === "photo") && <MenuItem onClick={() => { setMore(null); actRotate(files, 90); }}><ListItemIcon><RotateRightRounded fontSize="small" /></ListItemIcon>Rotate right</MenuItem>}
        {!isVault && <MenuItem onClick={() => { setMore(null); setUI({ tagTarget: files }); }}><ListItemIcon><LocalOfferRounded fontSize="small" /></ListItemIcon>Add tags</MenuItem>}
        {files.length > 1 && <MenuItem onClick={() => { setMore(null); setUI({ renameMany: files }); }}><ListItemIcon><EditRounded fontSize="small" /></ListItemIcon>Rename…</MenuItem>}
        {!isVault && <MenuItem onClick={() => { setMore(null); actKeepOffline(files); }}><ListItemIcon><OfflinePinRounded fontSize="small" /></ListItemIcon>Keep offline</MenuItem>}
        {!isVault && <MenuItem onClick={() => { setMore(null); actCopy(files); }}><ListItemIcon><ContentCopyRounded fontSize="small" /></ListItemIcon>Copy to…</MenuItem>}
        {!isVault && <MenuItem onClick={() => { setMore(null); actZip(files, files[0].folder); }}><ListItemIcon><ArchiveRounded fontSize="small" /></ListItemIcon>Compress to ZIP</MenuItem>}
      </Menu>
    </Box>
  );
}
