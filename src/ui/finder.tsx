/**
 * Global search: besides files, folders and tags, the search box finds settings, things to do
 * (upload, empty trash, storage insights…) and Telegram chats. Settings open on their section,
 * highlighted; actions run the same code as their buttons, with the same confirmations.
 */
import { groupOf } from "./settingsGroups";
import { FolderZipRounded, LoginRounded, SaveRounded, WebAssetOffRounded, ImageSearchRounded, MonitorHeartRounded, PhotoLibraryRounded, WorkspacesRounded } from "@mui/icons-material";
import { spacesAvailable } from "../core/spaces";
import { useBackups } from "../core/backup";
import { driveAvailable } from "../core/drive";
import { photoSearchAvailable } from "../core/photoAI";
import {
  AccountCircleRounded, BackupRounded, BrightnessMediumRounded, BookmarkAddRounded, CleaningServicesRounded, CloudQueueRounded,
  CameraAltRounded, CreateNewFolderRounded, DeleteSweepRounded, DeleteRounded, DriveFolderUploadRounded, FolderCopyRounded, ForumRounded, LanRounded,
  GroupsRounded, InfoRounded, InsightsRounded, LockRounded, OfflinePinRounded, PaletteRounded, PersonRounded, PlayCircleRounded,
  RestoreFromTrashRounded, ShieldRounded, SmartToyRounded, StarRounded, SwapVertRounded, SyncRounded, SystemUpdateRounded,
  TuneRounded, UploadFileRounded, UploadRounded, WarningAmberRounded, HistoryRounded, CampaignRounded, BookmarkRounded,
  ViewQuiltRounded,
} from "@mui/icons-material";
import { ListItemButton, ListItemIcon, ListItemText, ListSubheader } from "@mui/material";
import DocumentScannerRounded from "@mui/icons-material/DocumentScannerRounded";
import PeopleAltRounded from "@mui/icons-material/PeopleAltRounded";
import { useEffect, useState, type ReactNode } from "react";
import { isAndroidApp } from "../core/android";
import { backupAvailable } from "../core/backup";
import { trayAvailable } from "../core/tray";
import { mirrorAvailable } from "../core/mirror";
import { cameraAvailable } from "../core/cameraRoll";
import { chatsAvailable, telegramChats } from "../core/chats";
import { rank, type Entry } from "../core/finder";
import { createFolder, lockVault, sync, useLibrary } from "../core/library";
import { joinPath } from "../core/meta";
import { emptyFilters } from "../core/search";
import { useSettings } from "../core/settings";
import type { ChatRef } from "../core/types";
import { checkForUpdates, useUpdates } from "../core/updates";
import { actEmptyTrash, exportIndex } from "./actions";
import { busy, go, notify, pickUpload, prompt, setUI, ui, type FilesMode } from "./store";

// ---- settings ------------------------------------------------------------------------------

