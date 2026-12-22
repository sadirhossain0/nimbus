// Building blocks of the desktop layouts: thumbnails, file and folder cards, list rows.
import {
  ArchiveRounded, AudioFileRounded, BookmarkRounded, CheckRounded, DescriptionRounded, FolderRounded, ImageRounded,
  InsertDriveFileRounded, OfflinePinRounded, PlayArrowRounded, StarRounded, VideoFileRounded, WarningAmberRounded,
} from "@mui/icons-material";
import { Box, Typography, useTheme } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { extOf } from "../../core/meta";
import { cachedPreview, cachedThumb, canPreview, previewUrl, thumbUrl } from "../../core/thumbs";
import type { Category, CloudFile } from "../../core/types";
import { CATEGORY_COLORS, DESK } from "../../theme";
import { FADE, fmtDate, fmtSize, fmtTime } from "../common";
import { fileDrag, folderDrop } from "./dragMove";
import { folderTint } from "./data";

export const CAT_ICON: Record<Category, any> = {
  photo: ImageRounded, video: VideoFileRounded, audio: AudioFileRounded, document: DescriptionRounded, archive: ArchiveRounded, other: InsertDriveFileRounded,
};

/** Desktop surface colours for the current light/dark mode. */
export function useDesk() {
  return useTheme().palette.mode === "dark" ? DESK.dark : DESK.light;
}

export function catColors(cat: Category, dark: boolean) {
  const c = CATEGORY_COLORS[cat];
  return { fg: dark ? c.bar : c.light[0], bg: dark ? c.dark[1] : c.light[1], bar: c.bar };
}

/** Starts loading once the element is near the screen; `now` says whether it still is. */
export function useNearScreen<T extends Element>(margin = "600px") {
  const ref = useRef<T>(null);
  const now = useRef(false);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!("IntersectionObserver" in window)) {
      now.current = true;
      setNear(true);
      return;
    }
    const io = new IntersectionObserver((e) => {
      now.current = e[e.length - 1].isIntersecting;
      if (now.current) setNear(true);
    }, { rootMargin: margin });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, near, now] as const;
}

/** Thumbnail URL, upgraded to a sharper preview when the picture is shown big (skipped if it scrolled away meanwhile). */
export function useSharp(file: CloudFile, near: boolean, cssPx: number, nowNear?: { current: boolean }) {
  const want = cssPx * (window.devicePixelRatio || 1) > 360 && canPreview(file);
  const [url, setUrl] = useState<string | null>(() => (want && cachedPreview(file)) || cachedThumb(file) || null);
  useEffect(() => {
    if (!near) return;
    let live = true;
    const pre = want ? cachedPreview(file) : undefined;
    if (pre) return setUrl(pre);
    const t = cachedThumb(file);
    if (t !== undefined) setUrl(t);
    const load = async () => {
      const thumb = t !== undefined ? t : await thumbUrl(file);
      if (live && thumb) setUrl(thumb);
      if (want) {
        const sharp = await previewUrl(file, () => live && (!nowNear || nowNear.current));
        if (live && sharp) setUrl(sharp);
      }
    };
    load();
    return () => {
      live = false;
    };
  }, [file.key, file.parts[0]?.id, file.rot, near, want]);
  return url;
}

const TYPE_NAMES: Record<string, string> = {
  jpg: "JPEG image", jpeg: "JPEG image", png: "PNG image", heic: "HEIC image", webp: "WebP image", gif: "GIF image",
  mp4: "MP4 video", mkv: "MKV video", mov: "QuickTime video", webm: "WebM video", avi: "AVI video",
  mp3: "MP3 audio", m4a: "M4A audio", ogg: "Ogg audio", flac: "FLAC audio", wav: "WAV audio",
  pdf: "PDF document", doc: "Word document", docx: "Word document", xls: "Excel sheet", xlsx: "Excel sheet",
  ppt: "PowerPoint", pptx: "PowerPoint", txt: "Text file", md: "Markdown", csv: "CSV table",
  zip: "ZIP archive", rar: "RAR archive", "7z": "7-Zip archive", apk: "Android app", exe: "Windows program", dmg: "Mac disk image",
};
export function typeName(f: CloudFile) {
  const e = extOf(f.name);
  return TYPE_NAMES[e] || (e ? `${e.toUpperCase()} file` : "File");
}

