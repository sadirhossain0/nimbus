import {
  AccountCircleRounded, BackupRounded, BookmarkRounded, BrightnessMediumRounded, CleaningServicesRounded, CloudQueueRounded,
  BugReportRounded, DeleteRounded, FingerprintRounded, FolderCopyRounded, InfoRounded, LockRounded, LogoutRounded, PaletteRounded, PinRounded,
  ScienceRounded, SecurityRounded, ShieldRounded, SmartToyRounded, ContentCopyRounded, SyncRounded, UploadRounded, WarningAmberRounded, PlayCircleRounded, StorageRounded, InsightsRounded,
  SystemUpdateRounded, KeyboardRounded, GitHub, NewReleasesRounded, ArrowBackRounded, ChevronRightRounded, ShareRounded, ImageSearchRounded,
} from "@mui/icons-material";
import {
  Alert, Avatar, Box, Button, Card, IconButton, List, ListItem, ListItemButton, ListItemIcon, ListItemText, ListSubheader,
  MenuItem, Select, Switch, TextField, ToggleButton, ToggleButtonGroup, Typography,
  ThemeProvider, type Theme,
} from "@mui/material";
import { createContext, useContext, useEffect, useState } from "react";
import { openShortcuts } from "../core/shortcutSheet";
import { openReport } from "../core/problems";
import { APP_NAME, APP_VERSION, MAX_PART_MB, MAX_PART_MB_PREMIUM, UPDATE_REPO } from "../config";
import { checkForUpdates, dismissUpdate, installUpdate, updateLabel, platformName, useUpdates } from "../core/updates";
import { showWhatsNew } from "../core/whatsNew";
import { ChangesList } from "./WhatsNew";
import { DemoBackend } from "../core/demoBackend";
import { clearHistory as clearPlayback } from "../core/history";
import { sync, useLibrary } from "../core/library";
import { chunkCacheSize, clearChunkCache } from "../core/reader";
import { biometricAvailable, enableBiometric, hasPin, removePin, requireAuth, useSecurity } from "../core/security";
import { logout, switchDestination } from "../core/session";
import { useSettings } from "../core/settings";
import { clearThumbCache, thumbCacheSize } from "../core/thumbs";
import { ACCENTS } from "../theme";
import { exportIndex } from "./actions";
import { fmtDate, fmtSize } from "./common";
import { PinSetup } from "./Security";
import { TIGHT, busy, confirm, go, notify, notifyError, setUI, ui, useUI } from "./store";
import { LayoutPicker } from "./homes/LayoutPicker";
import { BackupSettings } from "./BackupSettings";
import { TakeoutSettings } from "./TakeoutSettings";
import { DriveSettings } from "./DriveSettings";
import { TraySettings } from "./TraySettings";
import { trayAvailable } from "../core/tray";
import { AccountCopySettings } from "./AccountCopySettings";
import { MirrorSettings } from "./MirrorSettings";
import { mirrorAvailable } from "../core/mirror";
import { PhotoSearchSettings } from "./PhotoSearchSettings";
import { TextSearchSettings } from "./TextSearchSettings";
import { textSearchAvailable } from "../core/textSearch";
import { PeopleSettings } from "./PeopleSettings";
import { peopleAvailable } from "../core/people";
import { photoSearchAvailable } from "../core/photoAI";
import { driveAvailable } from "../core/drive";
import { backupAvailable } from "../core/backup";
import { cameraAvailable } from "../core/cameraRoll";
import { CameraBackup } from "./CameraBackup";
import { PrefsBackupRows } from "./PrefsBackup";
import { settingId } from "./finder";
import { SETTINGS_GROUPS, type SettingsGroup } from "./settingsGroups";
import { UploadLinksSettings } from "./UploadLinks";
import { AlbumLinksSettings } from "./AlbumLinks";