/** Settings sections, by their title in Settings (each card gets id `setting-<slug>`). */
export const settingId = (title: string) => `setting-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;

interface SettingEntry extends Entry {
  section: string;
  icon: ReactNode;
  when?: () => boolean;
}

const S = (section: string, label: string, keywords: string[], icon: ReactNode, when?: () => boolean): SettingEntry => ({ section, label, keywords, icon, when });

const SETTINGS: SettingEntry[] = [
  S("Telegram account", "Telegram account", ["account", "profile", "phone number", "username"], <AccountCircleRounded />),
  S("Telegram account", "Log out", ["sign out", "logout", "leave demo", "switch account"], <AccountCircleRounded />),
  S("Storage destination", "Storage destination", ["private channel", "saved messages", "where files are stored"], <CloudQueueRounded />),
  S("Folder backup", "Folder backup", ["back up a folder", "watch folder", "sync folder", "computer"], <FolderCopyRounded />, backupAvailable),
  S("Copy of your library", "Copy of your library", ["mirror", "external drive", "usb", "second copy", "download everything", "local copy", "hard drive"], <SaveRounded />, mirrorAvailable),
  S("Copy on a second Telegram account", "Copy on a second Telegram account", ["mirror", "another account", "second account", "banned", "lost account", "restore", "duplicate"], <PeopleAltRounded />),
  S("Running in the background", "Keep running when the window is closed", ["tray", "background", "minimize", "close window", "menu bar", "quit"], <WebAssetOffRounded />, trayAvailable),
  S("Running in the background", "Start when I log in", ["autostart", "startup", "start with windows", "login", "boot"], <LoginRounded />, trayAvailable),
  S("Nimbus as a drive", "Nimbus as a drive", ["network drive", "map drive", "webdav", "explorer", "finder", "mount", "connect to server"], <LanRounded />, driveAvailable),
  S("Photo search", "Search photos by what's in them", ["photo search", "find photos", "ai", "image search", "what's in the photo", "objects", "scenes"], <ImageSearchRounded />, photoSearchAvailable),
  S("Camera backup", "Camera backup", ["back up photos", "camera roll", "gallery", "auto upload", "phone photos", "videos"], <CameraAltRounded />, cameraAvailable),
  S("Uploads & file splitting", "Split big files", ["file splitting", "part size", "chunk", "premium", "2 gb", "4 gb", "uploads"], <UploadRounded />),
  S("Uploads & file splitting", "Files uploaded at once", ["parallel", "simultaneous", "speed", "uploads"], <UploadRounded />),
  S("Uploads & file splitting", "Integrity checksum (SHA-256)", ["hash", "verify", "checksum"], <ShieldRounded />),
  S("Uploads & file splitting", "Make thumbnails", ["previews", "thumbnail"], <PaletteRounded />),
  S("Playback", "Play next video automatically", ["autoplay", "next episode"], <PlayCircleRounded />),
  S("Playback", "Continue where I left off", ["resume", "remember position", "playback"], <PlayCircleRounded />),
  S("Protected storage", "PIN", ["set a pin", "change pin", "passcode", "password", "remove pin"], <LockRounded />),
  S("Protected storage", "Protected Storage Mode", ["ask for pin", "protect deleting"], <LockRounded />),
  S("Protected storage", "Lock app on open", ["app lock", "lock screen"], <LockRounded />),
  S("Protected storage", "Fingerprint / face unlock", ["biometric", "face id", "touch id", "fingerprint"], <LockRounded />),
  S("Protected storage", "Confirm before deleting", ["delete confirmation", "ask before deleting"], <DeleteRounded />),
  S("Appearance", "Theme", ["dark mode", "light mode", "system theme", "night mode", "appearance"], <BrightnessMediumRounded />),
  S("Appearance", "Accent color", ["colour", "color", "palette", "appearance"], <PaletteRounded />),
  S("Appearance", "Home screen", ["layout", "drive", "dashboard", "browse by type", "categories", "search first", "home layout", "appearance"], <ViewQuiltRounded />),
  S("Backup & restore", "Back up & restore settings", ["export settings", "import settings", "new phone", "backup"], <BackupRounded />),
  S("Import from Google Photos", "Import from Google Photos", ["google takeout", "move from google", "photos export", "zip", "albums", "switch"], <FolderZipRounded />),
  S("Cache", "Clear cache", ["thumbnails", "streaming cache", "free space", "memory"], <CleaningServicesRounded />),
  S("Cache", "Clear recent & continue-watching history", ["history", "recent files", "continue watching"], <HistoryRounded />),
  S("App updates", "Check for updates automatically", ["auto update", "new version", "releases"], <SystemUpdateRounded />),
  S("Upload links", "Upload links", ["file request", "receive files", "collect files", "share folder", "upload bot", "bot token", "botfather"], <SmartToyRounded />),
  S("Album links", "Album links", ["share album", "share photos", "public link", "gallery link", "send photos"], <PhotoLibraryRounded />),
  S("Downloader bot", "Downloader bot", ["leech", "bot", "downloads"], <SmartToyRounded />),
  S("About", "About Nimbus", ["version", "app info"], <InfoRounded />),
];

/** Open Settings on one section and highlight it for a moment. */
export function openSetting(section: string) {
  go("settings", { page: null, query: "", searchOpen: false, settingsGroup: groupOf(section) });
  let tries = 0;
  const find = () => {
    const el = document.getElementById(settingId(section));
    if (!el) return ++tries < 20 && setTimeout(find, 50);
    el.scrollIntoView({ block: "start", behavior: "smooth" });
    el.animate?.([{ boxShadow: "0 0 0 3px rgba(120, 170, 255, 0.95)" }, { boxShadow: "0 0 0 3px rgba(120, 170, 255, 0)" }], { duration: 2200, easing: "ease-in" });
  };
  setTimeout(find, 30);
}

// ---- actions -------------------------------------------------------------------------------

interface ActionEntry extends Entry {
  id: string;
  icon: ReactNode;
  sub?: string;
  run: () => unknown;
  when?: () => boolean;
}

/** Where uploads and new folders go: the folder being browsed, else the top. */
const here = () => {
  const s = ui();
  return s.tab === "files" && s.mode === "browse" ? s.folder : "/";
};
const mode = (m: FilesMode) => () => go("files", { mode: m, category: "all", query: "", searchOpen: false, page: null, filters: emptyFilters(), folder: "/" });

export async function newFolderIn(folder: string) {
  const name = await prompt("New folder", "Folder name", "", { ok: "Create" });
  if (name?.trim()) await busy("Creating folder…", () => createFolder(joinPath(folder, name.replace(/\//g, "-"))));
}

const A = (id: string, label: string, keywords: string[], icon: ReactNode, run: () => unknown, when?: () => boolean, sub?: string): ActionEntry =>
  ({ id, label, keywords, icon, run, when, sub });

const ACTIONS: ActionEntry[] = [
  A("upload", "Upload files", ["add files", "import", "send files"], <UploadFileRounded />, () => pickUpload(here())),
  A("upload-folder", "Upload a folder", ["add folder", "import folder"], <DriveFolderUploadRounded />, () => pickUpload(here(), "main", true), () => !isAndroidApp),
  A("scan", "Scan a document", ["scanner", "camera", "receipt", "paper", "pdf from photos", "photos to pdf"], <DocumentScannerRounded />, () => setUI({ scan: here() })),
  A("new-folder", "New folder", ["create folder", "make folder", "add folder"], <CreateNewFolderRounded />, () => newFolderIn(here())),
  A("quick-save", "Quick save to Saved Messages", ["saved messages", "quick save"], <BookmarkAddRounded />, () => pickUpload("/Quick Save", "saved")),
  A("backup-health", "Backup health", ["backup stopped", "camera backup", "folder backup", "last backup", "backup status"], <MonitorHeartRounded />, () => setUI({ backupHealth: true }), () => useBackups.getState().list.length > 0),
  A("starred", "Starred files", ["favorites", "favourites", "stars"], <StarRounded />, mode("favorites")),
  A("recent", "Recent files", ["latest", "recently added", "opened"], <HistoryRounded />, mode("recent")),
  A("offline", "Offline files", ["kept offline", "downloaded", "no internet"], <OfflinePinRounded />, mode("offline")),
  A("duplicates", "Find duplicate files", ["duplicates", "same file", "copies", "clean up"], <FolderCopyRounded />, mode("duplicates")),
  A("missing", "Missing parts", ["broken files", "incomplete", "split files"], <WarningAmberRounded />, mode("missing")),
  A("trash", "Trash", ["deleted files", "bin", "recycle", "restore"], <RestoreFromTrashRounded />, mode("trash")),
  A("empty-trash", "Empty trash", ["delete forever", "clean up"], <DeleteSweepRounded />, actEmptyTrash, () => useLibrary.getState().files.some((f) => f.trashed)),
  A("vault", "Private vault", ["hidden files", "secret", "encrypted", "locker"], <ShieldRounded />,
    () => go("files", { mode: "vault", category: "all", query: "", searchOpen: false, page: null })),
  A("lock-vault", "Lock the private vault", ["close vault"], <LockRounded />, () => { lockVault(); notify("Vault locked"); }, () => useLibrary.getState().vaultStatus === "unlocked"),
  A("insights", "Library health", ["storage insights", "health", "backup status", "cache", "space used", "largest files", "big files", "usage", "clean up"], <InsightsRounded />, () => setUI({ page: "insights", query: "", searchOpen: false })),
  A("spaces", "Shared spaces", ["share folder", "shared folder", "family", "team", "invite", "collaborate", "together"], <WorkspacesRounded />, () => setUI({ page: "spaces", query: "", searchOpen: false }), spacesAvailable),
  A("chats", "Telegram chats", ["groups", "channels", "browse chats", "copy from chat"], <ForumRounded />, () => setUI({ page: "chats", query: "", searchOpen: false }), chatsAvailable),
  A("transfers", "Transfers", ["uploads", "downloads", "progress", "queue"], <SwapVertRounded />, () => go("transfers", { query: "", searchOpen: false })),
  A("sync", "Sync now", ["refresh", "reload"], <SyncRounded />, () => busy("Syncing…", sync)),
  A("updates", "Check for updates", ["new version", "upgrade", "update the app"], <SystemUpdateRounded />, async () => {
    const r = await checkForUpdates();
    notify(r ? `Version ${r.version} is available: Settings → Updates & about` : useUpdates.getState().error || "You're up to date");
  }),
  A("export", "Export library list", ["json", "list of files", "checksums"], <BackupRounded />, exportIndex),
  A("dark", "Dark theme", ["dark mode", "night mode"], <BrightnessMediumRounded />, () => useSettings.getState().set({ theme: "dark" }), () => useSettings.getState().theme !== "dark"),
  A("light", "Light theme", ["light mode", "day mode"], <BrightnessMediumRounded />, () => useSettings.getState().set({ theme: "light" }), () => useSettings.getState().theme !== "light"),
  ...(["drive", "dashboard", "types", "search"] as const).map((l) =>
    A(`home-${l}`, `${{ drive: "Drive", dashboard: "Dashboard", types: "Browse by type", search: "Search first" }[l]} home screen`, ["home layout", "home screen", "layout"], <ViewQuiltRounded />,
      () => useSettings.getState().set({ layout: l }), () => useSettings.getState().layout !== l)),
  A("settings", "Settings", ["preferences", "options"], <TuneRounded />, () => go("settings", { page: null, query: "", searchOpen: false })),
];

// ---- chats ---------------------------------------------------------------------------------

let chatCache: ChatRef[] | null = null;
let chatLoad: Promise<void> | null = null;
let chatOwner: unknown = null;

/** Telegram chats for search, loaded once the first time someone types (again after a new log in). */
function useChatList(active: boolean) {
  const backend = useLibrary((s) => s.backend);
  if (chatOwner !== backend) {
    chatOwner = backend;
    chatCache = null;
    chatLoad = null;
  }
  const [list, setList] = useState(chatCache);
  useEffect(() => {
    if (!active || chatCache || !chatsAvailable()) return;
    chatLoad ||= telegramChats().then((c) => { chatCache = c; }, () => { chatLoad = null; });
    let on = true;
    chatLoad.then(() => on && setList(chatCache));
    return () => { on = false; };
  }, [active, backend]);
  return chatsAvailable() ? chatCache || list || [] : [];
}

export function openChat(chat: ChatRef) {
  setUI({ page: "chats", chatTarget: chat, query: "", searchOpen: false });
}

const CHAT_ICON: Record<ChatRef["kind"], ReactNode> = {
  saved: <BookmarkRounded />, user: <PersonRounded />, bot: <SmartToyRounded />, group: <GroupsRounded />, channel: <CampaignRounded />,
};
const CHAT_KIND: Record<ChatRef["kind"], string> = { saved: "Saved Messages", user: "Chat", bot: "Bot", group: "Group", channel: "Channel" };

// ---- results -------------------------------------------------------------------------------

export interface Hit {
  key: string;
  icon: ReactNode;
  primary: string;
  secondary: string;
  run: () => unknown;
}

/** Settings, actions and chats that match a query (files, folders and tags are found by the file search). */
export function useFinderHits(query: string): { actions: Hit[]; settings: Hit[]; chats: Hit[] } {
  const q = query.trim();
  const chats = useChatList(q.length > 1);
  useSettings((s) => s.theme + s.layout); // re-evaluate "when" after theme / layout switches
  if (!q || q.startsWith("#")) return { actions: [], settings: [], chats: [] };
  const actions = rank(q, ACTIONS.filter((a) => !a.when || a.when()), 3).map((a) => ({
    key: `a:${a.id}`, icon: a.icon, primary: a.label, secondary: a.sub || "Action", run: a.run,
  }));
  const settings = rank(q, SETTINGS.filter((s) => !s.when || s.when()), 3).map((s) => ({
    key: `s:${s.label}`, icon: s.icon, primary: s.label, secondary: `Settings · ${s.section}`, run: () => openSetting(s.section),
  }));
  const chatHits = rank(q, chats.map((c) => ({ ...c, label: c.title })), 3).map((c) => ({
    key: `c:${c.id}`, icon: CHAT_ICON[c.kind], primary: c.title, secondary: `Telegram · ${CHAT_KIND[c.kind]}`, run: () => openChat(c),
  }));
  return { actions, settings, chats: chatHits };
}

export function HitGroup({ title, hits, onRun }: { title: string; hits: Hit[]; onRun: () => void }) {
  if (!hits.length) return null;
  return (
    <>
      <ListSubheader sx={{ bgcolor: "transparent", lineHeight: "30px", fontSize: 12 }}>{title}</ListSubheader>
      {hits.map((h) => (
        <ListItemButton key={h.key} data-sugg data-testid="finder-hit" onClick={() => { onRun(); h.run(); }}>
          <ListItemIcon sx={{ minWidth: 36, "& svg": { fontSize: 20 } }}>{h.icon}</ListItemIcon>
          <ListItemText primary={h.primary} secondary={h.secondary} primaryTypographyProps={{ noWrap: true }} secondaryTypographyProps={{ noWrap: true }} />
        </ListItemButton>
      ))}
    </>
  );
}

/** Arrow keys in a search box: move through the suggestions under it; Enter opens the one marked. */
export function suggestionKeys(e: React.KeyboardEvent, list: HTMLElement | null): boolean {
  if (!list || (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter")) return false;
  const items = [...list.querySelectorAll<HTMLElement>("[data-sugg]")];
  const at = items.findIndex((el) => el.dataset.active === "true");
  if (e.key === "Enter") {
    if (at < 0) return false;
    e.preventDefault();
    items[at].click();
    return true;
  }
  if (!items.length) return false;
  e.preventDefault();
  const next = e.key === "ArrowDown" ? (at + 1) % items.length : at <= 0 ? items.length - 1 : at - 1;
  items.forEach((el, i) => (el.dataset.active = String(i === next)));
  items[next].scrollIntoView({ block: "nearest" });
  return true;
}

/** Typing again starts from the top of the list. */
export function clearActive(list: HTMLElement | null) {
  list?.querySelectorAll<HTMLElement>("[data-active=true]").forEach((el) => (el.dataset.active = "false"));
}
