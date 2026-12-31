import { onSignInEnded } from "./core/plainError";
import { enginesBundled } from "./core/engines";
import {
  CreateNewFolderRounded, DocumentScannerRounded, DriveFolderUploadRounded, FolderRounded, HomeRounded, PermMediaRounded, SettingsRounded,
  SwapVertRounded, UploadFileRounded, BookmarkAddRounded, AddRounded,
} from "@mui/icons-material";
import {
  Badge, BottomNavigation, BottomNavigationAction, Box, CircularProgress, CssBaseline, Drawer, Fab, GlobalStyles, List, ListItemButton,
  ListItemIcon, ListItemText, ThemeProvider, Typography, useMediaQuery,
} from "@mui/material";
import { Logo } from "./ui/Logo";
import { useEffect, useMemo, useRef } from "react";
import { isAndroidApp, native } from "./core/android";
import { createFolder, useLibrary } from "./core/library";
import { joinPath, normPath, parentPath } from "./core/meta";
import { installDesktopBack } from "./core/desktopBack";
import { installShortcutKey, ShortcutSheet } from "./core/shortcutSheet";
import { nimbusShortcuts } from "./ui/shortcuts";
import { navBack, navForward } from "./ui/desk/nav";
import { restore } from "./core/session";
import { useSecurity } from "./core/security";
import { autoCheck, confirmStarted } from "./core/updates";
import "./core/cameraRoll"; // camera backup on Android: registers itself with the backup runner
import { startBackups } from "./core/backup";
import { trayBridge } from "./core/tray";
import { startAccountCopy } from "./core/accountCopy";
import { startMirror } from "./core/mirror";
import { resumeCopies } from "./core/chatCopy";
import { startDrive } from "./core/drive";
import { initPhotoSearch } from "./core/photoAI";
import { initTextSearch } from "./core/textSearch";
import { initPeople } from "./core/people";
import { useSettings } from "./core/settings";
import { initServiceWorker, takeSharedFiles } from "./core/stream";
import { useBackups } from "./core/backup";
import { useKeepGoing } from "./ui/keepGoing";
import { ActivityLine, useFinishNotices } from "./ui/Activity";
import { useWidgetStatus } from "./ui/widgetStatus";
import { pastedFiles } from "./core/pasted";
import { enqueueUploads, loadTransferState, useTransfers } from "./core/transfers";
import { makeTheme } from "./theme";
import { GlobalDialogs, ScreenHeading } from "./ui/common";
import { AppBoundary, ProblemToast, ReportDialog } from "./ui/ReportProblem";
import { setWhere } from "./core/problems";
import { FileSheet } from "./ui/FileSheet";
import { Files } from "./ui/Files";
import { HomeScreen } from "./ui/homes/Homes";
import { Notices } from "./ui/desk/Browser";
import { Insights } from "./ui/Insights";
import { Chats } from "./ui/Chats";
import { Spaces } from "./ui/Spaces";
import { TagDialog } from "./ui/TagDialog";
import { Login } from "./ui/Login";
import { Media } from "./ui/Media";
import { AuthDialog, LockScreen } from "./ui/Security";
import { Settings } from "./ui/Settings";
import { DESK_QUERY, busy, choose, confirm, askSignInAgain, getUploadTarget, go, notify, openFolder, notifyError, pickFolder, pickUpload, prompt, setUI, ui, useUI, type Tab } from "./ui/store";
import { VersionsDialog } from "./ui/VersionsDialog";
import { WhatsNewDialog } from "./ui/WhatsNew";
import { RenameManyDialog } from "./ui/RenameMany";
import { onUploadSaved, watchUploadBot } from "./core/uploadBot";
import { UploadLinkDialog } from "./ui/UploadLinks";
import { Scanner, scanBack } from "./ui/Scanner";
import { BackupHealthDialog, useBackupWarning } from "./ui/BackupHealth";
import { AlbumLinkDialog } from "./ui/AlbumLinks";
import { Transfers } from "./ui/Transfers";
import { useVaultLock } from "./ui/Vault";
import { SendDialog } from "./ui/SendDialog";
import { FullPlayer, MiniPlayer } from "./ui/viewers/AudioPlayer";
import { toggle as toggleAudio, useAudio } from "./ui/viewers/audio";
import { Viewer } from "./ui/viewers/Viewer";
import { useState } from "react";
import { APP_NAME, NS } from "./config";
import { EASE_OUT, MID, MOTION_CSS } from "./core/motion";
import { PullRefresh } from "./ui/PullRefresh";
import { TILE_CSS, tileVars } from "./ui/tileCss";
import { DeskShell } from "./ui/desk/DeskShell";
import { macInset } from "./ui/desk/data";

