import {
  ArrowBackRounded, CloseRounded, ContentCopyRounded, EnhancedEncryptionRounded, KeyRounded, LockRounded, MoreVertRounded,
  PasswordRounded, SearchRounded, ShieldRounded, VisibilityOffRounded, CloudDoneRounded,
} from "@mui/icons-material";
import {
  Alert, Box, Button, Card, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton,
  InputBase, List, ListItemIcon, Menu, MenuItem, TextField, Typography,
} from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { changeVaultPassword, createVault, lockVault, unlockVault, useLibrary } from "../core/library";
import { useOffline } from "../core/offline";
import type { Category } from "../core/types";
import { actFavorite } from "./actions";
import { CATEGORIES, Empty, FileRow, fmtSize } from "./common";
import { busy, notify, setUI, ui, useUI } from "./store";
import { stopAudio, current as currentTrack } from "./viewers/audio";
import { openFile } from "./viewers/open";
import { useTransfers } from "../core/transfers";
import { NS } from "../config";

const MIN_PASSWORD = 8;

/** Lock the vault a minute after the app goes to the background, and close anything showing vault files. */
const lockAfter = () => Number(localStorage.getItem(`${NS}-vault-lock-ms`)) || 60_000;
const vaultUploading = () => useTransfers.getState().transfers.some((t) => t.vault && t.kind === "upload" && (t.status === "running" || t.status === "queued"));

export function useVaultLock() {
  const status = useLibrary((s) => s.vaultStatus);
  useEffect(() => {
    let timer: any;
    let hiddenAt = 0;
    // Timers can stall while a phone has the app frozen, so the time away is also checked on return.
    const tryLock = () => {
      if (useLibrary.getState().vaultStatus !== "unlocked") return;
      if (vaultUploading()) {
        timer = setTimeout(tryLock, 30_000); // finish encrypting first; lock afterwards
        return;
      }
      lockVault();
    };
    const onVis = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        timer = setTimeout(tryLock, lockAfter());
      } else if (hiddenAt && Date.now() - hiddenAt >= lockAfter()) {
        hiddenAt = 0;
        tryLock();
      } else hiddenAt = 0;
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);
  useEffect(() => {
    if (status === "unlocked") return;
    const s = ui();
    if (s.viewer?.file.vault) setUI({ viewer: null });
    if (s.sheet?.vault) setUI({ sheet: null });
    if (s.tagTarget?.some((f) => f.vault)) setUI({ tagTarget: null });
    if (currentTrack()?.vault) stopAudio();
  }, [status]);
}

function PasswordDialog({ title, text, ok, onClose, onSubmit }: {
  title: string; text: string; ok: string; onClose: () => void; onSubmit: (pw: string) => Promise<void>;
}) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const short = a.length > 0 && a.length < MIN_PASSWORD;
  const mismatch = b.length > 0 && a !== b;
  const valid = a.length >= MIN_PASSWORD && a === b;
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{text}</Typography>
        <TextField autoFocus fullWidth type="password" label="Vault password" value={a} onChange={(e) => setA(e.target.value)} sx={{ mb: 2 }}
          error={short} helperText={short ? `At least ${MIN_PASSWORD} characters` : "Use something you don't use anywhere else"} inputProps={{ "data-testid": "vault-new-password" }} />
        <TextField fullWidth type="password" label="Repeat password" value={b} onChange={(e) => setB(e.target.value)}
          error={mismatch} helperText={mismatch ? "Passwords don't match" : " "} inputProps={{ "data-testid": "vault-repeat-password" }}
          onKeyDown={(e) => { if (e.key === "Enter" && valid) onSubmit(a); }} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={!valid} onClick={() => onSubmit(a)}>{ok}</Button>
      </DialogActions>
    </Dialog>
  );
}

