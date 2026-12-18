// Settings → Camera backup (Android app only).
import { CameraAltRounded, CleaningServicesRounded, FolderRounded, MonitorHeartRounded, PauseRounded, PhotoLibraryRounded, PlayArrowRounded, ScreenshotMonitorRounded, SyncRounded, VideocamRounded, WifiRounded } from "@mui/icons-material";
import { Alert, Box, Button, CircularProgress, IconButton, ListItem, ListItemButton, ListItemIcon, ListItemText, Switch, Tooltip, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { accountKey, addBackup, removeBackup, runBackup, updateBackup, useBackups } from "../core/backup";
import { askAccess, askNotify, CAMERA_ID, cameraAvailable, canFreeSpace, countOnPhone, findFreeable, freeUp, KEEP_DAYS, setCameraPrefs, useCamera, type CameraPrefs } from "../core/cameraRoll";
import { countLine } from "../core/freeSpace";
import { sync, useLibrary } from "../core/library";
import { fmtDate, fmtSize } from "./common";
import { choose, confirm, notify, prompt, setUI } from "./store";

const openAndroidSettings = () => (window as any).NimbusAndroid?.openAppSettings?.();

function Status() {
  const s = useBackups((x) => x.status[CAMERA_ID]);
  const p = useCamera((x) => x.prefs);
  let text = "Waiting to start";
  if (p.paused) text = "Paused";
  else if (s?.state === "error") text = s.error || "Something went wrong";
  else if (s?.state === "scanning") text = "Looking for new photos and videos…";
  else if (s?.state === "uploading") text = `Uploading ${s.left} photo${s.left === 1 ? "" : "s"} and video${s.left === 1 ? "" : "s"}…`;
  else if (s?.state === "waiting") text = `${s.hold || "Waiting"} · ${s.left} to upload`;
  else if (s?.last) text = `Up to date · ${s.total} backed up · checked ${fmtDate(s.last)}`;
  else if (s) text = "Up to date";
  const busy = s?.state === "scanning" || s?.state === "uploading";
  return (
    <ListItem sx={{ gap: 1 }}>
      <Typography variant="body2" sx={{ flex: 1, display: "flex", alignItems: "center", gap: 0.75, color: s?.state === "error" ? "error.main" : "text.secondary" }} data-testid="camera-status">
        {busy && <CircularProgress size={12} />}{text}
      </Typography>
      <Tooltip title="Back up now"><span><IconButton onClick={() => runBackup(CAMERA_ID)} disabled={busy || p.paused} aria-label="Back up now" data-testid="camera-now"><SyncRounded /></IconButton></span></Tooltip>
      <Tooltip title={p.paused ? "Resume" : "Pause"}>
        <IconButton onClick={() => updateBackup(CAMERA_ID, { paused: !p.paused })} aria-label={p.paused ? "Resume camera backup" : "Pause camera backup"} data-testid="camera-pause">
          {p.paused ? <PlayArrowRounded /> : <PauseRounded />}
        </IconButton>
      </Tooltip>
    </ListItem>
  );
}

function Option({ icon, label, sub, k, testid }: { icon: React.ReactNode; label: string; sub: string; k: "videos" | "screenshots" | "wifiOnly"; testid: string }) {
  const v = useCamera((x) => x.prefs[k]);
  return (
    <ListItem secondaryAction={<Switch edge="end" checked={v} inputProps={{ "aria-label": label }} data-testid={testid} onChange={(e) => {
      setCameraPrefs({ [k]: e.target.checked } as Partial<CameraPrefs>);
      runBackup(CAMERA_ID);
    }} />}>
      <ListItemIcon>{icon}</ListItemIcon>
      <ListItemText primary={label} secondary={sub} />
    </ListItem>
  );
}

async function turnOn() {
  let a = useCamera.getState().access;
  if (a === "none") a = await askAccess();
  if (a === "none") {
    if (await confirm("Allow access to photos", "Nimbus needs to see your photos and videos to back them up. Allow it in Android's settings for Nimbus, under Permissions → Photos and videos.", "Open settings")) openAndroidSettings();
    return;
  }
  const p = useCamera.getState().prefs;
  const n = countOnPhone(p);
  if (n > 0) {
    const pick = await choose("Back up which photos?", `There ${n === 1 ? "is 1 photo or video" : `are ${n.toLocaleString()} photos and videos`} on this phone already.`, [
      { label: "All of them", value: "all", primary: true },
      { label: "Only new ones from now on", value: "new" },
    ]);
    if (!pick) return;
    setCameraPrefs({ from: pick === "new" ? Date.now() : 0 });
  }
  await addBackup();
  notify("Camera backup is on");
  // So Nimbus can say if backup stops (Android asks once).
  setTimeout(askNotify, 1500);
}

/** "Free up space on this phone": delete from the phone what's safely in Nimbus (Android confirms). */
function FreeSpace() {
  const status = useBackups((x) => x.status[CAMERA_ID]);
  const files = useLibrary((x) => x.files);
  const [size, setSize] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const supported = canFreeSpace();
  useEffect(() => {
    if (!supported) return;
    let live = true;
    const t = setTimeout(() => {
      findFreeable(accountKey(), true).then((r) => live && setSize(r.bytes)).catch(() => live && setSize(null));
    }, 1500);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [supported, status?.last, files]);

  const run = async () => {
    if (!supported) return notify("Freeing up space needs Android 11 or newer.");
    setBusy(true);
    try {
      // Read Nimbus again first, so only what's in Telegram right now counts.
      await sync();
      if (useLibrary.getState().error) return notify("Couldn't check Nimbus right now. Try again when you're online.");
      const account = accountKey();
      const [recent, all] = await Promise.all([findFreeable(account, true), findFreeable(account, false)]);
      if (!all.items.length) return notify("Nothing to free up yet: photos are removed only once they're backed up.");
      const options = [
        ...(recent.items.length ? [{ label: `Free ${fmtSize(recent.bytes)}, keep last ${KEEP_DAYS} days`, value: "recent", primary: true }] : []),
        ...(all.bytes > recent.bytes ? [{ label: `Free all ${fmtSize(all.bytes)}`, value: "all", primary: !recent.items.length }] : []),
      ];
      const pick = await choose(
        "Free up space on this phone?",
        `${countLine(all.photos, all.videos)} on this phone ${all.items.length === 1 ? "is" : "are"} safely in Nimbus. They're deleted from this phone only and stay in Nimbus. Android asks you to confirm next.`,
        options,
      );
      if (!pick) return;
      const r = await freeUp((pick === "all" ? all : recent).items);
      if (r.ok && r.count) notify(`Freed ${fmtSize(r.bytes)} · ${r.count.toLocaleString()} removed from this phone`);
      else if (r.ok) notify("Nothing was removed.");
      setSize(null);
      setSize((await findFreeable(account, true)).bytes);
    } finally {
      setBusy(false);
    }
  };

  const sub = !supported
    ? "Needs Android 11 or newer"
    : size === null
      ? "Delete photos and videos from this phone once they're safely in Nimbus"
      : size > 0
        ? `${fmtSize(size)} of photos and videos are safely in Nimbus (keeping the last ${KEEP_DAYS} days)`
        : "Nothing to free up right now";
  return (
    <ListItemButton data-testid="camera-free" disabled={busy} onClick={run}>
      <ListItemIcon>{busy ? <CircularProgress size={20} /> : <CleaningServicesRounded />}</ListItemIcon>
      <ListItemText primary="Free up space on this phone" secondary={sub} />
    </ListItemButton>
  );
}

export function CameraBackup() {
  const p = useCamera((x) => x.prefs);
  const access = useCamera((x) => x.access);
  const demo = useLibrary((s) => s.backend?.kind === "demo") && localStorage.getItem("nimbus-backup-demo") !== "1";
  if (!cameraAvailable()) return null;
  return (
    <>
      <ListItem secondaryAction={<Switch edge="end" checked={p.on} disabled={demo} inputProps={{ "aria-label": "Back up this phone's photos" }} data-testid="camera-on" onChange={async (e) => {
        if (e.target.checked) await turnOn();
        else if (await confirm("Turn off camera backup?", "Photos and videos already in Nimbus stay there. Nothing on this phone is touched.", "Turn off")) await removeBackup(CAMERA_ID);
      }} />}>
        <ListItemIcon><CameraAltRounded /></ListItemIcon>
        <ListItemText primary="Back up this phone's photos" secondary="New photos and videos from the camera are uploaded to Nimbus, a folder for each month" />
      </ListItem>
      {demo && <ListItem><Alert severity="info" sx={{ width: "100%" }}>Camera backup is off in demo mode: sign in with Telegram to use it.</Alert></ListItem>}
      {p.on && access === "partial" && (
        <ListItem>
          <Alert severity="warning" sx={{ width: "100%" }} data-testid="camera-partial" action={<Button color="inherit" size="small" onClick={async () => {
            if ((await askAccess()) === "partial") openAndroidSettings();
          }}>Allow all</Button>}>
            Nimbus can only see the photos you picked, so only those are backed up.
          </Alert>
        </ListItem>
      )}
      {p.on && access === "none" && (
        <ListItem>
          <Alert severity="error" sx={{ width: "100%" }} action={<Button color="inherit" size="small" onClick={async () => {
            if ((await askAccess()) === "none") openAndroidSettings();
          }}>Allow access</Button>}>
            Nimbus isn't allowed to see your photos any more.
          </Alert>
        </ListItem>
      )}
      {p.on && (
        <>
          <Status />
          <ListItemButton data-testid="camera-health" onClick={() => setUI({ backupHealth: true })}>
            <ListItemIcon><MonitorHeartRounded /></ListItemIcon>
            <ListItemText primary="Backup health" secondary="When it last finished, recent backups, and what to do if it stops" />
          </ListItemButton>
          <ListItemButton data-testid="camera-folder" onClick={async () => {
            const v = await prompt("Back up into", "Folder in Nimbus", p.cloud, { ok: "Save", message: "A folder for each month is made inside it, like 2026-12." });
            const t = v?.trim();
            if (t && t !== p.cloud) await updateBackup(CAMERA_ID, { cloud: t.startsWith("/") ? t : "/" + t });
          }}>
            <ListItemIcon><FolderRounded /></ListItemIcon>
            <ListItemText primary="Folder in Nimbus" secondary={p.cloud} />
          </ListItemButton>
          <FreeSpace />
          <Option icon={<VideocamRounded />} label="Videos too" sub="Videos can be large" k="videos" testid="camera-videos" />
          <Option icon={<ScreenshotMonitorRounded />} label="Screenshots" sub="Screenshots and screen recordings" k="screenshots" testid="camera-screenshots" />
          <Option icon={<WifiRounded />} label="Only on Wi-Fi" sub="Wait for Wi-Fi instead of using mobile data" k="wifiOnly" testid="camera-wifi" />
          {p.from > 0 && (
            <ListItemButton onClick={async () => {
              if (await confirm("Back up older photos too?", `Photos and videos taken before ${new Date(p.from).toLocaleDateString()} are uploaded as well.`, "Back them up")) {
                setCameraPrefs({ from: 0 });
                runBackup(CAMERA_ID);
              }
            }} data-testid="camera-older">
              <ListItemIcon><PhotoLibraryRounded /></ListItemIcon>
              <ListItemText primary="Also back up older photos" secondary={`Only photos taken since ${new Date(p.from).toLocaleDateString()} are backed up`} />
            </ListItemButton>
          )}
        </>
      )}
      <ListItem>
        <Box>
          <Typography variant="body2" color="text.secondary">
            Backup runs while Nimbus is open, and in the background until Android closes the app. Deleting a photo on the phone doesn't
            delete it from Nimbus. Backup never deletes anything from the phone; Free up space does, only for what's in Nimbus, and
            only after you confirm.
          </Typography>
        </Box>
      </ListItem>
    </>
  );
}