/** Connect the downloader bot: it posts its downloads into the Nimbus channel. */
function BotSection() {
  const backend = useLibrary((s) => s.backend);
  const [bot, setBot] = useState("");
  const id = backend?.channelId() || null;
  return (
    <Section title="Downloader bot">
      <ListItem>
        <ListItemIcon><SmartToyRounded /></ListItemIcon>
        <ListItemText primary="Send your bot's downloads to Nimbus"
          secondary="Your Telegram downloader bot can post what it downloads into your Nimbus channel. Files appear in Downloads, big split files are joined back together." />
      </ListItem>
      {backend?.kind === "demo" ? (
        <ListItem><ListItemText inset secondary="Available when you're logged in with Telegram." /></ListItem>
      ) : !id ? (
        <ListItem><ListItemText inset secondary="Needs the private channel as storage destination (above)." /></ListItem>
      ) : (
        <Box sx={{ pl: 7, pr: 1, pb: 1.5 }}>
          <Typography variant="body2" fontWeight={700}>1. Make the bot an admin of your channel</Typography>
          <Box sx={{ display: "flex", gap: 1, mt: 1 }}>
            <TextField size="small" fullWidth placeholder="@your_downloader_bot" value={bot} onChange={(e) => setBot(e.target.value)} inputProps={{ "aria-label": "Bot username" }} />
            <Button variant="contained" disabled={bot.replace(/[@\s]/g, "").length < 4} onClick={async () => {
              const name = await busy("Adding the bot…", () => backend!.addBotAdmin(bot));
              if (name) notify(`${name} can now post into your Nimbus channel`);
            }}>Make admin</Button>
          </Box>
          <Typography variant="body2" fontWeight={700} sx={{ mt: 2 }}>2. Put these in the bot's .env, then restart it</Typography>
          <Box data-testid="bot-env" sx={{ mt: 1, p: 1.5, borderRadius: 2, bgcolor: "action.hover", fontFamily: "ui-monospace, Menlo, monospace", fontSize: 13, whiteSpace: "pre" }}>
            {`LEECH_CHAT_ID=${id}\nNIMBUS_CAPTIONS=true`}
          </Box>
          <Button size="small" startIcon={<ContentCopyRounded />} sx={{ mt: 0.5 }}
            onClick={() => navigator.clipboard?.writeText(`LEECH_CHAT_ID=${id}\nNIMBUS_CAPTIONS=true\n`).then(() => notify("Copied"), () => notify(id))}>
            Copy
          </Button>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>New downloads show up after the next sync.</Typography>
        </Box>
      )}
    </Section>
  );
}

const asBlocks = (outer: Theme): Theme => ({
  ...outer,
  components: {
    ...outer.components,
    MuiListItem: { ...outer.components?.MuiListItem, defaultProps: { ...outer.components?.MuiListItem?.defaultProps, component: "div" } as any },
  },
});

