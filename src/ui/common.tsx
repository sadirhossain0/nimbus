import {
  ArchiveRounded, AudioFileRounded, BookmarkRounded, ChevronRightRounded, DescriptionRounded, FolderRounded, ImageRounded,
  InsertDriveFileRounded, MoreVertRounded, StarBorderRounded, StarRounded, VideoFileRounded, WarningAmberRounded,
  CheckCircleRounded, RadioButtonUncheckedRounded, OfflinePinRounded, CreateNewFolderRounded, ArrowBackRounded, HomeRounded, CloudOffRounded,
} from "@mui/icons-material";
import { alpha } from "@mui/material/styles";
import { haptic } from "../core/haptics";
import { QUICK_SAVE, folderTint } from "./desk/data";
import { formatDate } from "../core/dates";
import { plainText } from "../core/plainError";
import {
  Alert, Backdrop, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, List,
  ListItemButton, ListItemIcon, ListItemText, Skeleton, Snackbar, TextField, Typography, useTheme,
} from "@mui/material";
import { useEffect, useMemo, useState, type ReactNode, useRef } from "react";
import { createFolder, sync, useLibrary } from "../core/library";
import { baseName, joinPath, normPath, parentPath } from "../core/meta";
import { cachedThumb, thumbUrl } from "../core/thumbs";
import type { Category, CloudFile } from "../core/types";
import { CATEGORY_COLORS } from "../theme";
import { useTransfers } from "../core/transfers";
import { TIGHT, busy, setUI, useUI } from "./store";

// ---- loading -----------------------------------------------------------------

/** Pictures fade in once loaded (styles in App: `img.nb-fade`). Already loaded ones show at once. */
export const fadeOnLoad = (e: React.SyntheticEvent<HTMLImageElement>) => e.currentTarget.classList.add("on");
const fadeRef = (el: HTMLImageElement | null) => {
  if (el?.complete && el.naturalWidth) el.classList.add("on");
};
export const FADE = { className: "nb-fade", onLoad: fadeOnLoad, ref: fadeRef } as const;

/** First sync of a storage with nothing saved yet: show placeholders, not "This folder is empty". */
export function useFirstLoad() {
  return useLibrary((s) => !!s.backend && !s.offline && !s.error && !s.lastSync && !s.files.length);
}

/**
 * The latest sync failed, or the app is offline: what's shown is what was saved on this device.
 * A failed sync can be tried again (offline can't, until the connection is back).
 */
export function SyncAlert({ sx }: { sx?: object }) {
  const error = useLibrary((s) => s.error);
  const offline = useLibrary((s) => s.offline);
  const syncing = useLibrary((s) => s.syncing);
  // The login has ended: the "Sign in again" message says so, and trying again can't help.
  if (!error || signedOut(error)) return null;
  return (
    <Alert severity="warning" sx={{ mb: 2, ...sx }} data-testid="sync-alert"
      action={offline ? undefined : <Button color="inherit" size="small" sx={{ whiteSpace: "nowrap" }} disabled={syncing} data-testid="sync-retry" onClick={() => sync().catch(() => {})}>{syncing ? "Trying…" : "Try again"}</Button>}>
      {error}
    </Alert>
  );
}

/** Nothing saved on this device and the listing failed: an empty folder would be misleading. */
export function useSyncFailedEmpty() {
  return useLibrary((s) => !!s.error && !s.offline && !s.files.length);
}

/** What an empty list shows when nothing is saved on this device and the sync failed. */
export function FailedEmpty() {
  const out = useLibrary((s) => signedOut(s.error));
  return <Empty icon={<CloudOffRounded />} title="Couldn't load your files" text={out ? "They're safe in Telegram. Sign in again to see them." : "They're safe in Telegram. Try again above."} />;
}

/** The sync failed because the Telegram login has ended. */
const SIGNED_OUT = plainText(new Error("SESSION_REVOKED"));
const signedOut = (error: string) => !!error && error.includes(SIGNED_OUT);