function RecoveryDialog({ code, onDone }: { code: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <Dialog open fullWidth maxWidth="xs">
      <DialogTitle>Save your recovery key</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          If you forget the vault password, this key is the only way back in. Nobody else (not Nimbus, not Telegram) can
          recover your vault. Write it down or keep it in a password manager.
        </Typography>
        <Box data-testid="recovery-code" sx={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: 19, fontWeight: 700, letterSpacing: 1, textAlign: "center",
          p: 2, borderRadius: 3, bgcolor: "action.hover", wordBreak: "break-all", userSelect: "all" }}>{code}</Box>
        <Button startIcon={<ContentCopyRounded />} sx={{ mt: 1 }} onClick={() => navigator.clipboard?.writeText(code).then(() => notify("Recovery key copied"), () => notify("Couldn't copy: select the key and copy it"))}>
          Copy
        </Button>
        <FormControlLabel sx={{ display: "flex", mt: 1 }} control={<Checkbox checked={saved} onChange={(e) => setSaved(e.target.checked)} inputProps={{ "aria-label": "I saved my recovery key" } as any} />}
          label="I saved my recovery key somewhere safe" />
      </DialogContent>
      <DialogActions>
        <Button variant="contained" disabled={!saved} onClick={onDone}>Done</Button>
      </DialogActions>
    </Dialog>
  );
}

function Setup({ onCreated }: { onCreated: (code: string) => void }) {
  const [open, setOpen] = useState(false);
  const offline = useLibrary((s) => s.offline);
  const points = [
    { icon: <EnhancedEncryptionRounded />, text: "Files are encrypted on this device before they're uploaded (AES-256)." },
    { icon: <VisibilityOffRounded />, text: "In Telegram they're unreadable: random names, no previews, no folders or tags." },
    { icon: <CloudDoneRounded />, text: "Open, stream and download them here as usual, on any device with the password." },
    { icon: <KeyRounded />, text: "Forget the password and the recovery key, and the files can't be opened by anyone." },
  ];
  return (
    <Box sx={{ px: 2, pt: 1, pb: 12 }}>
      <Card sx={{ p: 3, borderRadius: 6, textAlign: "center", background: (t) => `linear-gradient(160deg, ${t.palette.primary.main}22, transparent 70%)` }}>
        <ShieldRounded color="primary" sx={{ fontSize: 64 }} />
        <Typography variant="h5" fontWeight={800} sx={{ mt: 1 }}>Your private vault</Typography>
        <Typography color="text.secondary" sx={{ mt: 0.5 }}>A locked space for files only you can open.</Typography>
      </Card>
      <List sx={{ mt: 1 }}>
        {points.map((p) => (
          <Box key={p.text} sx={{ display: "flex", gap: 2, alignItems: "flex-start", px: 1, py: 1.25 }}>
            <Box sx={{ color: "primary.main", mt: 0.25 }}>{p.icon}</Box>
            <Typography variant="body2">{p.text}</Typography>
          </Box>
        ))}
      </List>
      <Button fullWidth size="large" variant="contained" sx={{ mt: 1, borderRadius: 4, py: 1.5 }} disabled={offline} onClick={() => setOpen(true)} data-testid="vault-setup">
        Set up vault
      </Button>
      {open && (
        <PasswordDialog title="Choose a vault password" text="You'll need it to open the vault on this and other devices." ok="Create vault"
          onClose={() => setOpen(false)}
          onSubmit={async (pw) => {
            setOpen(false);
            const c = await busy("Creating your vault…", () => createVault(pw));
            if (c) onCreated(c);
          }} />
      )}
    </Box>
  );
}