/** "9:41 PM" today, otherwise "8 Mar". */
export function shortWhen(ms: number) {
  return fmtDate(ms);
}

export function DurationBadge({ sec, small }: { sec: number; small?: boolean }) {
  return (
    <Box sx={{ position: "absolute", right: 8, bottom: 8, display: "flex", alignItems: "center", gap: 0.25, px: 0.75, py: 0.125, borderRadius: 1.5, bgcolor: "rgba(10,10,12,.72)", color: "#fff", fontSize: small ? 11 : 12, fontWeight: 600, backdropFilter: "blur(6px)", fontVariantNumeric: "tabular-nums" }}>
      <PlayArrowRounded sx={{ fontSize: small ? 13 : 15 }} />
      {sec ? fmtTime(sec) : "Video"}
    </Box>
  );
}

/** Coloured folder glyph: each folder keeps its own colour. */
export function FolderGlyph({ path, size = 56, quick }: { path: string; size?: number; quick?: boolean }) {
  const theme = useTheme();
  const color = quick ? theme.palette.primary.main : folderTint(path);
  const Icon = quick ? BookmarkRounded : FolderRounded;
  return <Icon sx={{ fontSize: size, color }} />;
}

/** A tile picture: photo/video frame, or a calm tinted square with the type icon. */
export function TilePicture({ file, height, radius = 12, sharpPx }: { file: CloudFile; height: number | string; radius?: number; sharpPx?: number }) {
  const [ref, near, now] = useNearScreen<HTMLDivElement>();
  const url = useSharp(file, near, sharpPx ?? (typeof height === "number" ? height * 1.4 : 200), now);
  const dark = useTheme().palette.mode === "dark";
  const { fg, bg } = catColors(file.category, dark);
  const Icon = CAT_ICON[file.category];
  return (
    <Box ref={ref} sx={{ position: "relative", height, borderRadius: `${radius}px`, overflow: "hidden", bgcolor: url ? (dark ? "#2a2b30" : "#ececf0") : bg, display: "grid", placeItems: "center" }}>
      {url ? (
        <Box component="img" {...FADE} src={url} alt="" draggable={false} sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
      ) : (
        <Icon sx={{ fontSize: 40, color: fg, opacity: 0.95 }} />
      )}
      {file.category === "video" && <DurationBadge sec={file.media?.dur || 0} />}
    </Box>
  );
}