/** Room above full-screen views: the phone's notch, or the window buttons of the Mac app (which has no title bar). */
/** A tab's icon gives a small bounce when it becomes the open one; pressing one dips it a little. */
const NAV_POP_CSS = `
${MOTION_CSS}
@keyframes navPop{0%{transform:scale(1)}35%{transform:scale(.84)}70%{transform:scale(1.1)}100%{transform:scale(1)}}
.Mui-selected .nav-pill svg,[aria-current=page] .ico svg{animation:navPop var(--go-slow)}
.nav-pill svg,.ico svg{transition:transform var(--go-fast)}
.MuiBottomNavigationAction-root:active .nav-pill svg,button:active>.ico svg{transform:scale(.88)}
@keyframes navGrow{from{transform:scaleX(.45);opacity:0}}
@media (prefers-reduced-motion:reduce){.Mui-selected .nav-pill svg,.Mui-selected .nav-pill::before,[aria-current=page] .ico svg{animation:none!important}}
img.nb-fade{opacity:0;transition:opacity var(--go-slow)}
img.nb-fade.on{opacity:1}
@keyframes nbTabIn{from{opacity:0}to{opacity:1}}
.nb-tab,.nb-view{animation:nbTabIn var(--go-mid) both}
@media (prefers-reduced-motion:reduce){img.nb-fade{transition:none}.nb-tab{animation:none}}
`;

const TOP_INSET_CSS = { ":root": { "--top-inset": macInset() ? "30px" : "env(safe-area-inset-top, 0px)" } };
/** Mac app: the strip above full-screen views drags the window, like a title bar. */
const OVERLAYS = ["photo-viewer", "video-player", "text-viewer", "pdf-viewer", "archive-viewer", "scanner"].map((t) => `[data-testid=${t}]`).join(", ");
const MAC_DRAG_CSS = {
  [`:is(${OVERLAYS})::before, .MuiDialog-paperFullScreen::before`]: { content: '""', position: "absolute", top: 0, left: 80, right: 0, height: 26, WebkitAppRegion: "drag", zIndex: 2000 },
} as any;


/** What each screen is called, for its (screen-reader) heading. */
export const SCREEN_NAMES: Record<string, string> = { home: "Home", files: "Files", media: "Media", transfers: "Transfers", settings: "Settings" };

let bootPromise: Promise<void> | null = null;
function boot() {
  return (bootPromise ||= (async () => {
    await initServiceWorker();
    await loadTransferState();
    confirmStarted(); // new screens that came over the air started fine
    setTimeout(autoCheck, 4000);
    startBackups();
    void enginesBundled();
    resumeCopies();
    startDrive();
    startMirror();
    startAccountCopy();
    // Closed to the tray: nothing goes on playing without a window.
    trayBridge()?.onHidden(() => {
      if (useAudio.getState().playing) toggleAudio(false);
      document.querySelectorAll("video").forEach((v) => v.pause());
    });
    try {
      await restore();
    } catch (e: any) {
      console.error(e);
      notifyError(e, "Couldn't reconnect");
    }
    initPhotoSearch();
    initTextSearch();
    initPeople();
  })());
}

const TABS: { key: Tab; label: string; Icon: any }[] = [
  { key: "home", label: "Home", Icon: HomeRounded },
  { key: "files", label: "Files", Icon: FolderRounded },
  { key: "media", label: "Media", Icon: PermMediaRounded },
  { key: "transfers", label: "Transfers", Icon: SwapVertRounded },
  { key: "settings", label: "Settings", Icon: SettingsRounded },
];

function currentFolder() {
  const s = ui();
  return s.tab === "files" && s.mode === "browse" ? s.folder : "/";
}