/** The group being shown: only its sections render, and a section named like the group drops its own heading. */
const Shown = createContext<SettingsGroup | null>(null);

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const group = useContext(Shown);
  if (group && !group.sections.includes(title)) return null;
  const heading = !group || group.title !== title;
  return (
    <Card component="section" aria-labelledby={`${settingId(title)}-title`} sx={{ mb: 2, scrollMarginTop: 16 }} id={settingId(title)}>
      {/* Rows here are buttons, switches and notes rather than list items: plain blocks, with a heading. */}
      <ThemeProvider theme={asBlocks}>
        <List component="div" disablePadding
          subheader={<ListSubheader component="h3" id={`${settingId(title)}-title`} sx={{ bgcolor: "transparent", fontWeight: 700, lineHeight: "40px", fontSize: "0.875rem", ...(heading ? {} : { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)" }) }}>{title}</ListSubheader>}>
          {children}
        </List>
      </ThemeProvider>
    </Card>
  );
}

function Toggle({ icon, primary, secondary, checked, onChange, disabled }: any) {
  return (
    <ListItem secondaryAction={<Switch edge="end" checked={checked} onChange={(e) => onChange(e.target.checked)} disabled={disabled} inputProps={{ "aria-label": primary }} />}>
      <ListItemIcon>{icon}</ListItemIcon>
      <ListItemText primary={primary} secondary={secondary} />
    </ListItem>
  );
}

/** A row whose control is wider than a switch: the text wraps beside it instead of running under it. */
function WideRow({ icon, primary, secondary, action, ...rest }: { icon: React.ReactNode; primary: React.ReactNode; secondary?: React.ReactNode; action: React.ReactNode; [k: string]: any }) {
  return (
    <ListItem {...rest}>
      <ListItemIcon>{icon}</ListItemIcon>
      <ListItemText primary={primary} secondary={secondary} sx={{ minWidth: 0 }} />
      <Box sx={{ flexShrink: 0, ml: 1 }}>{action}</Box>
    </ListItem>
  );
}

function UpdateRow() {
  const u = useUpdates();
  const status = u.checking ? "Checking…" : u.error ? u.error
    : u.ready ? `Version ${u.ready} is ready. Restart to start using it.`
    : u.progress !== null ? `Downloading the update… ${Math.round(u.progress * 100)}%`
    : u.available && u.latest ? `Version ${u.latest.version} is available`
    : u.lastCheck ? `You're up to date (${APP_VERSION}) · checked ${fmtDate(u.lastCheck)}` : `Version ${APP_VERSION}`;
  return (
    <>
      <WideRow data-testid="update-row" icon={<SystemUpdateRounded color={u.available ? "success" : "inherit"} />} primary="Check for updates" secondary={status} action={
        u.available && u.latest
          ? <Button variant="contained" size="small" onClick={async () => { const m = await installUpdate(u.latest!); if (m) notify(m); }} disabled={u.progress !== null}>{updateLabel(u.progress)}</Button>
          : <Button size="small" disabled={u.checking} onClick={async () => { const r = await checkForUpdates(); notify(r ? `Version ${r.version} is available` : useUpdates.getState().error || "You're up to date"); }}>Check now</Button>
      } />
      {u.available && u.latest && (
        <ListItem sx={{ display: "block" }}>
          <Typography variant="body2" fontWeight={700} sx={{ mb: 1 }}>What's new since {APP_VERSION}</Typography>
          <Box sx={{ maxHeight: 260, overflow: "auto", pr: 1 }}>
            <ChangesList changes={u.latest.changes || [{ version: u.latest.version, date: u.latest.published, notes: u.latest.notes }]} />
          </Box>
          {u.dismissed !== u.latest.version && (
            <Button size="small" color="inherit" data-testid="settings-skip-version" onClick={() => dismissUpdate(u.latest!.version)}>Skip this version</Button>
          )}
        </ListItem>
      )}
      <ListItemButton data-testid="whats-new-this" onClick={() => showWhatsNew("this")}>
        <ListItemIcon><NewReleasesRounded /></ListItemIcon>
        <ListItemText primary={`What's new in ${APP_VERSION}`} secondary="Release notes of the version you're using" />
      </ListItemButton>
      <ListItemButton component="a" href={`https://github.com/${UPDATE_REPO}/releases`} target="_blank" rel="noopener">
        <ListItemIcon><GitHub /></ListItemIcon>
        <ListItemText primary="Releases on GitHub" secondary={`github.com/${UPDATE_REPO}`} />
      </ListItemButton>
    </>
  );
}

const trashCount = (files: { trashed?: unknown }[]) => { const n = files.filter((f) => f.trashed).length; return `${n} file${n === 1 ? "" : "s"}`; };

export function Settings() {
  const s = useSettings();
  const sec = useSecurity();
  const vaultStatus = useLibrary((s) => s.vaultStatus);
  const { account, backend, files, lastSync, syncing } = useLibrary();
  const [pinSetup, setPinSetup] = useState(false);
  const [cache, setCache] = useState({ thumbs: 0, chunks: 0 });
  const demo = backend?.kind === "demo";
  const missing = files.filter((f) => !f.trashed && f.missing.length).length;
  const refreshCache = async () => setCache({ thumbs: await thumbCacheSize(), chunks: chunkCacheSize() });
  useEffect(() => {
    refreshCache();
  }, []);

  const desk = useUI((s) => s.desk);
  const openKey = useUI((s) => s.settingsGroup);
  // Phones: leaving Settings goes back to the list of groups next time.
  useEffect(() => () => void (!ui().desk && setUI({ settingsGroup: null })), []);
  const offered: Record<string, boolean> = {
    "Camera backup": cameraAvailable(), "Folder backup": backupAvailable(), "Nimbus as a drive": driveAvailable(), "Running in the background": trayAvailable(), "Copy of your library": mirrorAvailable(),
    "Photo search": photoSearchAvailable(), "People in photos": peopleAvailable(), "Text in photos and PDFs": textSearchAvailable(),
  };
  const groups = SETTINGS_GROUPS.filter((g) => g.sections.some((t) => offered[t] !== false));
  const current = groups.find((g) => g.key === openKey) || (desk ? groups[0] : null);
  const body = (
    <>

      <Section title="Telegram account">
        <ListItem>
          <ListItemIcon><Avatar sx={{ bgcolor: "primary.main", color: "primary.contrastText", width: 36, height: 36 }}>{account?.name?.[0] || <AccountCircleRounded />}</Avatar></ListItemIcon>
          <ListItemText primary={account?.name} secondary={[account?.username && `@${account.username}`, account?.phone && `+${account.phone}`, demo && "Demo mode — files stay in this browser"].filter(Boolean).join(" · ")} />
        </ListItem>
        <ListItemButton onClick={() => sync()} disabled={syncing}>
          <ListItemIcon><SyncRounded /></ListItemIcon>
          <ListItemText primary="Sync now" secondary={syncing ? "Syncing…" : lastSync ? `Last synced ${fmtDate(lastSync)}` : "Not synced yet"} />
        </ListItemButton>
        <ListItemButton onClick={async () => {
          if (!(await confirm(demo ? "Leave demo?" : "Log out?", demo ? "Your demo files stay in this browser until you clear them." : "This device will be logged out of Telegram. Your files stay in your Telegram account.", demo ? "Leave demo" : "Log out", !demo))) return;
          if (!(await requireAuth("Log out"))) return;
          await busy("Logging out…", logout);
        }}>
          <ListItemIcon><LogoutRounded color="error" /></ListItemIcon>
          <ListItemText primary={demo ? "Leave demo mode" : "Log out"} primaryTypographyProps={{ color: "error" }} />
        </ListItemButton>
      </Section>

      <Section title="Storage destination">
        {demo ? (
          <ListItem><ListItemIcon><ScienceRounded /></ListItemIcon><ListItemText primary="Demo storage" secondary="Log in with Telegram to store files in your account." /></ListItem>
        ) : (
          <>
            {(["channel", "saved"] as const).map((d) => (
              <ListItemButton key={d} selected={s.dest === d} onClick={async () => {
                if (s.dest === d) return;
                if (!(await confirm("Switch storage?", d === "saved" ? "Files will be stored in Saved Messages. Your library will show Saved Messages instead of the private channel." : "Files will be stored in a private channel created for this app.", "Switch"))) return;
                await busy("Switching storage…", () => switchDestination(d));
              }}>
                <ListItemIcon>{d === "channel" ? <CloudQueueRounded /> : <BookmarkRounded />}</ListItemIcon>
                <ListItemText primary={d === "channel" ? "Private channel (recommended)" : "Saved Messages"}
                  secondary={d === "channel" ? `${s.channel?.title || "Created on first use"} · only you can see it` : "Mixed with your other saved messages"} />
              </ListItemButton>
            ))}
            <ListItem><ListItemIcon><BookmarkRounded fontSize="small" /></ListItemIcon><ListItemText secondary="Quick Save (Android share menu, or Upload → Quick save) always goes to Saved Messages." /></ListItem>
          </>
        )}
        <ListItemButton onClick={() => setUI({ page: "insights" })}>
          <ListItemIcon><InsightsRounded /></ListItemIcon>
          <ListItemText primary="Library health" secondary="Telegram, backups, damaged files, cache and storage" />
        </ListItemButton>
        <ListItemButton onClick={() => go("files", { mode: "missing", category: "all", query: "" })}>
          <ListItemIcon><WarningAmberRounded color={missing ? "warning" : "inherit"} /></ListItemIcon>
          <ListItemText primary="Missing file detection" secondary={missing ? `${missing} ${missing === 1 ? "file has" : "files have"} missing parts` : "All split files are complete"} />
        </ListItemButton>
        <ListItemButton onClick={() => go("files", { mode: "duplicates", category: "all", query: "" })}>
          <ListItemIcon><FolderCopyRounded /></ListItemIcon>
          <ListItemText primary="Duplicate file finder" />
        </ListItemButton>
        <ListItemButton onClick={() => go("files", { mode: "trash", category: "all", query: "" })}>
          <ListItemIcon><DeleteRounded /></ListItemIcon>
          <ListItemText primary="Trash" secondary={`${trashCount(files)} — restore or delete forever`} />
        </ListItemButton>
      </Section>

      {cameraAvailable() && <Section title="Camera backup"><CameraBackup /></Section>}

      <Section title="Import from Google Photos"><TakeoutSettings /></Section>

      <Section title="Upload links"><UploadLinksSettings /></Section>
      <Section title="Album links"><AlbumLinksSettings /></Section>

      <BotSection />

      {backupAvailable() && <Section title="Folder backup"><BackupSettings /></Section>}

      {mirrorAvailable() && <Section title="Copy of your library"><MirrorSettings /></Section>}

      <Section title="Copy on a second Telegram account"><AccountCopySettings /></Section>

      {trayAvailable() && <Section title="Running in the background"><TraySettings /></Section>}

      {driveAvailable() && <Section title="Nimbus as a drive"><DriveSettings /></Section>}

      {photoSearchAvailable() && <Section title="Photo search"><PhotoSearchSettings /></Section>}

      {peopleAvailable() && <Section title="People in photos"><PeopleSettings /></Section>}

      {textSearchAvailable() && <Section title="Text in photos and PDFs"><TextSearchSettings /></Section>}

      <Section title="Uploads & file splitting">
        <WideRow icon={<StorageRounded />} primary="Split files larger than" secondary="Bigger files are uploaded in parts and joined on download" action={
          <Select size="small" value={s.splitMB} onChange={(e) => s.set({ splitMB: Number(e.target.value) })} inputProps={{ "aria-label": "Split size" }}>
            {[100, 500, 1024, 1536, MAX_PART_MB, MAX_PART_MB_PREMIUM].map((v) => <MenuItem key={v} value={v}>{v === MAX_PART_MB_PREMIUM ? "3.9 GB (Premium)" : v >= 1024 ? `${(v / 1024).toFixed(v === MAX_PART_MB ? 2 : 1)} GB` : `${v} MB`}</MenuItem>)}
          </Select>} />
        <WideRow icon={<UploadRounded />} primary="Files at once" action={
          <ToggleButtonGroup size="small" exclusive value={s.parallelUploads} onChange={(_, v) => v && s.set({ parallelUploads: v })}>
            {[1, 2, 3].map((n) => <ToggleButton key={n} value={n}>{n}</ToggleButton>)}
          </ToggleButtonGroup>} />
        <Toggle icon={<SecurityRounded />} primary="Integrity checksum (SHA-256)" secondary="Lets you verify files later" checked={s.verifyHash} onChange={(v: boolean) => s.set({ verifyHash: v })} />
        <Toggle icon={<PaletteRounded />} primary="Make thumbnails" secondary="For photos and videos" checked={s.makeThumbs} onChange={(v: boolean) => s.set({ makeThumbs: v })} />
      </Section>

      <Section title="Playback">
        <Toggle icon={<PlayCircleRounded />} primary="Play next video automatically" checked={s.autoplayNext} onChange={(v: boolean) => s.set({ autoplayNext: v })} />
        <Toggle icon={<PlayCircleRounded />} primary="Continue where I left off" checked={s.rememberPosition} onChange={(v: boolean) => s.set({ rememberPosition: v })} />
      </Section>

      <Section title="Protected storage">
        <ListItemButton onClick={() => go("files", { mode: "vault", category: "all", query: "", searchOpen: false })} data-testid="settings-vault">
          <ListItemIcon><ShieldRounded /></ListItemIcon>
          <ListItemText primary="Private vault"
            secondary={vaultStatus === "none" ? "Encrypt files on this device before they're uploaded" : vaultStatus === "unlocked" ? "Unlocked · locks a minute after you leave the app" : "Locked"} />
        </ListItemButton>
        <ListItemButton onClick={() => (hasPin() ? requireAuth("Change PIN", true).then((ok) => ok && setPinSetup(true)) : setPinSetup(true))}>
          <ListItemIcon><PinRounded /></ListItemIcon>
          <ListItemText primary={sec.pinHash ? "Change PIN" : "Set a PIN"} secondary="Needed for protected mode and app lock" />
        </ListItemButton>
        <Toggle icon={<LockRounded />} primary="Protected Storage Mode" secondary="Ask for PIN before deleting, renaming or logging out" checked={sec.protectedMode} disabled={!sec.pinHash}
          onChange={async (v: boolean) => { if (await requireAuth("Change protection", true)) useSecurity.setState({ protectedMode: v }); }} />
        <Toggle icon={<LockRounded />} primary="Lock app on open" checked={sec.lockOnOpen} disabled={!sec.pinHash}
          onChange={async (v: boolean) => { if (await requireAuth("Change app lock", true)) useSecurity.setState({ lockOnOpen: v, unlocked: true }); }} />
        <Toggle icon={<FingerprintRounded />} primary="Fingerprint / face unlock" secondary={biometricAvailable() ? "Uses your phone's screen lock" : "Not available in this browser"}
          checked={!!sec.bioId} disabled={!sec.pinHash || !biometricAvailable()}
          onChange={async (v: boolean) => {
            if (!v) return useSecurity.setState({ bioId: undefined });
            try { if (!(await enableBiometric())) notify("Couldn't set up fingerprint unlock"); } catch (e: any) { notifyError(e); }
          }} />
        <Toggle icon={<DeleteRounded />} primary="Confirm before deleting" checked={s.confirmDelete} onChange={(v: boolean) => s.set({ confirmDelete: v })} />
        {sec.pinHash && (
          <ListItemButton onClick={async () => { if (await requireAuth("Remove PIN", true)) removePin(); }}>
            <ListItemIcon><LockRounded color="error" /></ListItemIcon>
            <ListItemText primary="Remove PIN" primaryTypographyProps={{ color: "error" }} />
          </ListItemButton>
        )}
        <ListItem><Alert severity="info" sx={{ width: "100%" }}>The PIN protects this app on this device. Your files are still visible in Telegram itself.</Alert></ListItem>
      </Section>

      <Section title="Appearance">
        <ListItem><LayoutPicker /></ListItem>
        <ListItem>
          <ListItemIcon><BrightnessMediumRounded /></ListItemIcon>
          <ToggleButtonGroup size="small" exclusive value={s.theme} onChange={(_, v) => v && s.set({ theme: v })} fullWidth>
            <ToggleButton value="system">System</ToggleButton>
            <ToggleButton value="light">Light</ToggleButton>
            <ToggleButton value="dark">Dark</ToggleButton>
          </ToggleButtonGroup>
        </ListItem>
        <ListItem>
          <ListItemIcon><PaletteRounded /></ListItemIcon>
          <Box sx={{ display: "flex", gap: 1.5 }}>
            {Object.entries(ACCENTS).map(([k, v]) => (
              <Box key={k} role="button" aria-label={`${v.name} accent`} onClick={() => s.set({ accent: k })}
                sx={{ width: 32, height: 32, borderRadius: "50%", bgcolor: desk ? v.desk : v.dark, cursor: "pointer", outline: s.accent === k ? "3px solid" : "none", outlineColor: "text.primary", outlineOffset: 2 }} />
            ))}
          </Box>
        </ListItem>
      </Section>

      <Section title="Backup & restore">
        <PrefsBackupRows demo={demo} />
        <ListItemButton onClick={exportIndex}>
          <ListItemIcon><BackupRounded /></ListItemIcon>
          <ListItemText primary="Export library list" secondary="Saves a list of all files, folders and checksums (JSON)" />
        </ListItemButton>
      </Section>

      <Section title="Cache">
        <ListItemButton onClick={async () => { await clearThumbCache(); clearChunkCache(); await refreshCache(); notify("Cache cleared"); }}>
          <ListItemIcon><CleaningServicesRounded /></ListItemIcon>
          <ListItemText primary="Clear cache" secondary={`Thumbnails ${fmtSize(cache.thumbs)} · streaming ${fmtSize(cache.chunks)}`} />
        </ListItemButton>
        <WideRow icon={<StorageRounded />} primary="Streaming memory cache" action={
          <Select size="small" value={s.cacheMB} onChange={(e) => s.set({ cacheMB: Number(e.target.value) })} inputProps={{ "aria-label": "Streaming cache size" }}>
            {[32, 64, 128, 256].map((v) => <MenuItem key={v} value={v}>{v} MB</MenuItem>)}
          </Select>} />
        <ListItemButton onClick={() => { clearPlayback(); notify("Playback & recent history cleared"); }}>
          <ListItemIcon><PlayCircleRounded /></ListItemIcon>
          <ListItemText primary="Clear recent & continue-watching history" />
        </ListItemButton>
        {demo && (
          <ListItemButton onClick={async () => { if (await confirm("Delete demo data?", "All demo files in this browser will be deleted.", "Delete", true)) { await DemoBackend.clearAll(); await sync(); } }}>
            <ListItemIcon><DeleteRounded color="error" /></ListItemIcon>
            <ListItemText primary="Delete demo data" primaryTypographyProps={{ color: "error" }} />
          </ListItemButton>
        )}
      </Section>

      <Section title="App updates">
        <UpdateRow />
        <Toggle icon={<SystemUpdateRounded />} primary="Check for updates automatically" secondary="Looks for a new release when the app starts and downloads it in the background, ready for the next start"
          checked={s.autoUpdate} onChange={(v: boolean) => s.set({ autoUpdate: v })} />
      </Section>

      <Section title="About">
        <ListItem>
          <ListItemIcon><InfoRounded /></ListItemIcon>
          <ListItemText primary={`${APP_NAME} ${APP_VERSION} · ${platformName()}`} secondary={`Files live in your own Telegram account. This app talks to Telegram directly from your device — there is no server in between. ${files.length} files indexed.`} />
        </ListItem>
        {desk && (
          <ListItemButton onClick={openShortcuts} data-testid="settings-shortcuts">
            <ListItemIcon><KeyboardRounded /></ListItemIcon>
            <ListItemText primary="Keyboard shortcuts" secondary="Every shortcut in one list. Press ? any time to see it." />
          </ListItemButton>
        )}
        <ListItemButton onClick={() => openReport()} data-testid="settings-report">
          <ListItemIcon><BugReportRounded /></ListItemIcon>
          <ListItemText primary="Report a problem" secondary="Opens a report on GitHub with the details filled in. Nothing is sent until you submit it there." />
        </ListItemButton>
      </Section>
    </>
  );
  const pin = pinSetup && <PinSetup onClose={(ok) => { setPinSetup(false); if (ok) notify("PIN saved"); }} />;
  const groupPage = current && (
    <Box key={current.key} sx={{ animation: "setIn var(--go-mid) both", "@media (prefers-reduced-motion: reduce)": { animation: "none" } }} data-testid={`settings-group-${current.key}`}>
      <Shown.Provider value={current}>{body}</Shown.Provider>
    </Box>
  );
  const anim = <style>{"@keyframes setIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}"}</style>;

  if (desk) {
    return (
      <Box sx={{ display: "grid", gridTemplateColumns: "210px minmax(0, 1fr)", gap: 4, alignItems: "start", [TIGHT]: { gridTemplateColumns: "minmax(0, 1fr)", gap: 2.5 } }}>
        {anim}
        <Box component="nav" aria-label="Settings" sx={{ position: "sticky", top: 0, display: "grid", gap: 0.25, [TIGHT]: { position: "static", display: "flex", flexWrap: "wrap", gap: 0.5 } }} data-testid="settings-nav">
          {groups.map((g) => {
            const on = g.key === current!.key;
            return (
              <Box key={g.key} component="button" onClick={() => setUI({ settingsGroup: g.key })} aria-current={on ? "page" : undefined} data-testid={`settings-nav-${g.key}`}
                sx={{ all: "unset", cursor: "pointer", display: "flex", alignItems: "center", gap: 1.25, px: 1.25, height: 38, borderRadius: "9px", fontSize: 14, fontWeight: on ? 650 : 500,
                  color: on ? "text.primary" : "text.secondary", bgcolor: on ? "action.selected" : "transparent", transition: "background-color var(--go-fast), color var(--go-fast)",
                  "&:hover": { bgcolor: on ? "action.selected" : "action.hover", color: "text.primary" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" }, "& svg": { fontSize: 19 } }}>
                {GROUP_ICONS[g.key]}{g.title}
              </Box>
            );
          })}
        </Box>
        <Box sx={{ minWidth: 0, maxWidth: 760 }}>
          <Typography component="h2" fontSize={22} fontWeight={750} letterSpacing="-.01em" sx={{ mb: 2 }}>{current!.title}</Typography>
          {groupPage}
        </Box>
        {pin}
      </Box>
    );
  }

  return (
    <Box sx={{ px: 2, pb: 16, pt: "max(12px, env(safe-area-inset-top))", maxWidth: 720, mx: "auto" }}>
      {anim}
      {current ? (
        <>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, py: 0.5, ml: -1 }}>
            <IconButton onClick={() => setUI({ settingsGroup: null })} aria-label="All settings" data-testid="settings-back"><ArrowBackRounded /></IconButton>
            <Typography component="h2" variant="h6" fontWeight={700}>{current.title}</Typography>
          </Box>
          {groupPage}
        </>
      ) : (
        <Box sx={{ animation: "setIn var(--go-mid) both" }}>
          <Typography component="h2" variant="h6" fontWeight={700} sx={{ py: 1 }}>Settings</Typography>
          <Card component="button" onClick={() => setUI({ settingsGroup: "account" })} data-testid="settings-account-card"
            sx={{ all: "unset", boxSizing: "border-box", width: "100%", display: "flex", alignItems: "center", gap: 1.75, p: 2, mb: 2, cursor: "pointer", borderRadius: "16px", bgcolor: "background.paper" }}>
            <Avatar sx={{ bgcolor: "primary.main", color: "primary.contrastText", width: 48, height: 48, fontWeight: 800 }}>{account?.name?.[0] || <AccountCircleRounded />}</Avatar>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography fontWeight={700} noWrap>{account?.name || "Telegram account"}</Typography>
              <Typography variant="body2" color="text.secondary" noWrap>{demo ? "Demo mode · files stay in this browser" : account?.username ? `@${account.username}` : "Logged in with Telegram"}</Typography>
            </Box>
            <ChevronRightRounded sx={{ color: "text.secondary" }} />
          </Card>
          <Card sx={{ borderRadius: "16px" }}>
            <List disablePadding>
              {groups.filter((g) => g.key !== "account").map((g, i) => (
                <ListItemButton key={g.key} onClick={() => setUI({ settingsGroup: g.key })} divider={i < groups.length - 2} data-testid={`settings-nav-${g.key}`} sx={{ py: 1.25 }}>
                  <ListItemIcon>{GROUP_ICONS[g.key]}</ListItemIcon>
                  <ListItemText primary={g.title} secondary={g.sub} primaryTypographyProps={{ fontWeight: 600 }} secondaryTypographyProps={{ noWrap: true }} />
                  <ChevronRightRounded sx={{ color: "text.secondary" }} />
                </ListItemButton>
              ))}
            </List>
          </Card>
        </Box>
      )}
      {pin}
    </Box>
  );
}

const GROUP_ICONS: Record<string, React.ReactNode> = {
  account: <AccountCircleRounded />, backup: <BackupRounded />, sharing: <ShareRounded />, search: <ImageSearchRounded />,
  uploads: <UploadRounded />, privacy: <ShieldRounded />, appearance: <PaletteRounded />, device: <StorageRounded />, about: <InfoRounded />,
};
