/** Backup health: one card per backup with how it's doing, recent runs and what to do. */
import CheckCircleRounded from "@mui/icons-material/CheckCircleRounded";
import ErrorRounded from "@mui/icons-material/ErrorRounded";
import HourglassTopRounded from "@mui/icons-material/HourglassTopRounded";
import PauseCircleRounded from "@mui/icons-material/PauseCircleRounded";
import SyncRounded from "@mui/icons-material/SyncRounded";
import WarningRounded from "@mui/icons-material/WarningRounded";
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { useEffect } from "react";
import { runBackup, updateBackup, useBackups, type Backup } from "../core/backup";
import { ago, needsAttention, useHealth, verdict, type Level, type Run, type Verdict } from "../core/backupHealth";
import { CAMERA_ID } from "../core/cameraRoll";
import { setUI, useUI } from "./store";

const ICON: Record<Level, React.ReactNode> = {
  ok: <CheckCircleRounded sx={{ color: "success.main" }} />,
  busy: <SyncRounded color="primary" />,
  waiting: <HourglassTopRounded color="action" />,
  paused: <PauseCircleRounded color="action" />,
  behind: <WarningRounded sx={{ color: "warning.main" }} />,
  stopped: <WarningRounded sx={{ color: "warning.main" }} />,
  problem: <ErrorRounded color="error" />,
};

/** How every backup on this device is doing (for the warning at start and for tests). */
export function allVerdicts(): { b: Backup; v: Verdict }[] {
  const { list, status } = useBackups.getState();
  const byId = useHealth.getState().byId;
  return list.map((b) => ({ b, v: verdict(b, status[b.id], byId[b.id], b.id === CAMERA_ID) }));
}

function runText(r: Run) {
  const parts: string[] = [];
  if (r.up) parts.push(`${r.up} uploaded`);
  if (r.failed) parts.push(`${r.failed} failed`);
  if (r.error) parts.push(r.error);
  else if (r.hold) parts.push(r.hold);
  return parts.join(" · ") || "Nothing new";
}

function Card({ b }: { b: Backup }) {
  const s = useBackups((x) => x.status[b.id]);
  const h = useHealth((x) => x.byId[b.id]);
  const camera = b.id === CAMERA_ID;
  const v = verdict(b, s, h, camera);
  const busy = v.level === "busy";
  return (
    <Box data-testid="health-card" data-level={v.level} sx={{ p: 2, borderRadius: 3, border: 1, borderColor: needsAttention(v) ? (v.level === "problem" ? "error.main" : "warning.main") : "divider", mb: 1.5 }}>
      <Typography variant="body2" color="text.secondary" noWrap title={b.dir}>{camera ? "Camera backup" : b.dir}</Typography>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 0.5 }}>
        {ICON[v.level]}
        <Typography fontWeight={700} data-testid="health-title">{v.title}</Typography>
      </Box>
      <Typography variant="body2" sx={{ mt: 0.5 }} data-testid="health-detail">{v.detail}</Typography>
      {v.fix && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }} data-testid="health-fix">{v.fix}</Typography>}
      {!!h?.runs.length && (
        <Box component="ul" sx={{ m: 0, mt: 1.25, pl: 2.25, color: "text.secondary", fontSize: 13 }} aria-label="Recent backups">
          {h.runs.slice(0, 5).map((r, i) => (
            <li key={i}>{ago(r.at)}: {runText(r)}</li>
          ))}
        </Box>
      )}
      <Box sx={{ display: "flex", gap: 1, mt: 1.5 }}>
        {b.paused ? (
          <Button size="small" variant="contained" onClick={() => updateBackup(b.id, { paused: false })}>Resume</Button>
        ) : (
          <Button size="small" variant={needsAttention(v) ? "contained" : "outlined"} disabled={busy} onClick={() => runBackup(b.id)} data-testid="health-now">Back up now</Button>
        )}
      </Box>
    </Box>
  );
}

export function BackupHealthDialog() {
  const open = useUI((s) => s.backupHealth);
  const list = useBackups((s) => s.list);
  const close = () => setUI({ backupHealth: false });
  if (!open) return null;
  return (
    <Dialog open onClose={close} fullWidth maxWidth="xs" data-testid="health-dialog">
      <DialogTitle>Backup health</DialogTitle>
      <DialogContent>
        {list.length ? list.map((b) => <Card key={b.id} b={b} />) : (
          <Typography color="text.secondary">Nothing is being backed up on this device. Turn on camera backup (phone) or folder backup (computer) in Settings.</Typography>
        )}
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          This shows backups made by this device. A backup that hasn't finished for 3 days counts as stopped.
        </Typography>
      </DialogContent>
      <DialogActions><Button onClick={close}>Done</Button></DialogActions>
    </Dialog>
  );
}

const WARNED = "nimbus-backup-warned";

/** Once a day at most: say so when a backup has stopped or keeps failing. */
export function useBackupWarning(notify: (msg: string, action: { label: string; run: () => void }) => void) {
  useEffect(() => {
    const t = setTimeout(() => {
      const bad = allVerdicts().find((x) => needsAttention(x.v));
      if (!bad) return;
      try {
        if (Date.now() - Number(localStorage.getItem(WARNED) || 0) < 86_400_000) return;
        localStorage.setItem(WARNED, String(Date.now()));
      } catch {
        /* private mode: warn anyway */
      }
      const name = bad.b.id === CAMERA_ID ? "Camera backup" : `Backup of “${bad.b.name}”`;
      const msg = bad.v.level === "stopped" ? `${name} has stopped. ${bad.v.detail.split(".")[0]}.` : `${name}: ${bad.v.title}`;
      notify(msg, { label: "See why", run: () => setUI({ backupHealth: true }) });
    }, 20_000);
    return () => clearTimeout(t);
  }, [notify]);
}
