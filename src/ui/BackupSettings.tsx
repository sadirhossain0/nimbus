// Settings → Folder backup (Windows/Mac app only).
import { BackupRounded, MonitorHeartRounded, DeleteOutlineRounded, FolderRounded, PauseRounded, PlayArrowRounded, SyncRounded } from "@mui/icons-material";
import { Alert, Box, Button, CircularProgress, IconButton, ListItem, Tooltip, Typography } from "@mui/material";
import { useEffect } from "react";
import { addBackup, backupAvailable, removeBackup, runBackup, skippedNote, startBackups, updateBackup, useBackups, type Backup, type BackupStatus } from "../core/backup";
import { useLibrary } from "../core/library";
import { trayAvailable, useTray } from "../core/tray";
import { fmtDate } from "./common";
import { confirm, notify, notifyError, prompt, setUI } from "./store";

function statusText(s: BackupStatus | undefined, b: Backup) {
  if (b.paused) return "Paused";
  if (!s) return "Waiting to start";
  if (s.state === "error") return s.error || "Something went wrong";
  if (s.state === "scanning") return "Looking for new and changed files…";
  if (s.state === "uploading") return `Uploading ${s.left} file${s.left === 1 ? "" : "s"}…`;
  return s.last ? `Up to date · ${s.total} file${s.total === 1 ? "" : "s"} · checked ${fmtDate(s.last)}` : "Up to date";
}

function Row({ b }: { b: Backup }) {
  const s = useBackups((x) => x.status[b.id]);
  const busy = s?.state === "scanning" || s?.state === "uploading";
  return (
    <ListItem sx={{ alignItems: "flex-start", gap: 1.5 }} data-testid="backup-row">
      <FolderRounded color="primary" sx={{ mt: 0.25 }} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography fontWeight={600} noWrap title={b.dir}>{b.dir}</Typography>
        <Typography variant="body2" color="text.secondary" noWrap>→ Nimbus: {b.cloud}</Typography>
        <Typography variant="body2" sx={{ mt: 0.25, display: "flex", alignItems: "center", gap: 0.75, color: s?.state === "error" ? "error.main" : "text.secondary" }} data-testid="backup-status">
          {busy && <CircularProgress size={12} />}{statusText(s, b)}
        </Typography>
        {!b.paused && skippedNote(s?.skipped) && (
          <Typography variant="body2" sx={{ mt: 0.25, color: "warning.main" }} data-testid="backup-skipped">{skippedNote(s?.skipped)}</Typography>
        )}
      </Box>
      <Tooltip title="Back up now"><span><IconButton onClick={() => runBackup(b.id)} disabled={busy || b.paused} aria-label="Back up now"><SyncRounded /></IconButton></span></Tooltip>
      <Tooltip title={b.paused ? "Resume" : "Pause"}><IconButton onClick={() => updateBackup(b.id, { paused: !b.paused })} aria-label={b.paused ? "Resume backup" : "Pause backup"}>{b.paused ? <PlayArrowRounded /> : <PauseRounded />}</IconButton></Tooltip>
      <Tooltip title="Stop backing up this folder"><IconButton aria-label="Remove backup" onClick={async () => {
        if (await confirm("Stop backing up this folder?", "Files already in Nimbus stay there. Nothing on this computer is touched.", "Stop backing up")) await removeBackup(b.id);
      }}><DeleteOutlineRounded /></IconButton></Tooltip>
    </ListItem>
  );
}

export function BackupSettings() {
  const list = useBackups((s) => s.list);
  const keep = useTray((s) => s.keep);
  const demo = useLibrary((s) => s.backend?.kind === "demo") && localStorage.getItem("nimbus-backup-demo") !== "1";
  useEffect(() => {
    startBackups();
  }, []);
  if (!backupAvailable()) return null;
  return (
    <>
      <ListItem>
        <Typography variant="body2" color="text.secondary">
          Files in these folders are uploaded to Nimbus and kept up to date: new files are added, and a changed file is uploaded as a
          new version (the old one stays in Version history). Deleting or moving files on this computer doesn't change Nimbus.
          Backup runs while Nimbus is open{!trayAvailable() ? "." : keep ? ", also with its window closed." : ". To keep it going with the window closed, turn on “Keep running” below."}
        </Typography>
      </ListItem>
      {demo && <ListItem><Alert severity="info" sx={{ width: "100%" }}>Folder backup is off in demo mode: sign in with Telegram to use it.</Alert></ListItem>}
      {list.map((b) => <Row key={b.id} b={b} />)}
      <ListItem>
        <Button variant="outlined" startIcon={<BackupRounded />} data-testid="backup-add" disabled={demo} onClick={async () => {
          const b = await addBackup().catch((e) => void notifyError(e, "Couldn't add that folder"));
          if (!b) return;
          const cloud = await prompt("Back up into", "Folder in Nimbus", b.cloud, { ok: "Save", message: "Where the files go in Nimbus. Sub-folders are kept." });
          if (cloud && cloud.trim() && cloud.trim() !== b.cloud) await updateBackup(b.id, { cloud: cloud.trim().startsWith("/") ? cloud.trim() : "/" + cloud.trim() });
          notify(`Backing up “${b.name}”`);
        }}>Back up a folder…</Button>
        {list.length > 0 && <Button sx={{ ml: 1 }} startIcon={<MonitorHeartRounded />} data-testid="backup-health" onClick={() => setUI({ backupHealth: true })}>Backup health</Button>}
      </ListItem>
    </>
  );
}
