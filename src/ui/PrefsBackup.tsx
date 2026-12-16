import { plainText } from "../core/plainError";
import { CloudDownloadRounded, CloudUploadRounded, FileDownloadRounded, FileUploadRounded, RestoreRounded } from "@mui/icons-material";
import {
  Button, Dialog, DialogActions, DialogContent, DialogTitle, List, ListItemButton, ListItemIcon, ListItemText, Typography,
} from "@mui/material";
import { useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { APP_NAME } from "../config";
import { applyPrefs, backupToFile, backupToTelegram, differences, isPrefsItem, readBackupFile, telegramBackups } from "../core/prefsBackup";
import { useLibrary } from "../core/library";
import type { PrefsData } from "../core/types";
import { confirm, notify } from "./store";

const when = (ms: number) => new Date(ms).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const errText = (e: any) => plainText(e);

/** Ask, apply, then restart so every screen picks the settings up. */
async function restore(pf: PrefsData, from: string) {
  const n = differences(pf);
  const ok = await confirm(
    "Restore settings?",
    `${from} (${pf.dev}, ${APP_NAME} ${pf.ver}). ${n ? `${n} setting${n === 1 ? "" : "s"} will change` : "Your settings already match it"}; the app restarts. Your files and sign-in stay as they are.`,
    "Restore",
  );
  if (!ok) return;
  applyPrefs(pf);
  notify("Settings restored. Restarting…");
  setTimeout(() => location.reload(), 700);
}

/** Settings → Backup & restore (list rows for a Settings section). */
export function PrefsBackupRows({ demo }: { demo: boolean }) {
  const items = useLibrary(useShallow((s) => s.items.filter(isPrefsItem)));
  const offline = useLibrary((s) => s.offline);
  const backups = useMemo(() => telegramBackups(items), [items]);
  const [working, setWorking] = useState(false);
  const [pick, setPick] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const where = demo ? "this demo's storage" : "your Telegram";

  const toTelegram = async () => {
    setWorking(true);
    try {
      await backupToTelegram();
      notify(`Settings backed up to ${demo ? "demo storage" : "Telegram"}`);
    } catch (e) {
      notify(errText(e));
    } finally {
      setWorking(false);
    }
  };
  const fromFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      await restore(await readBackupFile(f), `Backup file “${f.name}”`);
    } catch (e) {
      notify(errText(e));
    }
  };

  return (
    <>
      <ListItemButton onClick={toTelegram} disabled={working || offline} data-testid="prefs-backup">
        <ListItemIcon><CloudUploadRounded /></ListItemIcon>
        <ListItemText primary={`Back up settings to ${demo ? "demo storage" : "Telegram"}`}
          secondary={backups[0] ? `Last backup ${when(backups[0].pf.at)} · ${backups[0].pf.dev}` : `Theme, layout, upload and playback settings, kept in ${where}`} />
      </ListItemButton>
      <ListItemButton onClick={() => setPick(true)} disabled={!backups.length} data-testid="prefs-restore">
        <ListItemIcon><CloudDownloadRounded /></ListItemIcon>
        <ListItemText primary={`Restore settings from ${demo ? "demo storage" : "Telegram"}`}
          secondary={backups.length ? `${backups.length} backup${backups.length === 1 ? "" : "s"} · for a new device or after reinstalling` : "No backups yet"} />
      </ListItemButton>
      <ListItemButton onClick={backupToFile} data-testid="prefs-save-file">
        <ListItemIcon><FileDownloadRounded /></ListItemIcon>
        <ListItemText primary="Save settings to a file" secondary="A small .json file you can keep anywhere" />
      </ListItemButton>
      <ListItemButton onClick={() => input.current?.click()} data-testid="prefs-open-file">
        <ListItemIcon><FileUploadRounded /></ListItemIcon>
        <ListItemText primary="Restore settings from a file" />
      </ListItemButton>
      <input ref={input} type="file" hidden accept=".json,application/json" data-testid="prefs-file-input"
        onChange={(e) => { fromFile(e.target.files?.[0]); e.target.value = ""; }} />

      {pick && (
        <Dialog open fullWidth maxWidth="xs" onClose={() => setPick(false)} data-testid="prefs-pick">
          <DialogTitle>Restore settings</DialogTitle>
          <DialogContent sx={{ px: 1 }}>
            <Typography variant="body2" color="text.secondary" sx={{ px: 2, mb: 1 }}>Pick a backup. Files and sign-in aren't affected.</Typography>
            <List dense>
              {backups.map(({ item, pf }) => (
                <ListItemButton key={`${item.src}:${item.id}`} data-testid="prefs-backup-item" onClick={() => { setPick(false); restore(pf, `Backup from ${when(pf.at)}`); }}>
                  <ListItemIcon><RestoreRounded /></ListItemIcon>
                  <ListItemText primary={when(pf.at)} secondary={`${pf.dev} · ${APP_NAME} ${pf.ver}`} />
                </ListItemButton>
              ))}
            </List>
          </DialogContent>
          <DialogActions><Button onClick={() => setPick(false)}>Cancel</Button></DialogActions>
        </Dialog>
      )}
    </>
  );
}