interface CardProps {
  file: CloudFile;
  selected: boolean;
  offline?: boolean;
  sub?: string;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

/** File card: picture on top, name and details below. */
export function FileCard({ file, selected, offline, sub, onClick, onDoubleClick, onContextMenu }: CardProps) {
  return (
    <Box data-testid="file-card" data-key={file.key} aria-selected={selected} {...fileDrag(file)} onClick={onClick} onDoubleClick={onDoubleClick} onContextMenu={onContextMenu}
      sx={{ cursor: "default", userSelect: "none", borderRadius: "14px", p: 0.75, m: -0.75, "&:hover .pic": { filter: "brightness(1.06)" } }}>
      <Box className="pic" sx={{ position: "relative", borderRadius: "13px", outline: selected ? "2.5px solid" : "none", outlineColor: "primary.main", outlineOffset: 2, transition: "filter .15s" }}>
        <TilePicture file={file} height={148} sharpPx={240} />
        {(offline || file.fav) && (
          <Box sx={{ position: "absolute", top: 8, left: 8, display: "flex", gap: 0.5 }}>
            {file.fav && <StarRounded sx={{ fontSize: 18, color: "#ffd25e", filter: "drop-shadow(0 1px 2px #0009)" }} aria-label="Favorite" />}
            {offline && <OfflinePinRounded sx={{ fontSize: 18, color: "#fff", filter: "drop-shadow(0 1px 2px #0009)" }} aria-label="Available offline" />}
          </Box>
        )}
        {file.missing.length > 0 && <WarningAmberRounded sx={{ position: "absolute", top: 8, right: 8, fontSize: 18, color: "warning.main" }} aria-label="Parts missing" />}
      </Box>
      <Box sx={{ mt: 1.25, px: 0.25 }}>
        <Typography noWrap fontWeight={600} fontSize={14} sx={selected ? { display: "inline-block", maxWidth: "100%", px: 0.75, mx: -0.75, borderRadius: 1.5, bgcolor: "primary.main", color: "primary.contrastText" } : undefined}>
          {file.name}
        </Typography>
        <Typography noWrap fontSize={12.5} color="text.secondary" sx={{ mt: 0.25 }}>
          {file.missing.length ? `${file.missing.length} of ${file.partCount} parts missing` : sub ?? `${fmtSize(file.size)} · ${shortWhen(file.date)}`}
        </Typography>
      </Box>
    </Box>
  );
}

export function FolderCard({ path, name, count, size, main, quick, selected, onOpen, onContextMenu }: {
  path: string; name: string; count: number; size?: number; main: Category | null; quick?: boolean; selected?: boolean;
  onOpen: () => void; onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const d = useDesk();
  return (
    <Box data-testid="folder-card" data-path={path} role="button" tabIndex={0} {...folderDrop(path)} onClick={onOpen} onKeyDown={(e) => e.key === "Enter" && onOpen()} onContextMenu={onContextMenu}
      sx={{ cursor: "pointer", userSelect: "none", p: 2, pt: 1.5, borderRadius: "14px", bgcolor: d.card, border: 1, borderColor: selected ? "primary.main" : d.line, transition: "background-color .15s, transform .15s",
        "&:hover": { bgcolor: d.cardHover }, "&:active": { transform: "scale(.985)" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" } }}>
      <Box sx={{ ml: -0.5, mb: 0.5 }}><FolderGlyph path={path} quick={quick} /></Box>
      <Typography noWrap fontWeight={700} fontSize={15}>{name}</Typography>
      <Typography noWrap fontSize={12.5} color="text.secondary" sx={{ mt: 0.25 }}>
        {count} item{count === 1 ? "" : "s"}{size ? ` · ${fmtSize(size)}` : ""}
      </Typography>
    </Box>
  );
}

/** Small square used in list rows and the sidebar. */
export function MiniThumb({ file, size = 30, radius = 7 }: { file: CloudFile; size?: number; radius?: number }) {
  const [ref, near] = useNearScreen<HTMLDivElement>();
  const url = useSharp(file, near, size);
  const dark = useTheme().palette.mode === "dark";
  const { fg, bg } = catColors(file.category, dark);
  const Icon = CAT_ICON[file.category];
  return (
    <Box ref={ref} sx={{ width: size, height: size, borderRadius: `${radius}px`, overflow: "hidden", flexShrink: 0, bgcolor: url ? "action.hover" : bg, display: "grid", placeItems: "center" }}>
      {url ? <Box component="img" src={url} alt="" draggable={false} sx={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <Icon sx={{ fontSize: size * 0.56, color: fg }} />}
    </Box>
  );
}

export function Check({ on }: { on: boolean }) {
  return (
    <Box sx={{ width: 22, height: 22, borderRadius: "50%", display: "grid", placeItems: "center", border: on ? "none" : "2px solid rgba(255,255,255,.9)", bgcolor: on ? "primary.main" : "rgba(0,0,0,.18)", color: "primary.contrastText", boxShadow: "0 1px 3px rgba(0,0,0,.35)" }}>
      {on && <CheckRounded sx={{ fontSize: 16 }} />}
    </Box>
  );
}