/** Grey rows shaped like file rows. */
export function SkeletonRows({ n = 8, size = 44 }: { n?: number; size?: number }) {
  return (
    <Box data-testid="skeleton-rows" aria-busy="true" aria-label="Loading your files" sx={{ px: 2, py: 1 }}>
      {Array.from({ length: n }, (_, i) => (
        <Box key={i} sx={{ display: "flex", alignItems: "center", gap: 2, py: 1.1 }}>
          <Skeleton variant="rounded" width={size} height={size} sx={{ borderRadius: "12px", flexShrink: 0 }} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Skeleton variant="text" width={`${45 + ((i * 37) % 40)}%`} sx={{ fontSize: 15 }} />
            <Skeleton variant="text" width={`${22 + ((i * 23) % 18)}%`} sx={{ fontSize: 12 }} />
          </Box>
        </Box>
      ))}
    </Box>
  );
}

/** Grey tiles in a grid (`cols` is a CSS grid-template-columns value). */
export function SkeletonGrid({ n = 12, cols, ratio = "1", label, radius = 12, gap = 1 }: { n?: number; cols: string; ratio?: string; label?: boolean; radius?: number; gap?: number }) {
  return (
    <Box data-testid="skeleton-grid" aria-busy="true" aria-label="Loading" sx={{ display: "grid", gridTemplateColumns: cols, gap }}>
      {Array.from({ length: n }, (_, i) => (
        <Box key={i}>
          <Skeleton variant="rounded" sx={{ width: "100%", height: "auto", aspectRatio: ratio, borderRadius: `${radius}px` }} />
          {label && <Skeleton variant="text" width={`${55 + ((i * 29) % 35)}%`} sx={{ mt: 1, fontSize: 14 }} />}
          {label && <Skeleton variant="text" width="35%" sx={{ fontSize: 12 }} />}
        </Box>
      ))}
    </Box>
  );
}

// ---- formatting --------------------------------------------------------------

export function fmtSize(n: number) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
}