async function startUploads(list: File[], folder: string, src: "main" | "saved" = "main", vault = false) {
  if (!list.length) return;
  // Same name already in this folder: replace it (keeping it as an earlier version) or keep both.
  let replace = new Map<string, string>();
  if (!vault && src === "main" && normPath(folder) !== "/Quick Save") {
    const here = new Map(useLibrary.getState().files.filter((f) => !f.trashed && !f.vault && f.src === "main" && f.folder === normPath(folder)).map((f) => [f.name.toLowerCase(), f.key]));
    const clash = list.filter((f) => here.has(f.name.toLowerCase()));
    if (clash.length) {
      const answer = await choose(
        clash.length === 1 ? `“${clash[0].name}” is already here` : `${clash.length} files are already here`,
        `${folder === "/" ? "All files" : folder} already has ${clash.length === 1 ? "a file" : "files"} with the same name.\nReplace keeps the current ${clash.length === 1 ? "one" : "ones"} as an earlier version, which you can restore from Version history.`,
        [{ label: "Keep both", value: "both" }, { label: "Replace", value: "replace", primary: true }],
      );
      if (!answer) return;
      if (answer === "replace") replace = new Map(clash.map((f) => [f.name, here.get(f.name.toLowerCase())!]));
    }
  }
  enqueueUploads(list, folder, src, vault, { supersede: (f) => replace.get(f.name) });
  notify(`${vault ? "Encrypting and uploading" : "Uploading"} ${list.length} file${list.length > 1 ? "s" : ""}${vault ? " to your vault" : ""}`, { label: "View", run: () => go("transfers") });
}

