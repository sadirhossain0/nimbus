import { TuneRounded, WorkspacesRounded } from "@mui/icons-material";
import { spacesAvailable } from "../core/spaces";
import {
  ArchiveRounded, ContentCopyRounded, ContentCutRounded, DeleteRounded, DownloadRounded, DriveFileMoveRounded,
  EditRounded, InfoRounded, OpenInNewRounded, ShareRounded, StarBorderRounded, StarRounded, LocalOfferRounded,
  OfflinePinRounded, CloudOffRounded, SendRounded, HistoryRounded, RotateRightRounded,
} from "@mui/icons-material";
import { Box, Chip, Drawer, List, ListItemButton, ListItemIcon, ListItemText, Typography } from "@mui/material";
import { useLibrary, versionsOf } from "../core/library";
import { useOffline } from "../core/offline";
import { actAddToSpace, actClipboard, actCopy, actDelete, actDeleteForever, actDownload, actFavorite, actKeepOffline, actMove, actRemoveOffline, actRename, actRotate, actShare, actZip } from "./actions";
import { FileThumb, fileSecondary } from "./common";
import { setUI, useUI } from "./store";
import type { CloudFile } from "../core/types";
import { openFile } from "./viewers/open";

export interface FileAction {
  icon: React.ReactNode;
  label: string;
  run: () => any;
  disabled?: boolean;
  danger?: boolean;
}

/** Everything you can do with one file (the phone's action sheet and the desktop's right-click menu). */
export function fileActions(file: CloudFile, offline: boolean, saving: number | undefined): FileAction[] {
  const items: FileAction[] = [
    { icon: <OpenInNewRounded />, label: "Open", run: () => openFile(file) },
    { icon: <DownloadRounded />, label: "Download to device", run: () => actDownload([file]) },
    { icon: <ShareRounded />, label: "Share", run: () => actShare(file) },
    { icon: <SendRounded />, label: "Send to a Telegram chat", run: () => setUI({ sendTarget: [file] }) },
    offline
      ? { icon: <CloudOffRounded />, label: "Remove offline copy", run: () => actRemoveOffline([file]) }
      : saving !== undefined
        ? { icon: <OfflinePinRounded />, label: `Saving for offline… ${Math.round(saving * 100)}%`, run: () => {}, disabled: true }
        : { icon: <OfflinePinRounded />, label: "Keep offline", run: () => actKeepOffline([file]) },
    { icon: file.fav ? <StarRounded /> : <StarBorderRounded />, label: file.fav ? "Remove from favorites" : "Add to favorites", run: () => actFavorite(file) },
    { icon: <LocalOfferRounded />, label: file.tags.length || file.note ? "Edit tags & note" : "Add tags & note", run: () => setUI({ tagTarget: [file] }) },
    ...(file.category === "photo" ? [{ icon: <RotateRightRounded />, label: "Rotate right", run: () => actRotate([file], 90) }] : []),
    ...(file.category === "photo" && !file.vault ? [{ icon: <TuneRounded />, label: "Edit photo", run: () => setUI({ viewer: { kind: "edit", file } }) }] : []),
    { icon: <EditRounded />, label: "Rename", run: () => actRename(file) },
    { icon: <DriveFileMoveRounded />, label: "Move to…", run: () => actMove([file]) },
    { icon: <ContentCopyRounded />, label: "Copy to…", run: () => actCopy([file]) },
    ...(file.vault || !spacesAvailable() ? [] : [{ icon: <WorkspacesRounded />, label: "Add to a shared space…", run: () => actAddToSpace([file]) }]),
    { icon: <ContentCutRounded />, label: "Cut (paste in another folder)", run: () => actClipboard([file], "cut") },
    { icon: <ArchiveRounded />, label: "Compress to ZIP", run: () => actZip([file], file.folder) },
    ...(versionsOf(file).length ? [{ icon: <HistoryRounded />, label: `Version history (${versionsOf(file).length} earlier)`, run: () => setUI({ historyOf: file }) }] : []),
    { icon: <InfoRounded />, label: "File info", run: () => setUI({ viewer: { kind: "info", file } }) },
    { icon: <DeleteRounded color="error" />, label: "Move to trash", run: () => actDelete([file]), danger: true },
  ];
  // Vault files stay in the vault: no moving, copying or zipping them out as readable files.
  const VAULT_HIDE = ["Move to…", "Copy to…", "Cut (paste in another folder)", "Compress to ZIP", "Move to trash", "Send to a Telegram chat"];
  if (file.vault) {
    items.splice(0, items.length, ...items.filter((it) => !VAULT_HIDE.includes(it.label)),
      { icon: <DeleteRounded color="error" />, label: "Delete forever", run: () => actDeleteForever([file]), danger: true });
  }
  return items;
}

export function FileSheet() {
  const key = useUI((s) => s.sheet?.key);
  const file = useLibrary((s) => s.files.find((f) => f.key === key) || s.vaultFiles.find((f) => f.key === key));
  const offline = useOffline((s) => !!key && s.keys.has(key));
  const saving = useOffline((s) => (key ? s.saving[key] : undefined));
  const close = () => setUI({ sheet: null });
  const run = (fn: () => any) => () => {
    close();
    fn();
  };
  if (!file) return null;
  const items = fileActions(file, offline, saving);
  return (
    <Drawer anchor="bottom" open onClose={close} PaperProps={{ sx: { borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: "85vh", maxWidth: 640, mx: "auto" } }}>
      <Box sx={{ width: 36, height: 4, bgcolor: "divider", borderRadius: 2, mx: "auto", mt: 1.5 }} />
      <Box sx={{ display: "flex", gap: 1.5, alignItems: "center", px: 2.5, pt: 2, pb: 1 }}>
        <FileThumb file={file} size={48} />
        <Box sx={{ minWidth: 0 }}>
          <Typography fontWeight={700} noWrap>{file.name}</Typography>
          <Typography variant="body2" color="text.secondary" noWrap>{file.vault ? fileSecondary(file) + " · 🔒 Vault" : fileSecondary(file, true)}{offline ? " · Offline" : ""}</Typography>
          {file.tags.length > 0 && (
            <Box sx={{ display: "flex", gap: 0.5, flexWrap: "wrap", mt: 0.75 }}>
              {file.tags.map((t) => <Chip key={t} label={`#${t}`} size="small" variant="outlined" />)}
            </Box>
          )}
          {file.note && <Typography variant="body2" sx={{ mt: 0.75, whiteSpace: "pre-wrap" }}>{file.note}</Typography>}
          {file.from && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }} noWrap>Sent by {file.from} through an upload link</Typography>}
        </Box>
      </Box>
      <List sx={{ px: 1, pb: 2 }}>
        {items.map((it) => (
          <ListItemButton key={it.label} onClick={run(it.run)} disabled={it.disabled} sx={{ color: it.danger ? "error.main" : undefined }}>
            <ListItemIcon sx={{ minWidth: 44, color: it.danger ? "error.main" : undefined }}>{it.icon}</ListItemIcon>
            <ListItemText primary={it.label} />
          </ListItemButton>
        ))}
      </List>
    </Drawer>
  );
}