export function fmtDate(ms: number) {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return formatDate(d, undefined, { hour: "2-digit", minute: "2-digit" });
  return formatDate(d, undefined, d.getFullYear() === now.getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

export function fmtTime(s: number) {
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

export function fmtEta(remaining: number, speed: number) {
  if (!speed) return "";
  const s = remaining / speed;
  return s > 3600 ? `${Math.round(s / 3600)} h left` : s > 60 ? `${Math.round(s / 60)} min left` : `${Math.max(1, Math.round(s))} s left`;
}

// ---- categories --------------------------------------------------------------

export const CATEGORIES: { key: Category; label: string; Icon: any }[] = [
  { key: "photo", label: "Photos", Icon: ImageRounded },
  { key: "video", label: "Videos", Icon: VideoFileRounded },
  { key: "audio", label: "Audio", Icon: AudioFileRounded },
  { key: "document", label: "Documents", Icon: DescriptionRounded },
  { key: "archive", label: "Archives", Icon: ArchiveRounded },
  { key: "other", label: "Other Files", Icon: InsertDriveFileRounded },
];

export function useCategoryColor(cat: Category) {
  const dark = useTheme().palette.mode === "dark";
  const c = CATEGORY_COLORS[cat];
  const [fg, bg] = dark ? c.dark : c.light;
  return { fg, bg, bar: c.bar };
}

export function CategoryIcon({ cat, size = 44, radius = 12 }: { cat: Category; size?: number; radius?: number }) {
  const { fg, bg } = useCategoryColor(cat);
  const Icon = CATEGORIES.find((c) => c.key === cat)!.Icon;
  return (
    <Box sx={{ width: size, height: size, borderRadius: `${radius}px`, bgcolor: bg, color: fg, display: "grid", placeItems: "center", flexShrink: 0 }}>
      <Icon sx={{ fontSize: size * 0.52 }} />
    </Box>
  );
}

/** A folder in its own colour, the same one as on Home and in the sidebar. */
export function FolderIcon({ path, size = 44 }: { path: string; size?: number }) {
  const quick = path === QUICK_SAVE;
  const main = useTheme().palette.primary.main;
  const color = quick ? main : folderTint(path);
  const Icon = quick ? BookmarkRounded : FolderRounded;
  return (
    <Box data-testid="folder-icon" sx={{ width: size, height: size, borderRadius: "12px", bgcolor: alpha(color, 0.16), color, display: "grid", placeItems: "center", flexShrink: 0 }}>
      <Icon sx={{ fontSize: size * 0.6 }} />
    </Box>
  );
}

export function useThumb(file: CloudFile | null | undefined) {
  const [url, setUrl] = useState<string | null>(() => (file ? cachedThumb(file) ?? null : null));
  useEffect(() => {
    let live = true;
    if (!file) return;
    const hit = cachedThumb(file);
    if (hit !== undefined) setUrl(hit);
    else thumbUrl(file).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [file?.key, file?.parts[0]?.id, file?.rot]);
  return url;
}

export function FileThumb({ file, size = 44, radius = 12 }: { file: CloudFile; size?: number; radius?: number }) {
  const url = useThumb(file);
  if (url) {
    return <Box component="img" data-pic={file.key} {...FADE} src={url} alt="" loading="lazy" sx={{ width: size, height: size, borderRadius: `${radius}px`, objectFit: "cover", flexShrink: 0, bgcolor: "action.hover" }} />;
  }
  return <CategoryIcon cat={file.category} size={size} radius={radius} />;
}

// ---- file rows / tiles -------------------------------------------------------

interface RowProps {
  file: CloudFile;
  onOpen: () => void;
  onMore?: () => void;
  onStar?: () => void;
  selecting?: boolean;
  selected?: boolean;
  onLongPress?: () => void;
  secondary?: string;
}

function useLongPress(cb?: () => void) {
  const now = useRef(cb);
  now.current = cb;
  return useMemo(() => {
    let timer: any, held = 0, down = false, picked = false;
    // Android tells us about a long press as well (as a right click): one press counts once.
    const hold = () => {
      clearTimeout(timer);
      if (!now.current || Date.now() - held < 700) return;
      held = Date.now();
      picked = down;
      haptic("hold");
      now.current();
    };
    const start = () => { clearTimeout(timer); down = true; picked = false; if (now.current) timer = setTimeout(hold, 500); };
    const stop = () => clearTimeout(timer);
    const end = () => { stop(); down = false; };
    // Lifting the finger afterwards may still arrive as a tap, which would unpick it again.
    const click = (e: any) => { if (picked) { picked = false; e.preventDefault(); e.stopPropagation(); } };
    return { onTouchStart: start, onTouchEnd: end, onTouchCancel: end, onClickCapture: click, onTouchMove: stop, onContextMenu: (e: any) => { if (now.current) { e.preventDefault(); hold(); } } };
  }, []);
}

export function fileSecondary(f: CloudFile, showFolder = false) {
  const bits = [fmtSize(f.size), fmtDate(f.date)];
  if (f.partCount > 1) bits.push(`${f.partCount} parts`);
  if (showFolder) bits.push(f.folder === "/" ? "Home" : f.folder);
  return bits.join(" · ");
}

export function FileRow({ file, onOpen, onMore, onStar, selecting, selected, onLongPress, secondary }: RowProps) {
  const lp = useLongPress(onLongPress);
  // A split file whose upload is still running isn't "missing" parts yet.
  const uploading = useTransfers((s) =>
    file.missing.length > 0 && s.transfers.some((t) => t.kind === "upload" && t.name === file.name && t.status !== "done"),
  );
  return (
    <ListItemButton onClick={onOpen} {...lp} selected={selected} sx={{ py: 1, px: 1.5, gap: 1.5 }} data-testid="file-row" data-key={file.key}>
      {selecting && (selected ? <CheckCircleRounded color="primary" /> : <RadioButtonUncheckedRounded color="disabled" />)}
      <FileThumb file={file} />
      <ListItemText
        primary={file.name}
        secondary={
          uploading ? (
            <Box component="span" sx={{ color: "primary.main" }}>
              Uploading… {file.partCount - file.missing.length} of {file.partCount} parts done
            </Box>
          ) : file.missing.length ? (
            <Box component="span" sx={{ color: "warning.main", display: "inline-flex", alignItems: "center", gap: 0.5 }}>
              <WarningAmberRounded sx={{ fontSize: 16 }} /> {file.missing.length} of {file.partCount} parts missing
            </Box>
          ) : (file as any).offline ? (
            <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}>
              <OfflinePinRounded sx={{ fontSize: 15, color: "primary.main" }} aria-label="Available offline" data-testid="offline-badge" />
              {secondary ?? fileSecondary(file)}
            </Box>
          ) : secondary ?? fileSecondary(file)
        }
        primaryTypographyProps={{ noWrap: true, fontWeight: 600 }}
        secondaryTypographyProps={{ noWrap: true, component: "div" } as any}
      />
      {!selecting && onStar && (
        <IconButton edge="end" onClick={(e) => { e.stopPropagation(); onStar(); }} aria-label={file.fav ? "Remove from favorites" : "Add to favorites"}>
          {file.fav ? <StarRounded sx={{ color: "warning.main" }} /> : <StarBorderRounded />}
        </IconButton>
      )}
      {!selecting && onMore && (
        <IconButton edge="end" onClick={(e) => { e.stopPropagation(); onMore(); }} aria-label="More actions">
          <MoreVertRounded />
        </IconButton>
      )}
    </ListItemButton>
  );
}

export function FileTile({ file, onOpen, onMore, selecting, selected, onLongPress }: RowProps) {
  const lp = useLongPress(onLongPress);
  const url = useThumb(file);
  return (
    <Box onClick={onOpen} {...lp} data-testid="file-tile" data-key={file.key}
      sx={{ cursor: "pointer", borderRadius: "16px", overflow: "hidden", border: 1, borderColor: selected ? "primary.main" : "divider", bgcolor: "background.paper", position: "relative" }}>
      <Box sx={{ aspectRatio: "1", display: "grid", placeItems: "center", bgcolor: "action.hover" }}>
        {url ? <Box component="img" data-pic={file.key} {...FADE} src={url} alt="" loading="lazy" sx={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <CategoryIcon cat={file.category} size={56} radius={16} />}
      </Box>
      <Box sx={{ p: 1, pr: onMore ? 4 : 1 }}>
        <Typography variant="body2" noWrap fontWeight={600}>{file.name}</Typography>
        <Typography variant="caption" color="text.secondary" noWrap component="div">{fmtSize(file.size)}</Typography>
      </Box>
      {selecting && <Box sx={{ position: "absolute", top: 6, left: 6, color: "primary.main" }}>{selected ? <CheckCircleRounded /> : <RadioButtonUncheckedRounded sx={{ color: "#fff" }} />}</Box>}
      {!selecting && onMore && (
        <IconButton size="small" sx={{ position: "absolute", right: 2, bottom: 6 }} onClick={(e) => { e.stopPropagation(); onMore(); }} aria-label="More actions">
          <MoreVertRounded fontSize="small" />
        </IconButton>
      )}
    </Box>
  );
}

export function FolderRow({ path, count, onOpen, onMore }: { path: string; count: number; onOpen: () => void; onMore?: (anchor: HTMLElement) => void }) {
  return (
    <ListItemButton onClick={onOpen} sx={{ py: 1, px: 1.5, gap: 1.5 }} data-testid="folder-row">
      <FolderIcon path={path} />
      <ListItemText primary={baseName(path)} secondary={`${count} item${count === 1 ? "" : "s"}`} primaryTypographyProps={{ noWrap: true, fontWeight: 600 }} />
      {onMore ? (
        <IconButton edge="end" onClick={(e) => { e.stopPropagation(); onMore(e.currentTarget); }} aria-label="Folder actions"><MoreVertRounded /></IconButton>
      ) : (
        <ChevronRightRounded color="disabled" />
      )}
    </ListItemButton>
  );
}

export function Empty({ icon, title, text, action }: { icon: React.ReactNode; title: string; text?: string; action?: React.ReactNode }) {
  return (
    <Box sx={{ textAlign: "center", py: 8, px: 3, color: "text.secondary" }}>
      <Box sx={{ fontSize: 56, mb: 1, "& svg": { fontSize: 56 } }}>{icon}</Box>
      <Typography variant="subtitle1" color="text.primary">{title}</Typography>
      {text && <Typography variant="body2" sx={{ mt: 0.5 }}>{text}</Typography>}
      {action && <Box sx={{ mt: 2 }}>{action}</Box>}
    </Box>
  );
}

// ---- global dialogs ------------------------------------------------------------

function FolderPicker({ title, ok, resolve }: { title: string; ok: string; resolve: (v: string | null) => void }) {
  const folders = useLibrary((s) => s.folders);
  const [cur, setCur] = useState(useUI.getState().folder || "/");
  const children = folders.filter((f) => f !== cur && parentPath(f) === cur);
  const close = (v: string | null) => {
    setUI({ dialog: null });
    resolve(v);
  };
  return (
    <Dialog open fullWidth maxWidth="xs" onClose={() => close(null)}>
      <DialogTitle sx={{ pb: 1 }}>{title}</DialogTitle>
      <DialogContent sx={{ px: 1.5 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1, mb: 1 }}>
          <IconButton size="small" disabled={cur === "/"} onClick={() => setCur(parentPath(cur))} aria-label="Up one folder"><ArrowBackRounded /></IconButton>
          <HomeRounded fontSize="small" color="action" />
          <Typography noWrap fontWeight={600}>{cur === "/" ? "Home" : cur}</Typography>
        </Box>
        <List dense sx={{ minHeight: 160 }}>
          {children.map((f) => (
            <ListItemButton key={f} onClick={() => setCur(f)}>
              <ListItemIcon sx={{ minWidth: 40 }}><FolderRounded color="primary" /></ListItemIcon>
              <ListItemText primary={baseName(f)} />
              <ChevronRightRounded color="disabled" />
            </ListItemButton>
          ))}
          {!children.length && <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 2 }}>No sub-folders</Typography>}
        </List>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, justifyContent: "space-between" }}>
        <Button startIcon={<CreateNewFolderRounded />} onClick={async () => {
          const name = window.prompt("New folder name");
          if (name?.trim()) {
            const path = joinPath(cur, name.replace(/\//g, "-"));
            await busy("Creating folder…", () => createFolder(path));
            setCur(path);
          }
        }}>New</Button>
        <Box>
          <Button onClick={() => close(null)}>Cancel</Button>
          <Button variant="contained" onClick={() => close(normPath(cur))}>{ok}</Button>
        </Box>
      </DialogActions>
    </Dialog>
  );
}

function PromptDialog(d: Extract<NonNullable<ReturnType<typeof useUI.getState>["dialog"]>, { type: "prompt" }>) {
  const [v, setV] = useState(d.value);
  const close = (val: string | null) => {
    setUI({ dialog: null });
    d.resolve(val);
  };
  return (
    <Dialog open fullWidth maxWidth="xs" onClose={() => close(null)}>
      <DialogTitle>{d.title}</DialogTitle>
      <DialogContent>
        {d.message && <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{d.message}</Typography>}
        <TextField autoFocus fullWidth label={d.label} value={v} type={d.password ? "password" : "text"}
          onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && close(v)} sx={{ mt: 1 }} />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={() => close(null)}>Cancel</Button>
        <Button variant="contained" onClick={() => close(v)}>{d.ok || "OK"}</Button>
      </DialogActions>
    </Dialog>
  );
}

/** "Telegram asked us to slow down…" with a live "Try again in 1:45". */
function WaitText({ msg, until }: { msg: string; until: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.ceil((until - now) / 1000);
  const first = msg.split(". Try again after that.")[0];
  return (
    <span data-testid="wait-countdown">
      {first}. {left > 0 ? `Try again in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}.` : "You can try again now."}
    </span>
  );
}

export function GlobalDialogs() {
  const dialog = useUI((s) => s.dialog);
  const snack = useUI((s) => s.snack);
  const busyMsg = useUI((s) => s.busy);
  const desk = useUI((s) => s.desk);
  return (
    <>
      {dialog?.type === "prompt" && <PromptDialog key={dialog.title} {...dialog} />}
      {dialog?.type === "folder" && <FolderPicker {...dialog} />}
      {dialog?.type === "choose" && (
        <Dialog open fullWidth maxWidth="xs" onClose={() => { setUI({ dialog: null }); dialog.resolve(null); }} data-testid="choose-dialog">
          <DialogTitle>{dialog.title}</DialogTitle>
          <DialogContent><Typography color="text.secondary" sx={{ whiteSpace: "pre-line" }}>{dialog.message}</Typography></DialogContent>
          <DialogActions sx={{ px: 3, pb: 2, flexWrap: "wrap", gap: 1 }}>
            <Button onClick={() => { setUI({ dialog: null }); dialog.resolve(null); }}>Cancel</Button>
            {dialog.options.map((o) => (
              <Button key={o.value} variant={o.primary ? "contained" : "outlined"} onClick={() => { setUI({ dialog: null }); dialog.resolve(o.value); }}>{o.label}</Button>
            ))}
          </DialogActions>
        </Dialog>
      )}
      {dialog?.type === "confirm" && (
        <Dialog open fullWidth maxWidth="xs" onClose={() => { setUI({ dialog: null }); dialog.resolve(false); }}>
          <DialogTitle>{dialog.title}</DialogTitle>
          <DialogContent><Typography color="text.secondary">{dialog.message}</Typography></DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button onClick={() => { setUI({ dialog: null }); dialog.resolve(false); }}>Cancel</Button>
            <Button variant="contained" color={dialog.danger ? "error" : "primary"} onClick={() => { setUI({ dialog: null }); dialog.resolve(true); }}>{dialog.ok}</Button>
          </DialogActions>
        </Dialog>
      )}
      <Snackbar key={snack?.id} open={!!snack} autoHideDuration={snack?.persist ? null : snack?.until ? Math.max(4500, snack.until - Date.now() + 4000) : snack && snack.msg.length > 90 ? 8000 : 4500}
        onClose={(_, r) => r !== "clickaway" && setUI({ snack: null })}
        message={snack?.until ? <WaitText msg={snack.msg} until={snack.until} /> : snack?.msg} anchorOrigin={desk ? { vertical: "bottom", horizontal: "left" } : undefined}
        sx={desk ? { "&.MuiSnackbar-root": { left: 276, bottom: 24, [TIGHT]: { left: 212 } } } : { bottom: { xs: 168, sm: 100 } }}
        action={snack?.action && <Button color="primary" size="small" onClick={() => { snack.action!.run(); setUI({ snack: null }); }}>{snack.action.label}</Button>} />
      <Backdrop open={!!busyMsg} sx={{ zIndex: 2000, color: "#fff", flexDirection: "column", gap: 2 }}>
        <CircularProgress color="inherit" />
        <Typography>{busyMsg}</Typography>
      </Backdrop>
    </>
  );
}

/** The screen's top heading, for screen readers only (the visible title is styled differently). */
export function ScreenHeading({ children }: { children: ReactNode }) {
  return (
    <Box component="h1" sx={{ position: "absolute", width: "1px", height: "1px", p: 0, m: "-1px", overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 }}>
      {children}
    </Box>
  );
}
