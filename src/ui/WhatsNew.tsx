/**
 * "What's new": release notes after an update, before one (so you can decide whether to update), and
 * from Settings at any time.
 */
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, Link, Typography } from "@mui/material";
import { useEffect } from "react";
import { APP_NAME, APP_VERSION, UPDATE_REPO } from "../config";
import { noteBlocks, type Inline } from "../core/releaseNotes";
import { dismissUpdate, installUpdate, restartToUpdate, updateTitle, useUpdates, type Change } from "../core/updates";
import { closeWhatsNew, currentNotes, takeWhatsNew, useWhatsNew, showWhatsNew } from "../core/whatsNew";
import { fmtDate } from "./common";
import { notify } from "./store";

function Parts({ parts }: { parts: Inline[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.href ? <Link key={i} href={p.href} target="_blank" rel="noopener">{p.text}</Link>
        : p.code ? <Box key={i} component="code" sx={{ fontSize: "0.9em", px: 0.5, borderRadius: 0.5, bgcolor: "action.hover" }}>{p.text}</Box>
        : p.bold ? <Box key={i} component="strong" sx={{ fontWeight: 700, color: "text.primary" }}>{p.text}</Box>
        : <span key={i}>{p.text}</span>,
      )}
    </>
  );
}

/** One version's notes, as a list. */
export function Notes({ text }: { text: string }) {
  const blocks = noteBlocks(text);
  if (!blocks.length) return <Typography variant="body2" color="text.secondary">No notes for this version.</Typography>;
  return (
    <Box data-testid="notes" sx={{ color: "text.secondary", fontSize: 14, lineHeight: 1.55 }}>
      {blocks.map((b, i) =>
        b.kind === "item" ? (
          <Box key={i} data-testid="note-item" sx={{ display: "flex", gap: 1, mb: 0.75 }}>
            <Box sx={{ flex: "none", width: 5, height: 5, borderRadius: "50%", bgcolor: "primary.main", mt: "0.6em" }} />
            <Box><Parts parts={b.parts} /></Box>
          </Box>
        ) : (
          <Typography key={i} variant="body2" color="text.secondary" sx={{ mb: 0.75 }}><Parts parts={b.parts} /></Typography>
        ),
      )}
    </Box>
  );
}

/** What's new in each version after yours, newest first. */
export function ChangesList({ changes }: { changes: Change[] }) {
  return (
    <Box data-testid="changes">
      {changes.map((c) => (
        <Box key={c.version} data-testid="change" data-version={c.version} sx={{ mb: 2 }}>
          <Typography variant="subtitle2" fontWeight={700} sx={{ mb: 0.75 }}>
            {APP_NAME} {c.version}{c.date ? <Box component="span" sx={{ color: "text.secondary", fontWeight: 400 }}> · {fmtDate(Date.parse(c.date))}</Box> : null}
          </Typography>
          <Notes text={c.notes} />
        </Box>
      ))}
    </Box>
  );
}

/** The window itself; opened after an update, from Settings, or from the update offer. */
export function WhatsNewDialog() {
  const open = useWhatsNew((s) => s.open);
  const u = useUpdates();
  useEffect(() => {
    if (takeWhatsNew()) showWhatsNew("updated");
  }, []);
  const offer = open === "update" && u.available && u.latest ? u.latest : null;
  const mine = currentNotes();
  return (
    <Dialog open={!!open} onClose={closeWhatsNew} fullWidth maxWidth="sm" scroll="paper" PaperProps={{ "data-testid": "whats-new" } as any}>
      <DialogTitle sx={{ fontWeight: 700 }}>
        {offer ? updateTitle(u) : open === "updated" ? `Updated to ${APP_NAME} ${APP_VERSION}` : `What's new in ${APP_NAME} ${APP_VERSION}`}
        <Typography variant="body2" color="text.secondary">
          {!offer ? "Here's what changed in this version."
            : u.ready ? "Downloaded and checked. Restart to start using it, or it's there next time you open the app."
            : u.progress !== null ? "Downloading in the background. You can keep using the app."
            : "Here's what updating brings. You're on " + APP_VERSION + "."}
        </Typography>
        {offer && u.progress !== null && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mt: 1.5 }}>
            <LinearProgress variant="determinate" value={u.progress * 100} sx={{ flex: 1, height: 6, borderRadius: 3 }} data-testid="update-progress" aria-label="Update download" />
            <Typography variant="caption" color="text.secondary" sx={{ minWidth: 34, textAlign: "right" }}>{Math.round(u.progress * 100)}%</Typography>
          </Box>
        )}
      </DialogTitle>
      <DialogContent dividers>
        {offer ? <ChangesList changes={offer.changes || [{ version: offer.version, date: offer.published, notes: offer.notes }]} />
          : mine ? <Notes text={mine.text} /> : <Typography color="text.secondary">No notes for this version.</Typography>}
        <Link href={`https://github.com/${UPDATE_REPO}/releases`} target="_blank" rel="noopener" variant="body2">All release notes on GitHub</Link>
      </DialogContent>
      <DialogActions>
        {offer ? (
          <>
            {!u.ready && u.progress === null && <Button data-testid="skip-version" color="inherit" onClick={() => { dismissUpdate(offer.version); closeWhatsNew(); }}>Skip this version</Button>}
            <Button onClick={closeWhatsNew}>{u.ready ? "Later" : u.progress !== null ? "Hide" : "Not now"}</Button>
            {u.ready ? <Button data-testid="whats-new-restart" variant="contained" onClick={() => restartToUpdate()}>Restart now</Button>
              : <Button data-testid="whats-new-update" variant="contained" disabled={u.progress !== null}
                  onClick={async () => { const m = await installUpdate(offer); if (m) { closeWhatsNew(); notify(m); } }}>Update</Button>}
          </>
        ) : (
          <Button data-testid="whats-new-ok" variant="contained" onClick={closeWhatsNew}>Got it</Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