function UploadMenu() {
  const open = useUI((s) => s.uploadMenu);
  const close = () => setUI({ uploadMenu: false });
  const folder = currentFolder();
  const items = [
    { icon: <UploadFileRounded />, label: "Upload files", sub: `To ${folder === "/" ? "Home" : folder}`, run: () => pickUpload(folder) },
    // Android's file picker can't choose folders, so this is browser-only.
    ...(isAndroidApp ? [] : [{ icon: <DriveFolderUploadRounded />, label: "Upload a folder", sub: "Keeps the folder structure", run: () => pickUpload(folder, "main", true) }]),
    { icon: <DocumentScannerRounded />, label: "Scan a document", sub: "Photos of pages become a PDF", run: () => setUI({ uploadMenu: false, scan: folder }) },
    { icon: <BookmarkAddRounded />, label: "Quick save to Saved Messages", sub: "Also available from Android's Share menu", run: () => pickUpload("/Quick Save", "saved") },
    {
      icon: <CreateNewFolderRounded />, label: "New folder", sub: "", run: async () => {
        close();
        const name = await prompt("New folder", "Folder name", "", { ok: "Create" });
        if (name?.trim()) await busy("Creating folder…", () => createFolder(joinPath(folder, name.replace(/\//g, "-"))));
      },
    },
  ];
  return (
    <Drawer anchor="bottom" open={open} onClose={close} PaperProps={{ sx: { borderTopLeftRadius: 28, borderTopRightRadius: 28, maxWidth: 640, mx: "auto" } }}>
      <Box sx={{ width: 36, height: 4, bgcolor: "divider", borderRadius: 2, mx: "auto", mt: 1.5 }} />
      <List sx={{ p: 1.5 }}>
        {items.map((it) => (
          <ListItemButton key={it.label} onClick={it.run} sx={{ py: 1.5 }}>
            <ListItemIcon>{it.icon}</ListItemIcon>
            <ListItemText primary={it.label} secondary={it.sub || undefined} />
          </ListItemButton>
        ))}
      </List>
    </Drawer>
  );
}

function Shell() {
  const desk = useUI((s) => s.desk);
  const tab = useUI((s) => s.tab);
  const viewer = useUI((s) => s.viewer);
  const page = useUI((s) => s.page);
  const active = useTransfers((s) => s.transfers.filter((t) => t.status === "running" || t.status === "queued").length);
  const hasAudio = useAudio((s) => s.queue.length > 0);
  const filesMode = useUI((s) => s.mode);
  const vaultStatus = useLibrary((s) => s.vaultStatus);
  const inVault = tab === "files" && filesMode === "vault";
  useVaultLock();
  useBackupWarning(notify);
  useWidgetStatus();
  useFinishNotices();
  useKeepGoing();
  // Background work found the Telegram login has ended: offer "Sign in again".
  useEffect(() => onSignInEnded(() => askSignInAgain()), []);
  // A short fade into the new tab (opacity only, so nothing fixed moves; off with reduced motion).
  const mainRef = useRef<HTMLElement>(null);
  const firstTab = useRef(true);
  useEffect(() => {
    if (firstTab.current) { firstTab.current = false; return; }
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) mainRef.current?.animate?.([{ opacity: 0.4 }, { opacity: 1 }], { duration: MID, easing: EASE_OUT });
  }, [tab]);
  // Opened from the stopped-backup notification or a home-screen widget button.
  useEffect(() => {
    const open = () => {
      const what = (window as any).NimbusAndroid?.takeOpen?.();
      if (what === "backup-health") {
        if (useBackups.getState().list.length) setUI({ backupHealth: true });
      } else if (what === "upload") {
        go("files");
        setUI({ uploadMenu: true });
      } else if (what === "search") go("files", { searchOpen: true });
      else if (what === "photos") go("media");
      else if (what === "transfers") go("transfers");
    };
    open();
    window.addEventListener("nimbus-open", open);
    return () => window.removeEventListener("nimbus-open", open);
  }, []);
  // For "Report a problem": which screen it happened on (just its name).
  useEffect(() => setWhere(`${desk ? "desktop " : ""}${tab}${inVault ? " (vault)" : ""}${viewer ? " · viewer" : ""}`), [desk, tab, inVault, viewer]);

  // Inside the APK: keep the screen on while files are moving, so Android doesn't freeze them.
  useEffect(() => {
    native?.keepAwake?.(active > 0);
  }, [active > 0]);

  // Android back button closes an open viewer instead of leaving the app.
  useEffect(() => {
    let pushed = false;
    let ignore = false;
    const overlay = (s: ReturnType<typeof useUI.getState>) => !!(s.viewer || s.scan !== null || s.page || (!s.desk && s.tab === "settings" && s.settingsGroup));
    const unsub = useUI.subscribe((s, prev) => {
      if (overlay(s) && !overlay(prev) && !pushed) {
        history.pushState({ nimbus: "overlay" }, "");
        pushed = true;
      }
      if (!overlay(s) && overlay(prev) && pushed) {
        pushed = false;
        ignore = true;
        history.back();
      }
    });
    const onPop = () => {
      if (ignore) return void (ignore = false);
      if (pushed) {
        pushed = false;
        const s = useUI.getState();
        if (!s.viewer && s.scan !== null) {
          // One step back in the scanner; it asks before pages are lost, and closes itself.
          history.pushState({ nimbus: "overlay" }, "");
          pushed = true;
          return scanBack();
        }
        setUI(s.viewer ? { viewer: null } : s.page ? { page: null } : { settingsGroup: null });
      }
    };
    window.addEventListener("popstate", onPop);
    // Desktop app: a two-finger swipe (Mac), the mouse's back button or ⌘[ goes back: out of a viewer
    // or page, out of a search, then up a folder.
    installShortcutKey(() => useUI.getState().desk);
    installDesktopBack(() => {
      const s = useUI.getState();
      if (s.dialog) return false;
      if (overlay(s)) {
        history.back();
        return true;
      }
      if (s.desk) return navBack(); // the same as the ← button in the top bar
      if (s.tab === "files" && (s.query || s.searchOpen)) {
        setUI({ query: "", searchOpen: false });
        return true;
      }
      if (s.tab === "files" && s.mode === "browse" && s.folder !== "/") {
        openFolder(parentPath(s.folder));
        return true;
      }
      return false;
    }, { forward: () => !!useUI.getState().desk && navForward() });
    return () => {
      unsub();
      window.removeEventListener("popstate", onPop);
    };
  }, []);

  // Drag & drop upload (desktop), and Ctrl/⌘V with a picture or files copied.
  useEffect(() => {
    const add = (files: File[]) => {
      const lock = useSecurity.getState();
      if (lock.lockOnOpen && lock.pinHash && !lock.unlocked) return; // the lock screen is up
      const s = ui();
      if (s.tab === "files" && s.mode === "vault") {
        // On the vault screen: encrypt them, or refuse while it's locked.
        if (useLibrary.getState().vaultStatus !== "unlocked") return notify("Unlock the vault first to add files to it.");
        return startUploads(files, "/", "main", true);
      }
      startUploads(files, currentFolder());
    };
    const paste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files || []);
      const t = e.target;
      // Typing somewhere, or something open on top: the paste is meant for that.
      if (!files.length || (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
      const s = ui();
      if (s.dialog || s.viewer || s.page || document.querySelector(".MuiDialog-root, .MuiDrawer-root")) return;
      e.preventDefault();
      add(pastedFiles(files));
    };
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      if (!e.dataTransfer?.files.length) return;
      add(Array.from(e.dataTransfer.files));
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("paste", paste);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  // Upload links: answer the upload bot while the app is open, and say when files come in.
  useEffect(() => {
    onUploadSaved((n, folder, from) => notify(`${n === 1 ? "A file" : `${n} files`} from ${from} arrived in ${folder}`));
    watchUploadBot();
  }, []);

  // Files shared to the app from Android's share sheet (installed web app or APK).
  useEffect(() => {
    const intake = () =>
      takeSharedFiles().then(async ({ files, pick }) => {
        if (!files.length) return;
        const what = `${files.length} shared file${files.length > 1 ? "s" : ""}`;
        let to: string | null = pick ? "folder" : pick === false ? "quick" : null;
        if (!to) {
          to = await choose("Save shared files", `Where should the ${what} go?`, [
            { label: "Choose a folder", value: "folder", primary: true },
            { label: "Quick Save", value: "quick" },
          ]);
        } else if (to === "quick" && !(await confirm("Quick Save", `Save ${what} to Saved Messages?`, "Save"))) {
          to = null;
        }
        if (to === "quick") startUploads(files, "/Quick Save", "saved");
        else if (to === "folder") {
          const dest = await pickFolder(`Save ${what}`, "Save here");
          if (dest) startUploads(files, dest, "main");
        }
      });
    if (isAndroidApp) {
      intake();
      window.addEventListener(`${NS}-shared`, intake);
      return () => window.removeEventListener(`${NS}-shared`, intake);
    }
    if (!new URLSearchParams(location.search).has("shared")) return;
    history.replaceState(null, "", location.pathname);
    intake();
  }, []);

  const overlays = (
    <>
      <FileSheet />
      <WhatsNewDialog />
      <ShortcutSheet groups={nimbusShortcuts()} />
      <VersionsDialog />
      <RenameManyDialog />
      <UploadMenu />
      <TagDialog />
      <SendDialog />
      <UploadLinkDialog />
      <BackupHealthDialog />
      <AlbumLinkDialog />
      <Viewer />
      <Scanner />
      <input id="nimbus-file-input" type="file" multiple hidden onChange={(e) => {
        const t = getUploadTarget();
        startUploads(Array.from(e.target.files || []), t.folder, t.src === "saved" ? "saved" : "main", !!t.vault);
        e.target.value = "";
      }} />
      <input id="nimbus-dir-input" type="file" multiple hidden {...({ webkitdirectory: "", directory: "" } as any)} onChange={(e) => {
        const t = getUploadTarget();
        const list = Array.from(e.target.files || []);
        for (const f of list) {
          const rel = (f as any).webkitRelativePath || f.name;
          enqueueUploads([f], joinPath(t.folder, rel.split("/").slice(0, -1).join("/")));
        }
        if (list.length) notify(`Uploading ${list.length} files with their folders`, { label: "View", run: () => go("transfers") });
        e.target.value = "";
      }} />
    </>
  );

  if (desk) {
    return (
      <>
        <DeskShell />
        <MiniPlayer />
        <FullPlayer />
        {overlays}
      </>
    );
  }

  return (
    <Box sx={{ minHeight: "100dvh" }}>
      <Box component="main" ref={mainRef}>
        <ScreenHeading>{`${APP_NAME}: ${SCREEN_NAMES[tab] || tab}`}</ScreenHeading>
        <Box key={tab} className="nb-tab">
          {tab === "home" && <HomeScreen notices={<Notices />} />}
          {tab === "files" && <Files />}
          {tab === "media" && <Media />}
          {tab === "transfers" && <Transfers />}
          {tab === "settings" && <Settings />}
        </Box>
      </Box>
      {(tab === "home" || tab === "files") && !viewer && !page && (!inVault || vaultStatus === "unlocked") && (
        <Fab color="primary" variant="extended" onClick={() => (inVault ? pickUpload("/", "main", false, true) : setUI({ uploadMenu: true }))} data-testid="upload-fab"
          sx={{ position: "fixed", right: 20, bottom: `calc(${hasAudio ? 156 : 92}px + var(--activity-h, 0px) + env(safe-area-inset-bottom))`, height: 60, borderRadius: 5, px: 2.5, gap: 1, fontSize: 16, fontWeight: 700, textTransform: "none" }}>
          {inVault ? <><UploadFileRounded />Upload</> : <><AddRounded />New</>}
        </Fab>
      )}
      <PullRefresh on={(tab === "home" || tab === "files" || tab === "media") && !viewer && !page} />
      <MiniPlayer />
      <FullPlayer />
      <Box sx={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 1050, pb: "env(safe-area-inset-bottom)", bgcolor: "background.paper", borderTop: 1, borderColor: "divider" }}>
        <ActivityLine variant="bar" />
        <BottomNavigation showLabels value={tab} onChange={(_, v) => go(v)} sx={{ maxWidth: 720, mx: "auto" }}>
          {TABS.map(({ key, label, Icon }) => (
            <BottomNavigationAction key={key} value={key} label={label} data-testid={`nav-${key}`} onClick={() => key === tab && tapAgain(key)}
              icon={
                <Box className="nav-pill" sx={{ px: 2.5, py: 0.5, borderRadius: 4, display: "grid", placeItems: "center" }}>
                  {key === "transfers" ? <Badge color="primary" badgeContent={active} max={99}><Icon /></Badge> : <Icon />}
                </Box>
              } />
          ))}
        </BottomNavigation>
      </Box>
      {page === "insights" && <Insights />}
      {page === "chats" && <Chats />}
      {page === "spaces" && <Spaces />}
      {overlays}
    </Box>
  );
}

/** Tapping the open tab again: back to its start (Files: the top folder) and up to the top. */
function tapAgain(key: Tab) {
  const s = ui();
  if (key === "files" && (s.folder !== "/" || s.query || s.searchOpen || s.mode !== "browse")) openFolder("/");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
}

export function App() {
  const { theme: pref, accent } = useSettings();
  const prefersDark = useMediaQuery("(prefers-color-scheme: dark)", { noSsr: true });
  // Computers and other wide screens with a mouse get the desktop shell (sidebar and top bar).
  const wide = useMediaQuery(DESK_QUERY, { noSsr: true }) && !isAndroidApp;
  const mode = pref === "system" ? (prefersDark ? "dark" : "light") : pref;
  const theme = useMemo(() => makeTheme(mode, accent, wide), [mode, accent, wide]);
  useEffect(() => {
    if (ui().desk !== wide) setUI({ desk: wide, selected: [], anchor: null, ctx: null });
  }, [wide]);
  const backend = useLibrary((s) => s.backend);
  const [booting, setBooting] = useState(true);
  const locked = useSecurity((s) => s.lockOnOpen && !!s.pinHash && !s.unlocked);

  useEffect(() => {
    boot().then(() => setBooting(false));
  }, []);

  useEffect(() => {
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", theme.palette.background.default));
    native?.setBars(theme.palette.background.default, mode === "light");
  }, [theme]);

  const deskMode = useUI((s) => s.desk);
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline enableColorScheme />
      <GlobalStyles styles={TOP_INSET_CSS} />
      <GlobalStyles styles={NAV_POP_CSS} />
      <GlobalStyles styles={tileVars} />
      <GlobalStyles styles={TILE_CSS} />
      {macInset() && <GlobalStyles styles={MAC_DRAG_CSS} />}
      <AppBoundary>
      {booting ? (
        <Box sx={{ minHeight: "100dvh", display: "grid", placeItems: "center", textAlign: "center" }}>
          <Box>
            <Logo sx={{ width: 72, height: 72, borderRadius: 4 }} />
            <CircularProgress size={24} sx={{ display: "block", mx: "auto", mt: 2 }} />
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Connecting…</Typography>
          </Box>
        </Box>
      ) : backend ? (
        <Shell />
      ) : (
        <Login />
      )}
      </AppBoundary>
      <GlobalDialogs />
      <ReportDialog />
      <ProblemToast bottom={deskMode ? 24 : 88} />
      <AuthDialog />
      <LockScreen />
      {macInset() && (booting || !backend || locked) && <Box sx={{ position: "fixed", top: 0, left: 80, right: 0, height: 28, zIndex: 5000, WebkitAppRegion: "drag" } as any} />}
    </ThemeProvider>
  );
}