function Unlock({ onRecovered }: { onRecovered: () => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [working, setWorking] = useState(false);
  const [recover, setRecover] = useState(false);
  const [code, setCode] = useState("");
  const submit = async () => {
    if (!pw || working) return;
    setWorking(true);
    setErr("");
    try {
      if (!(await unlockVault(pw))) setErr("Wrong password");
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setWorking(false);
      setPw("");
    }
  };
  return (
    <Box sx={{ px: 3, pt: 6, pb: 12, textAlign: "center", maxWidth: 420, mx: "auto" }}>
      <Box sx={{ width: 96, height: 96, borderRadius: "50%", bgcolor: "action.hover", display: "grid", placeItems: "center", mx: "auto" }}>
        <LockRounded color="primary" sx={{ fontSize: 48 }} />
      </Box>
      <Typography variant="h5" fontWeight={800} sx={{ mt: 2 }}>Vault is locked</Typography>
      <Typography color="text.secondary" sx={{ mt: 0.5, mb: 3 }}>Enter your vault password to see your private files.</Typography>
      <TextField fullWidth autoFocus type="password" label="Vault password" value={pw} onChange={(e) => setPw(e.target.value)} error={!!err} helperText={err || " "}
        onKeyDown={(e) => e.key === "Enter" && submit()} inputProps={{ "data-testid": "vault-password" }} />
      <Button fullWidth size="large" variant="contained" sx={{ mt: 1, borderRadius: 4, py: 1.5 }} onClick={submit} disabled={!pw || working} data-testid="vault-unlock">
        {working ? "Unlocking…" : "Unlock"}
      </Button>
      <Button sx={{ mt: 2 }} onClick={() => setRecover(true)}>Forgot password? Use recovery key</Button>
      {recover && (
        <Dialog open onClose={() => setRecover(false)} fullWidth maxWidth="xs">
          <DialogTitle>Use your recovery key</DialogTitle>
          <DialogContent>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>Enter the key you saved when you set up the vault. Then choose a new password.</Typography>
            <TextField autoFocus fullWidth label="Recovery key" placeholder="XXXX-XXXX-…" value={code} onChange={(e) => setCode(e.target.value)} inputProps={{ "data-testid": "recovery-input", style: { fontFamily: "monospace" } }} />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setRecover(false)}>Cancel</Button>
            <Button variant="contained" disabled={code.replace(/[^a-z2-7]/gi, "").length < 32} onClick={async () => {
              const ok = await busy("Checking recovery key…", () => unlockVault(code, "code"));
              if (ok) {
                setRecover(false);
                setCode("");
                onRecovered();
              } else if (ok === false) notify("That recovery key doesn't match this vault.");
            }}>Unlock</Button>
          </DialogActions>
        </Dialog>
      )}
    </Box>
  );
}

function NewPasswordAfterRecovery({ onDone }: { onDone: () => void }) {
  return (
    <PasswordDialog title="Choose a new password" text="Your old password stops working. The recovery key keeps working." ok="Save"
      onClose={onDone}
      onSubmit={async (pw) => {
        onDone();
        if (await busy("Saving new password…", () => changeVaultPassword(pw).then(() => true))) notify("New vault password saved");
      }} />
  );
}

