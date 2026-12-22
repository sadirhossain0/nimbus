// Settings → Copy on a second Telegram account.
import { DeleteOutlineRounded, GroupAddRounded, PauseRounded, PeopleAltRounded, PlayArrowRounded, SyncRounded } from "@mui/icons-material";
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, ListItem, Tooltip, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { beginAccountCopy, isCopyOpen, openCopy, pauseAccountCopy, runAccountCopy, setUpAccountCopy, stopAccountCopy, useAccountCopy, type AccountCopyStatus } from "../core/accountCopy";
import { useLibrary } from "../core/library";
import { COPY_TITLE } from "../core/meta";
import { fmtWait } from "../core/plainError";
import { useSettings } from "../core/settings";
import type { CopyChannel } from "../core/types";
import { fmtDate } from "./common";
import { Login } from "./Login";
import { confirm, notify, notifyError } from "./store";

const files = (n: number) => `${n.toLocaleString()} file${n === 1 ? "" : "s"}`;

function statusText(s: AccountCopyStatus) {
  if (s.paused) return "Paused";
  if (s.state === "checking") return "Checking what's new…";
  if (s.state === "copying") return s.left ? `Copying: ${files(s.left)} left` : "Copying changes…";
  if (s.state === "waiting") return `Telegram asked to wait ${fmtWait(Math.max(1, Math.ceil((s.waitUntil - Date.now()) / 1000)))}${s.left ? ` · ${files(s.left)} left` : ""}`;
  if (s.state === "error") return s.note;
  if (!s.last) return "Waiting to start";
  return `Up to date · ${s.done ? `${files(s.done)} · ` : ""}checked ${fmtDate(s.last)}`;
}

function SetUp({ onClose }: { onClose: () => void }) {
  const demo = useLibrary((x) => x.backend?.kind === "demo");
  // This account may still be able to post to a copy made earlier, or from another device.
  const [found, setFound] = useState<CopyChannel[] | null>(null);
  const [step, setStep] = useState<"look" | "about" | "sign-in">("look");
  useEffect(() => {
    let on = true;
    const next = (l: CopyChannel[]) => {
      if (!on) return;
      setFound(l);
      setStep("about");
    };
    useLibrary.getState().backend!.copyChannels!().then((c) => next(c.posting), () => next([]));
    return () => void (on = false);
  }, []);
  const begin = (to: CopyChannel) => {
    beginAccountCopy(to);
    onClose();
  };
  return (
    <Dialog open onClose={step === "sign-in" ? undefined : onClose} fullWidth maxWidth="xs" data-testid="account-copy-dialog">
      <DialogTitle>{step === "sign-in" ? "Sign in with your other account" : "Copy on a second Telegram account"}</DialogTitle>
      <DialogContent>
        {step === "look" && <Box sx={{ textAlign: "center", py: 3 }}><CircularProgress /></Box>}
        {step === "about" && !!found?.length && (
          <>
            <Typography sx={{ mb: 1.5 }}>There's already a copy that this account can add to. Nimbus can carry on with it and add what's missing.</Typography>
            {found.map((c) => <Button key={c.id} fullWidth variant="contained" sx={{ mb: 1 }} data-testid="account-copy-again" onClick={() => begin(c)}>Carry on with “{c.title}”</Button>)}
          </>
        )}
        {step === "about" && !found?.length && (
          <>
            <Typography>You sign in with the other account once. Nimbus then:</Typography>
            <Box component="ol" sx={{ pl: 2.5, my: 1.5, "& li": { mb: 0.75 } }}>
              <li>makes a private channel on it for the copy,</li>
              <li>lets this account add files there,</li>
              <li>signs the other account out again.</li>
            </Box>
            <Typography variant="body2" color="text.secondary">Use an account of your own, with its own phone number: whoever has it can see the copy. Nimbus never deletes anything from it.</Typography>
          </>
        )}
        {step === "sign-in" && <Login other={async (client) => {
          await setUpAccountCopy(client);
          notify("The copy has started. The other account is signed out again.");
          onClose();
        }} />}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        {step === "about" && (demo
          ? <Button variant="contained" data-testid="account-copy-demo" onClick={() => begin({ id: "demo-second", hash: "", title: `${COPY_TITLE}Demo user` })}>Use a pretend account</Button>
          : <Button variant={found?.length ? "text" : "contained"} data-testid="account-copy-sign-in" onClick={() => setStep("sign-in")}>{found?.length ? "Use another account" : "Continue"}</Button>)}
      </DialogActions>
    </Dialog>
  );
}

