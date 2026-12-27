// "Report a problem", shared by Nimbus and Nimbus TV: the dialog, the small "Something went wrong"
// message, and the screen shown if the whole app fails. The report opens as a GitHub issue the
// person reads and submits themselves; nothing is sent by the app.
import { BugReportRounded, CheckRounded, CloseRounded, ContentCopyRounded, OpenInNewRounded, RefreshRounded } from "@mui/icons-material";
import { Box, Button, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Paper, Slide, TextField, Typography } from "@mui/material";
import { Component, useEffect, useMemo, useState, type ReactNode } from "react";
import { APP_NAME } from "../config";
import { drawRate } from "../core/motion";
import { buildReport, closeReport, copyReport, dismissToast, openExternal, openReport, recordProblem, useProblems } from "../core/problems";

/** The report dialog. `renderQr` lets the TV app show a code to scan with a phone instead of opening a browser. */
export function ReportDialog({ renderQr, tv = false, canOpen = !tv }: { renderQr?: (url: string) => ReactNode; tv?: boolean; canOpen?: boolean }) {
  const { open, seed, list } = useProblems();
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [pasteNote, setPasteNote] = useState(false);
  const [rate, setRate] = useState(0);
  useEffect(() => {
    if (open) drawRate().then(setRate);
  }, [open]);
  useEffect(() => {
    if (open) { setNote(""); setCopied(false); setShowDetails(false); setPasteNote(false); }
  }, [open]);
  const report = useMemo(() => (open ? buildReport(note, seed, list, rate) : null), [open, note, seed, list, rate]);
  if (!open || !report) return null;
  const copy = async () => {
    setCopied(await copyReport(report));
    setTimeout(() => setCopied(false), 2500);
  };
  return (
    <Dialog open onClose={closeReport} fullWidth maxWidth="sm" PaperProps={{ "data-nav-layer": true, "data-testid": "report-dialog" } as any}>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25, pr: 6 }}>
        <BugReportRounded color="primary" /> Report a problem
        <IconButton data-nav aria-label="Close" onClick={closeReport} sx={{ position: "absolute", right: 10, top: 10 }}><CloseRounded /></IconButton>
      </DialogTitle>
      <DialogContent>
        <Typography color="text.secondary" fontSize={14.5}>
          {tv
            ? "Scan the code with your phone to open a report on GitHub. You can read it and add to it there before sending."
            : "This opens a report on GitHub with the details filled in. You can read and change it there, and nothing is sent until you press Submit."}
        </Typography>
        {!tv && (
          <TextField fullWidth multiline minRows={2} maxRows={6} sx={{ mt: 2 }} label="What were you doing? (optional)" value={note}
            onChange={(e) => setNote(e.target.value)} inputProps={{ "data-testid": "report-note", maxLength: 1500 }} />
        )}
        {tv && renderQr && <Box sx={{ display: "grid", placeItems: "center", mt: 2 }} data-testid="report-qr">{renderQr(report.short)}</Box>}
        <Box sx={{ mt: 2, p: 1.5, borderRadius: 2, bgcolor: "action.hover" }}>
          <Typography fontSize={13.5} fontWeight={600}>{list.length ? (seed || list[0]).message.split("\n")[0].slice(0, 140) : "No error recorded. Describe the problem in the report."}</Typography>
          <Typography fontSize={12.5} color="text.secondary" sx={{ mt: 0.25 }}>
            Includes the app version, the platform and where in the app it happened. File, chat and people names are taken out.
          </Typography>
          <Button size="small" data-nav sx={{ mt: 0.5, px: 0 }} onClick={() => setShowDetails((v) => !v)} data-testid="report-show">
            {showDetails ? "Hide what's included" : "See exactly what's included"}
          </Button>
          <Collapse in={showDetails} unmountOnExit>
            <Box component="pre" data-testid="report-body" sx={{ m: 0, mt: 1, maxHeight: 220, overflow: "auto", fontSize: 12, whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontFamily: "ui-monospace, Menlo, Consolas, monospace" }}>
              {report.title + "\n\n" + report.body}
            </Box>
          </Collapse>
        </Box>
      </DialogContent>
      {pasteNote && (
        <Typography data-testid="report-paste" role="status" sx={{ px: 3, fontSize: 14, color: "success.main" }}>
          The details were too long for the link, so they're copied. Paste them into the report on GitHub.
        </Typography>
      )}
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: "wrap", gap: 1 }}>
        <Button data-nav data-testid="report-copy" startIcon={copied ? <CheckRounded /> : <ContentCopyRounded />} onClick={copy}>{copied ? "Copied" : "Copy details"}</Button>
        {canOpen && (
          <Button data-nav data-nav-autofocus={!tv} data-testid="report-open" variant="contained" startIcon={<OpenInNewRounded />} onClick={async () => {
            // Too long for one link (Windows): copy everything first, and say to paste it in.
            if (report.trimmed) { await copyReport(report); setPasteNote(true); openExternal(report.url); }
            else { openExternal(report.url); closeReport(); }
          }}>
            Open on GitHub
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

/** "Something went wrong · Report", for a few seconds after an error nobody handled. */
export function ProblemToast({ bottom = 16 }: { bottom?: number | string }) {
  const toast = useProblems((s) => s.toast);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(dismissToast, 9000);
    return () => clearTimeout(t);
  }, [toast]);
  return (
    <Slide direction="up" in={!!toast} mountOnEnter unmountOnExit>
      <Paper elevation={8} data-testid="problem-toast" role="status"
        sx={{ position: "fixed", left: "50%", transform: "translateX(-50%) !important", bottom: `calc(${typeof bottom === "number" ? bottom + "px" : bottom} + env(safe-area-inset-bottom, 0px))`, zIndex: 1500, display: "flex", alignItems: "center", gap: 1, pl: 2, pr: 1, py: 0.75, borderRadius: 3, maxWidth: "calc(100vw - 32px)" }}>
        <Typography fontSize={14.5} sx={{ whiteSpace: "nowrap" }}>Something went wrong</Typography>
        <Button data-nav size="small" data-testid="problem-toast-report" onClick={() => openReport(toast)}>Report</Button>
        <IconButton data-nav size="small" aria-label="Dismiss" onClick={dismissToast}><CloseRounded fontSize="small" /></IconButton>
      </Paper>
    </Slide>
  );
}

