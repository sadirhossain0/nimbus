// The desktop shell (computers and other wide screens): sidebar, top bar and the current place.
import { CloudUploadRounded, LockRounded } from "@mui/icons-material";
import { alpha, Box, GlobalStyles, LinearProgress, Typography } from "@mui/material";
import { DROP_CLASS } from "./dragMove";
import { useEffect, useRef, useState } from "react";
import { baseName } from "../../core/meta";
import { useSettings } from "../../core/settings";
import { actDelete, actDeleteForever, actRename } from "../actions";
import { Files } from "../Files";
import { Insights } from "../Insights";
import { Chats } from "../Chats";
import { Spaces } from "../Spaces";
import { Settings } from "../Settings";
import { TIGHT, setUI, ui, useUI } from "../store";
import { Transfers } from "../Transfers";
import { openFile } from "../viewers/open";
import { DeskBrowser, Notices } from "./Browser";
import { HomeScreen } from "../homes/Homes";
import { useLibrary } from "../../core/library";
import { ContextMenu, DetailsPane, FolderMenu, SelectionBar, useSelectedFiles } from "./Details";
import { MediaView } from "./Photos";
import { ScreenHeading } from "../common";
import { APP_NAME } from "../../config";
import { navBack, navForward, startNavHistory } from "./nav";
import { useDesk, useTight } from "./parts";
import { useBoxSelect } from "./boxSelect";
import { clearSelection, getVisible } from "./select";
import { Sidebar } from "./Sidebar";
import { TopBar, uploadFolder } from "./TopBar";

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

function useShortcuts() {
  const selectedFiles = useSelectedFiles();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = ui();
      // Ctrl/Cmd+K: the home screen's own search box, if it has one.
      const homeBox = document.querySelector<HTMLInputElement>("[data-testid=home-search-input]");
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && homeBox) {
        e.preventDefault();
        return homeBox.focus();
      }
      // Ctrl/Cmd+K where the page has no search box: open the search over everything.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !document.querySelector("[data-testid=search-input]")) {
        e.preventDefault();
        setUI({ tab: "files", mode: "browse", category: "all", folder: "/", page: null, selected: [], searchOpen: true });
        setTimeout(() => document.querySelector<HTMLInputElement>("[data-testid=search-input]")?.focus(), 60);
        return;
      }
      if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !typing(e.target)) {
        e.preventDefault();
        return e.key === "ArrowLeft" ? navBack() : navForward();
      }
      if (typing(e.target) || s.dialog || s.viewer || s.tagTarget || s.sendTarget || document.querySelector(".MuiDialog-root, .MuiDrawer-root")) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Escape") return s.ctx || s.fctx ? setUI({ ctx: null, fctx: null }) : clearSelection();
      if (mod && e.key.toLowerCase() === "a" && (s.tab === "files" || s.tab === "home" || s.tab === "media") && !s.page && s.mode !== "vault") {
        e.preventDefault();
        return setUI({ selected: getVisible().map((f) => f.key) });
      }
      if (!selectedFiles.length) return;
      if (e.key === "Delete" || (e.key === "Backspace" && mod)) {
        e.preventDefault();
        const forever = selectedFiles.every((f) => f.trashed) || selectedFiles.some((f) => f.vault);
        return forever ? actDeleteForever(selectedFiles) : actDelete(selectedFiles);
      }
      if (e.key === "Enter" && selectedFiles.length === 1 && !selectedFiles[0].trashed) return openFile(selectedFiles[0], getVisible());
      if (e.key === "F2" && selectedFiles.length === 1) return actRename(selectedFiles[0]);
      if (e.key === "F2" && selectedFiles.length > 1 && !selectedFiles.some((f) => f.trashed)) return setUI({ renameMany: selectedFiles });
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) navBack();
      if (e.button === 4) navForward();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
    };
  }, [selectedFiles]);
}

/** "Drop to upload" overlay while files are dragged over the window (the upload itself is handled by the app). */
function DropOverlay() {
  const [on, setOn] = useState(false);
  const tab = useUI((s) => s.tab);
  const mode = useUI((s) => s.mode);
  const vault = tab === "files" && mode === "vault";
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types?.includes("Files");
    const enter = (e: DragEvent) => hasFiles(e) && (depth++, setOn(true));
    const leave = (e: DragEvent) => hasFiles(e) && --depth <= 0 && ((depth = 0), setOn(false));
    const drop = () => ((depth = 0), setOn(false));
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);
  if (!on) return null;
  const folder = uploadFolder();
  return (
    <Box sx={{ position: "absolute", inset: 12, zIndex: 40, pointerEvents: "none", borderRadius: "18px", border: "2px dashed", borderColor: "primary.main", bgcolor: "rgba(75,141,248,.08)", display: "grid", placeItems: "center" }} data-testid="drop-overlay">
      <Box sx={{ textAlign: "center", px: 3, py: 2.5, borderRadius: "16px", bgcolor: "background.paper", boxShadow: 8 }}>
        {vault ? <LockRounded color="primary" sx={{ fontSize: 40 }} /> : <CloudUploadRounded color="primary" sx={{ fontSize: 40 }} />}
        <Typography fontWeight={700} sx={{ mt: 0.5 }}>{vault ? "Drop to encrypt into your vault" : `Drop to upload to ${folder === "/" ? "All files" : baseName(folder)}`}</Typography>
      </Box>
    </Box>
  );
}