function OpenCopy({ onClose }: { onClose: () => void }) {
  const [own, setOwn] = useState<CopyChannel[] | null>(null);
  useEffect(() => {
    useLibrary.getState().backend!.copyChannels!().then((c) => setOwn(c.own), (e) => {
      notifyError(e, "Couldn't look for a copy");
      onClose();
    });
  }, []);
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>Open a copy</DialogTitle>
      <DialogContent>
        {!own ? <Box sx={{ textAlign: "center", py: 3 }}><CircularProgress /></Box> : !own.length ? (
          <Typography data-testid="account-copy-none">This account doesn't hold a copy of another library.</Typography>
        ) : (
          <>
            <Typography sx={{ mb: 1.5 }}>This account's library is shown from the copy from then on, and new files go there. Files you delete there are gone from the copy. You can go back at any time, here.</Typography>
            {own.map((c) => <Button key={c.id} fullWidth variant="contained" sx={{ mb: 1 }} onClick={() => { onClose(); openCopy(c).catch(notifyError); }}>Open “{c.title}”</Button>)}
          </>
        )}
      </DialogContent>
      <DialogActions><Button onClick={onClose}>{own && !own.length ? "Close" : "Cancel"}</Button></DialogActions>
    </Dialog>
  );
}

export function AccountCopySettings() {
  const s = useAccountCopy();
  const [dialog, setDialog] = useState<"" | "set-up" | "open">("");
  useSettings((x) => x.channel);
  const [, tick] = useState(0);
  useEffect(() => {
    if (s.state !== "waiting") return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [s.state]);
  const busy = !s.paused && s.state !== "idle" && s.state !== "error";
  if (isCopyOpen()) return (
    <ListItem>
      <Alert severity="info" sx={{ width: "100%" }} action={<Button color="inherit" size="small" onClick={() => openCopy(null).catch(notifyError)}>Go back</Button>}>
        You're using a copy of another library. Go back to this account's own?
      </Alert>
    </ListItem>
  );
  return (
    <>
      <ListItem>
        <Typography variant="body2" color="text.secondary">
          Keeps a second copy of your files on another Telegram account of yours, in case you lose this one. Telegram copies them
          itself, so nothing is downloaded or uploaded. New files, new versions, renames and moves are followed while Nimbus is open.
          Files you delete stay in the copy. Vault files are copied encrypted, and open there with the same password.
        </Typography>
      </ListItem>
      {s.to ? (
        <ListItem sx={{ alignItems: "flex-start", gap: 1.5 }} data-testid="account-copy-row">
          <PeopleAltRounded color="primary" sx={{ mt: 0.25 }} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography fontWeight={600} noWrap title={s.to.title}>{s.to.title}</Typography>
            <Typography variant="body2" data-testid="account-copy-status" sx={{ mt: 0.25, display: "flex", alignItems: "center", gap: 0.75, color: !s.paused && s.state === "error" ? "error.main" : "text.secondary" }}>
              {busy && <CircularProgress size={12} />}{statusText(s)}
            </Typography>
          </Box>
          <Tooltip title="Check everything now"><span><IconButton onClick={() => runAccountCopy(true)} disabled={busy || s.paused} aria-label="Check the copy now" data-testid="account-copy-now"><SyncRounded /></IconButton></span></Tooltip>
          <Tooltip title={s.paused ? "Resume" : "Pause"}><IconButton onClick={() => pauseAccountCopy(!s.paused)} aria-label={s.paused ? "Resume copying" : "Pause copying"} data-testid="account-copy-pause">{s.paused ? <PlayArrowRounded /> : <PauseRounded />}</IconButton></Tooltip>
          <Tooltip title="Stop keeping this copy"><IconButton aria-label="Stop keeping this copy" data-testid="account-copy-stop" onClick={async () => {
            if (await confirm("Stop keeping this copy?", "What's already on the other account stays there.", "Stop copying")) await stopAccountCopy().catch(notifyError);
          }}><DeleteOutlineRounded /></IconButton></Tooltip>
        </ListItem>
      ) : (
        <ListItem sx={{ flexWrap: "wrap", gap: 1 }}>
          <Button variant="outlined" startIcon={<GroupAddRounded />} data-testid="account-copy-set-up" onClick={() => setDialog("set-up")}>Set up a copy…</Button>
          <Button data-testid="account-copy-open" onClick={() => setDialog("open")}>Open a copy on this account…</Button>
        </ListItem>
      )}
      {dialog === "set-up" && <SetUp onClose={() => setDialog("")} />}
      {dialog === "open" && <OpenCopy onClose={() => setDialog("")} />}
    </>
  );
}
