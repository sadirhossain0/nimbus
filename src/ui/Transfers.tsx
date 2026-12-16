import { CopyJobCards } from "./CopyJobs";
import { useCopyJobs } from "../core/chatCopy";
import { CloudDownloadRounded, CloudUploadRounded, CloseRounded, PauseRounded, PlayArrowRounded, RestoreRounded, DeleteOutlineRounded, CheckCircleRounded, ErrorRounded, CancelRounded, SwapVertRounded } from "@mui/icons-material";
import { Alert, Box, Button, Card, IconButton, LinearProgress, List, ListItem, ListItemIcon, ListItemText, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import {
  cancelTransfer, clearHistory, forgetPending, pauseTransfer, restartTransfer, resumePending, resumeTransfer, stalledFor, useTransfers, type PendingUpload,
} from "../core/transfers";
import { Empty, fmtDate, fmtEta, fmtSize } from "./common";
import { notify, useUI } from "./store";

/** Re-render every few seconds while something is running, so a stall shows up without new progress. */
function useTick(on: boolean, ms = 5000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [on, ms]);
  return now;
}

const quietFor = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

export function Transfers() {
  const { transfers, history, pending } = useTransfers();
  const pick = useRef<PendingUpload | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const active = transfers.filter((t) => t.status !== "done");
  const resumable = pending.filter((p) => !transfers.some((t) => t.kind === "upload" && t.name === p.name && t.size === p.size));
  const desk = useUI((s) => s.desk);
  const copying = useCopyJobs((s) => s.jobs.length > 0);
  const now = useTick(active.some((t) => t.status === "running"));

  return (
    <Box sx={{ px: 2, pb: 16, pt: "max(12px, env(safe-area-inset-top))", maxWidth: 760, mx: "auto" }}>
      {!desk && <Typography variant="h6" sx={{ py: 1 }}>Transfers</Typography>}
      <CopyJobCards />
      {!active.length && !resumable.length && !history.length && !copying && <Empty icon={<SwapVertRounded />} title="No transfers yet" text="Uploads and downloads show up here." />}

      {active.length > 0 && <Typography variant="subtitle1" sx={{ mt: 1, mb: 1 }}>Active</Typography>}
      {active.map((t) => {
        const pct = t.size ? (t.done / t.size) * 100 : 0;
        const stalled = stalledFor(t, now);
        return (
          <Card key={t.id} sx={{ p: 2, mb: 1.5 }} data-testid="transfer-active">
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
              {t.kind === "upload" ? <CloudUploadRounded color="primary" /> : <CloudDownloadRounded color="primary" />}
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography fontWeight={600} noWrap>{t.name}</Typography>
                <Typography variant="body2" color="text.secondary" noWrap>
                  {t.status === "queued" ? "Waiting…" : t.status === "paused" ? "Paused" : `${fmtSize(t.done)} of ${fmtSize(t.size)} · ${fmtSize(t.speed)}/s · ${fmtEta(t.size - t.done, t.speed)}`}
                  {t.note ? ` · ${t.note}` : ""}
                </Typography>
              </Box>
              {t.kind === "upload" && t.status === "running" && <IconButton onClick={() => pauseTransfer(t.id)} aria-label="Pause"><PauseRounded /></IconButton>}
              {t.kind === "upload" && t.status === "paused" && <IconButton onClick={() => resumeTransfer(t.id)} aria-label="Resume"><PlayArrowRounded /></IconButton>}
              {t.kind === "upload" && <IconButton onClick={() => cancelTransfer(t.id)} aria-label="Cancel"><CloseRounded /></IconButton>}
            </Box>
            <LinearProgress variant={t.status === "queued" ? "indeterminate" : "determinate"} value={pct} sx={{ mt: 1.5 }} />
            {stalled > 0 && (
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 1 }}>
                <Typography variant="body2" color="warning.main" sx={{ flex: 1 }} data-testid="transfer-stalled">
                  Stalled: nothing has come through for {quietFor(stalled)}. {t.kind === "upload" ? "Restart picks up where it stopped." : "Still trying; check your connection."}
                </Typography>
                {t.kind === "upload" && <Button size="small" variant="outlined" color="warning" onClick={() => restartTransfer(t.id)} data-testid="transfer-restart">Restart</Button>}
              </Box>
            )}
          </Card>
        );
      })}

      {resumable.length > 0 && (
        <>
          <Typography variant="subtitle1" sx={{ mt: 2, mb: 1 }}>Interrupted uploads</Typography>
          <Alert severity="info" sx={{ mb: 1.5 }}>To continue, pick the same file again from your phone. Parts already in Telegram are skipped.</Alert>
          {resumable.map((p) => (
            <Card key={p.fp} sx={{ p: 2, mb: 1.5, display: "flex", alignItems: "center", gap: 1.5 }} data-testid="pending-upload">
              <RestoreRounded color="warning" />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography fontWeight={600} noWrap>{p.name}</Typography>
                <Typography variant="body2" color="text.secondary" noWrap>{fmtSize(p.size)} · to {p.folder === "/" ? "Home" : p.folder}{p.doneSplits.length ? ` · ${p.doneSplits.length} part(s) done` : ""}</Typography>
              </Box>
              <Button onClick={() => { pick.current = p; input.current?.click(); }}>Resume</Button>
              <IconButton onClick={() => forgetPending(p.fp)} aria-label="Forget"><DeleteOutlineRounded /></IconButton>
            </Card>
          ))}
          <input ref={input} type="file" hidden onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f && pick.current && !resumePending(pick.current, f)) notify("That's not the same file (name, size or date differ).");
          }} />
        </>
      )}

      {history.length > 0 && (
        <>
          <Box sx={{ display: "flex", alignItems: "center", mt: 2 }}>
            <Typography variant="subtitle1" sx={{ flex: 1 }}>History</Typography>
            <Button onClick={clearHistory}>Clear</Button>
          </Box>
          <List dense>
            {history.map((t) => (
              <ListItem key={t.id + (t.finished || 0)} disableGutters data-testid="transfer-history">
                <ListItemIcon sx={{ minWidth: 40 }}>
                  {t.status === "done" ? <CheckCircleRounded color="success" /> : t.status === "error" ? <ErrorRounded color="error" /> : <CancelRounded color="disabled" />}
                </ListItemIcon>
                <ListItemText primary={t.name} primaryTypographyProps={{ noWrap: true }}
                  secondary={`${t.kind === "upload" ? "Upload" : "Download"} · ${fmtSize(t.size)} · ${t.status === "error" ? t.error : t.note || t.status} · ${fmtDate(t.finished || t.started)}`}
                  secondaryTypographyProps={{ noWrap: true }} />
              </ListItem>
            ))}
          </List>
        </>
      )}
    </Box>
  );
}