function Content() {
  const tab = useUI((s) => s.tab);
  const mode = useUI((s) => s.mode);
  if (tab === "home") return <HomeScreen notices={<Notices />} />;
  if (tab === "media") return <><Notices /><MediaView withTitle={false} /></>;
  if (tab === "transfers") return <Box sx={{ maxWidth: 820, mx: "auto", mt: -1.5 }}><Transfers /></Box>;
  if (tab === "settings") return <Box sx={{ maxWidth: 1040, mx: "auto" }}><Settings /></Box>;
  if (mode === "vault") return <Box sx={{ maxWidth: 900, mx: "auto", mt: -1 }}><Files /></Box>;
  return <><Notices /><DeskBrowser /></>;
}

export function DeskShell() {
  const d = useDesk();
  const layout = useSettings((s) => s.layout);
  const detailsPane = useSettings((s) => s.detailsPane);
  const tab = useUI((s) => s.tab);
  const mode = useUI((s) => s.mode);
  const page = useUI((s) => s.page);
  const syncing = useLibrary((s) => s.syncing);
  const folder = useUI((s) => s.folder);
  const category = useUI((s) => s.category);
  const lb = useUI((s) => s.lb);
  const main = useRef<HTMLElement>(null);
  useShortcuts();
  useBoxSelect(main);
  useEffect(() => {
    startNavHistory();
  }, []);
  // A new place starts at the top.
  useEffect(() => {
    main.current?.scrollTo({ top: 0 });
  }, [tab, mode, folder, category, lb, layout]);

  const filePage = tab === "files" && mode !== "vault";
  // In a narrow window the details come over the files, and only when asked for.
  const tight = useTight();
  const [over, setOver] = useState(false);
  const showDetails = filePage && (tight ? over : detailsPane) && !page;
  const pad = { px: 4, [TIGHT]: { px: 2 }, py: tab === "media" ? 0 : 3 };
  return (
    <Box sx={{ display: "flex", height: "100dvh", overflow: "hidden", bgcolor: d.main }} data-testid="desk" data-layout={layout}>
      <GlobalStyles styles={(t) => ({ [`.${DROP_CLASS}`]: { outline: `2px solid ${t.palette.primary.main} !important`, outlineOffset: "-2px", backgroundColor: `${alpha(t.palette.primary.main, 0.14)} !important`, color: `${t.palette.text.primary} !important` } })} />
      <Sidebar />
      <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", position: "relative" }}>
        <TopBar details={filePage} overDetails={tight ? { on: over, set: setOver } : undefined} />
        <Box sx={{ flex: 1, minHeight: 0, display: "flex", position: "relative" }}>
          {syncing && <LinearProgress aria-label="Syncing" data-testid="sync-bar" sx={{ position: "absolute", top: 0, left: 0, right: 0, height: 2, borderRadius: 0, zIndex: 6 }} />}
          <Box component="main" ref={main} sx={{ flex: 1, minWidth: 0, overflowY: lb.scope === "places" && tab === "media" ? "hidden" : "auto", position: "relative", ...pad, pb: lb.scope === "places" && tab === "media" ? 0 : 12, scrollbarGutter: "stable" }} data-testid="desk-main">
            <ScreenHeading>{APP_NAME}</ScreenHeading>
            {/* A quick fade when moving to another place (not between folders or photo scopes, which stay put). */}
            <Box key={tab === "files" ? `files-${mode === "vault" ? "vault" : "browse"}` : tab} sx={{ animation: "placeIn .18s ease-out both", "@keyframes placeIn": { from: { opacity: 0, transform: "translateY(3px)" }, to: { opacity: 1, transform: "none" } }, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }}>
              <Content />
            </Box>
          </Box>
          {showDetails && <DetailsPane over={tight} />}
        </Box>
        {page === "insights" && <Insights />}
        {page === "chats" && <Chats />}
        {page === "spaces" && <Spaces />}
        {!showDetails && <SelectionBar />}
        <DropOverlay />
      </Box>
      <ContextMenu />
      <FolderMenu />
    </Box>
  );
}