/** If a screen fails to draw, show this instead of a blank window. */
/** Lets a test check the crash screen: opening the app with #crash-test makes one screen fail to draw. */
function CrashTest(): null {
  if (location.hash === "#crash-test") throw new Error("Crash test");
  return null;
}

export class AppBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown) {
    recordProblem(e, { quiet: true });
  }
  render() {
    if (!this.state.failed) return <><CrashTest />{this.props.children}</>;
    return (
      <Box data-testid="app-crashed" sx={{ position: "fixed", inset: 0, display: "grid", placeItems: "center", p: 3, bgcolor: "background.default", color: "text.primary" }}>
        <Box sx={{ maxWidth: 420, textAlign: "center" }} data-nav-layer>
          <BugReportRounded sx={{ fontSize: 48, color: "primary.main" }} />
          <Typography variant="h5" fontWeight={700} sx={{ mt: 1 }}>{APP_NAME} ran into a problem</Typography>
          <Typography color="text.secondary" sx={{ mt: 1 }}>Your files are safe in Telegram. Reloading usually fixes it; telling us helps it not happen again.</Typography>
          <Box sx={{ display: "flex", gap: 1.5, justifyContent: "center", mt: 3, flexWrap: "wrap" }}>
            <Button data-nav data-nav-autofocus autoFocus data-testid="crash-reload" variant="contained" startIcon={<RefreshRounded />} onClick={() => location.reload()}>Reload</Button>
            <Button data-nav data-testid="crash-report" variant="outlined" startIcon={<BugReportRounded />} onClick={() => openReport()}>Report a problem</Button>
          </Box>
        </Box>
      </Box>
    );
  }
}
