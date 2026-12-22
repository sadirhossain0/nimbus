// Settings → Copy of your library (Windows/Mac/Linux app only).
import { DeleteOutlineRounded, FolderOpenRounded, FolderRounded, PauseRounded, PlayArrowRounded, SaveRounded, SyncRounded } from "@mui/icons-material";
import { Alert, Box, Button, CircularProgress, IconButton, ListItem, Tooltip, Typography } from "@mui/material";
import { useLibrary } from "../core/library";
import { beginMirror, mirrorSize, pauseMirror, pickMirror, runMirror, showMirror, stopMirror, useMirror, type MirrorStatus } from "../core/mirror";
import { trayAvailable, useTray } from "../core/tray";
import { fmtDate, fmtSize } from "./common";
import { confirm, notifyError } from "./store";

const files = (n: number) => `${n.toLocaleString()} file${n === 1 ? "" : "s"}`;

function statusText(s: MirrorStatus) {
  if (s.paused) return "Paused";
  if (s.state === "checking") return "Checking what's new…";
  if (s.state === "copying") return `Copying ${files(s.left)} · ${fmtSize(s.bytes)} left`;
  if (s.state === "away" || s.state === "error") return s.note;
  if (!s.last) return "Waiting to start";
  return `Up to date · checked ${fmtDate(s.last)}${s.note ? ` · ${s.note}` : ""}`;
}

async function choose() {
  try {
    const to = await pickMirror();
    if (!to) return;
    const need = mirrorSize();
    const room = need.bytes > to.free ? ` That's more than the ${fmtSize(to.free)} free there, so not everything will fit.` : ` ${fmtSize(to.free)} is free there.`;
    if (await confirm("Copy your library here?", to.again
      ? `${to.dir} already has a copy. Nimbus carries on with it and adds what's missing.`
      : `${files(need.files)} (${fmtSize(need.bytes)}) will be downloaded to ${to.dir}.${room}`, "Start copying")) await beginMirror();
  } catch (e) {
    notifyError(e, "Couldn't use that folder");
  }
}

export function MirrorSettings() {
  const s = useMirror();
  const keep = useTray((x) => x.keep);
  const demo = useLibrary((x) => x.backend?.kind === "demo") && localStorage.getItem("nimbus-backup-demo") !== "1";
  const busy = !s.paused && (s.state === "checking" || s.state === "copying");
  const bad = !s.paused && s.state === "error";
  return (
    <>
      <ListItem>
        <Typography variant="body2" color="text.secondary">
          Keeps a second copy of your files outside Telegram, in a folder on this computer or on an external drive. New files, new
          versions, renames and moves are followed. Files you delete in Nimbus stay in the copy, and changes you make in the copy don't
          change Nimbus. Your vault isn't copied, and the files in the copy aren't encrypted. It runs while Nimbus is open
          {!trayAvailable() ? "." : keep ? ", also with its window closed." : ". To keep it going with the window closed, turn on “Keep running” below."}
        </Typography>
      </ListItem>
      {demo && <ListItem><Alert severity="info" sx={{ width: "100%" }}>This is off in demo mode: sign in with Telegram to use it.</Alert></ListItem>}
      {s.dir ? (
        <ListItem sx={{ alignItems: "flex-start", gap: 1.5 }} data-testid="mirror-row">
          <FolderRounded color="primary" sx={{ mt: 0.25 }} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography fontWeight={600} noWrap title={s.dir}>{s.dir}</Typography>
            <Typography variant="body2" data-testid="mirror-status" sx={{ mt: 0.25, display: "flex", alignItems: "center", gap: 0.75, color: bad ? "error.main" : "text.secondary" }}>
              {busy && <CircularProgress size={12} />}{statusText(s)}
            </Typography>
          </Box>
          <Tooltip title="Open the folder"><IconButton onClick={() => showMirror()} aria-label="Open the folder"><FolderOpenRounded /></IconButton></Tooltip>
          <Tooltip title="Check now"><span><IconButton onClick={() => runMirror()} disabled={busy || s.paused || demo} aria-label="Check now" data-testid="mirror-now"><SyncRounded /></IconButton></span></Tooltip>
          <Tooltip title={s.paused ? "Resume" : "Pause"}><IconButton onClick={() => pauseMirror(!s.paused).catch(notifyError)} aria-label={s.paused ? "Resume copying" : "Pause copying"} data-testid="mirror-pause">{s.paused ? <PlayArrowRounded /> : <PauseRounded />}</IconButton></Tooltip>
          <Tooltip title="Stop keeping this copy"><IconButton aria-label="Stop keeping this copy" data-testid="mirror-stop" onClick={async () => {
            if (await confirm("Stop keeping this copy?", "The files already in the folder stay there.", "Stop copying")) await stopMirror().catch(notifyError);
          }}><DeleteOutlineRounded /></IconButton></Tooltip>
        </ListItem>
      ) : (
        <ListItem><Button variant="outlined" startIcon={<SaveRounded />} data-testid="mirror-pick" disabled={demo} onClick={choose}>Choose a folder…</Button></ListItem>
      )}
    </>
  );
}
