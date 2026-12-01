// Version history: the current file and its earlier versions (open, download, restore, delete).
import { DeleteOutlineRounded, DownloadRounded, HistoryRounded, OpenInNewRounded, RestoreRounded } from "@mui/icons-material";
import { Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Tooltip, Typography } from "@mui/material";
import { deleteForever, restoreVersion, useLibrary, versionsOf } from "../core/library";
import type { CloudFile } from "../core/types";
import { actDownload } from "./actions";
import { fmtSize } from "./common";
import { busyOk, confirm, notify, setUI, useUI } from "./store";
import { openFile } from "./viewers/open";

const when = (ms: number) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export function VersionsDialog() {
  const target = useUI((s) => s.historyOf);
  // Follow the live file (it changes when a version is restored).
  const current = useLibrary((s) => (target ? s.files.find((f) => f.key === target.key || (target.lineage && f.lineage === target.lineage)) : undefined));
  useLibrary((s) => s.versions);
  if (!target) return null;
  const close = () => setUI({ historyOf: null });
  const file = current || target;
  const versions = versionsOf(file);
  const row = (f: CloudFile, label: React.ReactNode, actions: React.ReactNode) => (
    <Box key={f.key} data-testid="version-row" sx={{ display: "flex", alignItems: "center", gap: 1.5, py: 1.25, borderBottom: 1, borderColor: "divider" }}>
      <HistoryRounded color="action" />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography fontWeight={600} fontSize={14.5} noWrap>{label}</Typography>
        <Typography fontSize={13} color="text.secondary" noWrap>Uploaded {when(f.date)} · {fmtSize(f.size)}</Typography>
      </Box>
      {actions}
    </Box>
  );
  return (
    <Dialog open onClose={close} fullWidth maxWidth="sm" data-testid="versions-dialog">
      <DialogTitle sx={{ pb: 0.5 }}>Version history</DialogTitle>
      <DialogContent>
        <Typography color="text.secondary" fontSize={14} sx={{ mb: 1 }} noWrap>{file.name}</Typography>
        {row(file, <>Current version <Chip size="small" label="Current" color="primary" variant="outlined" sx={{ ml: 0.5 }} /></>, null)}
        {versions.map((v) => row(v, `Replaced ${when(v.old!)}`, (
          <Box sx={{ display: "flex" }}>
            <Tooltip title="Open"><IconButton onClick={() => openFile(v, [v])} aria-label="Open version"><OpenInNewRounded fontSize="small" /></IconButton></Tooltip>
            <Tooltip title="Download"><IconButton onClick={() => actDownload([v])} aria-label="Download version"><DownloadRounded fontSize="small" /></IconButton></Tooltip>
            <Tooltip title="Make this the current version"><IconButton aria-label="Restore version" onClick={async () => {
              if (await busyOk("Restoring the earlier version…", () => restoreVersion(v, file))) notify("Earlier version restored. The one before is kept in the history.");
            }}><RestoreRounded fontSize="small" /></IconButton></Tooltip>
            <Tooltip title="Delete this version"><IconButton aria-label="Delete version" onClick={async () => {
              if (!(await confirm("Delete this version?", "It will be deleted from Telegram. This can't be undone.", "Delete", true))) return;
              setUI({ historyOf: file });
              if (await busyOk("Deleting…", () => deleteForever([v]))) notify("Version deleted");
            }}><DeleteOutlineRounded fontSize="small" /></IconButton></Tooltip>
          </Box>
        )))}
        {!versions.length && <Typography color="text.secondary" sx={{ py: 2 }}>No earlier versions. When you upload a file with the same name here and choose Replace, the current one is kept here.</Typography>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}><Button onClick={close}>Close</Button></DialogActions>
    </Dialog>
  );
}