function Unlocked() {
  const files = useLibrary((s) => s.vaultFiles);
  const offlineKeys = useOffline((s) => s.keys);
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<Category | "all">("all");
  const live = useMemo(() => files.filter((f) => !f.trashed).map((f) => (offlineKeys.has(f.key) ? { ...f, offline: true } : f)), [files, offlineKeys]);
  const present = useMemo(() => new Set(live.map((f) => f.category)), [live]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return live
      .filter((f) => cat === "all" || f.category === cat)
      .filter((f) => !q || f.name.toLowerCase().includes(q) || f.tags.some((t) => t.includes(q.replace(/^#/, ""))))
      .sort((a, b) => b.date - a.date);
  }, [live, query, cat]);
  const total = live.reduce((s, f) => s + f.size, 0);
  return (
    <Box sx={{ pb: 14 }}>
      <Box sx={{ px: 2, pb: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1.5, py: 0.75, borderRadius: 4, bgcolor: "action.hover" }}>
          <SearchRounded color="action" />
          <InputBase fullWidth placeholder="Search the vault" value={query} onChange={(e) => setQuery(e.target.value)} inputProps={{ "aria-label": "Search the vault" }} />
          {query && <IconButton size="small" onClick={() => setQuery("")} aria-label="Clear search"><CloseRounded fontSize="small" /></IconButton>}
        </Box>
        <Box sx={{ display: "flex", gap: 1, overflowX: "auto", py: 1.25, "&::-webkit-scrollbar": { display: "none" } }}>
          {[{ key: "all", label: "All" }, ...CATEGORIES.filter((c) => present.has(c.key))].map((c) => (
            <Chip key={c.key} label={c.label} onClick={() => setCat(c.key as any)} color={cat === c.key ? "primary" : "default"} variant={cat === c.key ? "filled" : "outlined"} />
          ))}
        </Box>
        <Typography variant="body2" color="text.secondary" data-testid="vault-count" sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
          <EnhancedEncryptionRounded sx={{ fontSize: 16 }} /> {live.length} file{live.length === 1 ? "" : "s"} · {fmtSize(total)} · encrypted on this device
        </Typography>
      </Box>
      {list.length ? (
        <List disablePadding>
          {list.map((f) => (
            <FileRow key={f.key} file={f} onOpen={() => openFile(f, list)} onMore={() => setUI({ sheet: f })} onStar={() => actFavorite(f)} />
          ))}
        </List>
      ) : live.length ? (
        <Empty icon={<SearchRounded />} title="No matches" text="Try another name or tag." />
      ) : (
        <Empty icon={<ShieldRounded />} title="Your vault is empty" text="Tap the upload button to add files. They're encrypted on this device before they leave it." />
      )}
    </Box>
  );
}

export function Vault() {
  const status = useLibrary((s) => s.vaultStatus);
  const desk = useUI((s) => s.desk);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [change, setChange] = useState(false);
  // Kept here: the setup screen goes away as soon as the new vault unlocks.
  const [code, setCode] = useState("");
  const [recovered, setRecovered] = useState(false);
  return (
    <Box>
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minHeight: 56, px: 0.5 }}>
        {!desk && <IconButton onClick={() => setUI({ mode: "browse", query: "" })} aria-label="Back"><ArrowBackRounded /></IconButton>}
        <Typography variant="h6" sx={{ flex: 1, display: "flex", alignItems: "center", gap: 1 }}>
          {!desk && "Private vault"} {status === "unlocked" && <Chip size="small" color="success" variant="outlined" label="Unlocked" />}
        </Typography>
        {status === "unlocked" && (
          <>
            <IconButton onClick={() => { lockVault(); notify("Vault locked"); }} aria-label="Lock vault" data-testid="vault-lock"><LockRounded /></IconButton>
            <IconButton onClick={(e) => setMenu(e.currentTarget)} aria-label="Vault options"><MoreVertRounded /></IconButton>
          </>
        )}
      </Box>
      {status === "none" && <Setup onCreated={setCode} />}
      {code && <RecoveryDialog code={code} onDone={() => { setCode(""); notify("Vault ready. Upload files to keep them private."); }} />}
      {status === "locked" && <Unlock onRecovered={() => setRecovered(true)} />}
      {recovered && status === "unlocked" && <NewPasswordAfterRecovery onDone={() => setRecovered(false)} />}
      {status === "unlocked" && <Unlocked />}
      <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
        <MenuItem onClick={() => { setMenu(null); setChange(true); }}><ListItemIcon><PasswordRounded fontSize="small" /></ListItemIcon>Change vault password</MenuItem>
      </Menu>
      {change && (
        <PasswordDialog title="Change vault password" text="Files stay as they are; only the password that opens the vault changes." ok="Change"
          onClose={() => setChange(false)}
          onSubmit={async (pw) => {
            setChange(false);
            if (await busy("Saving new password…", () => changeVaultPassword(pw).then(() => true))) notify("Vault password changed");
          }} />
      )}
      {status === "unlocked" && useLibrary.getState().offline && <Alert severity="info" sx={{ m: 2 }}>You're offline: only vault files kept offline open.</Alert>}
    </Box>
  );
}
