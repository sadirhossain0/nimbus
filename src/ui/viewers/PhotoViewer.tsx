import { ArrowBackRounded, ChevronLeftRounded, ChevronRightRounded, DeleteRounded, EditRounded, DownloadRounded, InfoRounded, RotateRightRounded, ShareRounded, StarBorderRounded, StarRounded } from "@mui/icons-material";
import { Box, CircularProgress, IconButton, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { useLibrary } from "../../core/library";
import type { CloudFile } from "../../core/types";
import { actDelete, actDownload, actFavorite, actRotate, actShare } from "../actions";
import { useThumb } from "../common";
import { setUI } from "../store";
import { useFileUrl } from "./open";

const notMine = (f: CloudFile) => f.src.startsWith("chat:") || f.src.startsWith("space:");

export function PhotoViewer({ file, list }: { file: CloudFile; list: CloudFile[] }) {
  const liveFiles = useLibrary((s) => s.files);
  const vaultFiles = useLibrary((s) => s.vaultFiles);
  // Library photos follow the library (renamed, rotated, deleted); photos from a chat or a shared space stay as given.
  const photos = list
    .map((p) => (notMine(p) ? p : (p.vault ? vaultFiles : liveFiles).find((f) => f.key === p.key)))
    .filter((f): f is CloudFile => !!f && !f.trashed);
  const [idx, setIdx] = useState(() => Math.max(0, photos.findIndex((f) => f.key === file.key)));
  const cur = photos[Math.min(idx, photos.length - 1)];
  // Rotate, star and delete are for your own files (not a chat's or a shared space's).
  const own = !!cur && !notMine(cur);
  // Turned a quarter: the picture's width is limited by the screen's height and the other way round.
  const side = cur?.rot === 90 || cur?.rot === 270;
  const { url, error } = useFileUrl(cur || null, 100 * 1024 * 1024);
  const thumb = useThumb(cur);
  const [loaded, setLoaded] = useState(false);
  const [chrome, setChrome] = useState(true);
  const [t, setT] = useState({ s: 1, x: 0, y: 0, swipe: 0 });
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<any>(null);

  useEffect(() => {
    setLoaded(false);
    setT({ s: 1, x: 0, y: 0, swipe: 0 });
  }, [cur?.key]);
  useEffect(() => {
    if (!cur) setUI({ viewer: null });
  }, [cur]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "Escape") setUI({ viewer: null });
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  if (!cur) return null;

  function go(d: number) {
    setIdx((i) => Math.max(0, Math.min(photos.length - 1, i + d)));
  }

  const dist = (a: any, b: any) => Math.hypot(a.x - b.x, a.y - b.y);
  const onDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...ptrs.current.values()];
    start.current = pts.length === 2 ? { pinch: dist(pts[0], pts[1]), s: t.s } : { x: e.clientX, y: e.clientY, tx: t.x, ty: t.y, at: Date.now() };
  };
  const onMove = (e: React.PointerEvent) => {
    if (!ptrs.current.has(e.pointerId) || !start.current) return;
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...ptrs.current.values()];
    if (pts.length === 2 && start.current.pinch) {
      const s = Math.max(1, Math.min(5, (start.current.s * dist(pts[0], pts[1])) / start.current.pinch));
      setT((v) => ({ ...v, s, ...(s === 1 ? { x: 0, y: 0 } : {}) }));
    } else if (pts.length === 1 && start.current.x !== undefined) {
      const dx = e.clientX - start.current.x;
      const dy = e.clientY - start.current.y;
      if (t.s > 1) setT((v) => ({ ...v, x: start.current.tx + dx, y: start.current.ty + dy }));
      else setT((v) => ({ ...v, swipe: dx }));
    }
  };
  const onUp = (e: React.PointerEvent) => {
    ptrs.current.delete(e.pointerId);
    const st = start.current;
    if (!ptrs.current.size && st?.x !== undefined && t.s === 1) {
      const dx = e.clientX - st.x;
      if (Math.abs(dx) > 70) go(dx < 0 ? 1 : -1);
      else if (Math.abs(dx) < 6 && Date.now() - st.at < 300) setChrome((c) => !c);
      setT((v) => ({ ...v, swipe: 0 }));
    }
    if (!ptrs.current.size) start.current = null;
  };
  const zoomAt = () => setT((v) => (v.s > 1 ? { s: 1, x: 0, y: 0, swipe: 0 } : { ...v, s: 2.5 }));

  const bar = { position: "absolute", left: 0, right: 0, display: "flex", alignItems: "center", gap: 1, px: 1, py: 1, color: "#fff", zIndex: 2, transition: "opacity .2s", opacity: chrome ? 1 : 0, pointerEvents: chrome ? "auto" : "none" } as const;
  return (
    <Box sx={{ position: "fixed", inset: 0, bgcolor: "#000", zIndex: 1300, overflow: "hidden", touchAction: "none", userSelect: "none" }} data-testid="photo-viewer">
      <Box sx={{ ...bar, top: 0, background: "linear-gradient(#000a, transparent)", pt: "max(8px, var(--top-inset))" }}>
        <IconButton color="inherit" onClick={() => setUI({ viewer: null })} aria-label="Close"><ArrowBackRounded /></IconButton>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography noWrap fontWeight={600}>{cur.name}</Typography>
          <Typography variant="caption" sx={{ opacity: 0.8 }}>{idx + 1} of {photos.length}</Typography>
        </Box>
      </Box>
      <Box onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={zoomAt}
        onWheel={(e) => setT((v) => { const s = Math.max(1, Math.min(5, v.s * (e.deltaY < 0 ? 1.15 : 0.87))); return { ...v, s, ...(s === 1 ? { x: 0, y: 0 } : {}) }; })}
        sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
        {!loaded && thumb && <Box component="img" src={thumb} alt="" sx={{ position: "absolute", maxWidth: "100%", maxHeight: "100%", filter: "blur(6px)", opacity: 0.7 }} />}
        {url && (
          <Box component="img" key={cur.key} src={url} alt={cur.name} draggable={false} onLoad={() => setLoaded(true)} data-testid="photo-full"
            sx={{ maxWidth: side ? "100dvh" : "100%", maxHeight: side ? "100vw" : "100%", objectFit: "contain", transform: `translate(${t.x + t.swipe}px, ${t.y}px) scale(${t.s}) rotate(${cur.rot || 0}deg)`, transition: ptrs.current.size ? "none" : "transform .2s", opacity: loaded ? 1 : 0 }} />
        )}
        {!loaded && !error && <CircularProgress sx={{ color: "#fff", position: "absolute" }} />}
        {error && <Typography sx={{ color: "#fff", px: 4, textAlign: "center" }}>{error}</Typography>}
      </Box>
      {photos.length > 1 && chrome && (
        <>
          <IconButton onClick={() => go(-1)} disabled={idx === 0} sx={{ position: "absolute", left: 4, top: "50%", color: "#fff", bgcolor: "#0006", display: { xs: "none", sm: "flex" } }} aria-label="Previous"><ChevronLeftRounded /></IconButton>
          <IconButton onClick={() => go(1)} disabled={idx === photos.length - 1} sx={{ position: "absolute", right: 4, top: "50%", color: "#fff", bgcolor: "#0006", display: { xs: "none", sm: "flex" } }} aria-label="Next"><ChevronRightRounded /></IconButton>
        </>
      )}
      <Box sx={{ ...bar, bottom: 0, justifyContent: "space-around", background: "linear-gradient(transparent, #000a)", pb: "max(10px, env(safe-area-inset-bottom))" }}>
        <IconButton color="inherit" onClick={() => actDownload([cur])} aria-label="Download"><DownloadRounded /></IconButton>
        <IconButton color="inherit" onClick={() => actShare(cur)} aria-label="Share"><ShareRounded /></IconButton>
        {own && <IconButton color="inherit" onClick={() => actRotate([cur], 90)} aria-label="Rotate"><RotateRightRounded /></IconButton>}
        {own && !cur.vault && <IconButton color="inherit" onClick={() => setUI({ viewer: { kind: "edit", file: cur, list: photos } })} aria-label="Edit" data-testid="photo-edit"><EditRounded /></IconButton>}
        {own && <IconButton color="inherit" onClick={() => actFavorite(cur)} aria-label="Favorite">{cur.fav ? <StarRounded sx={{ color: "#f0c674" }} /> : <StarBorderRounded />}</IconButton>}
        <IconButton color="inherit" onClick={() => setUI({ viewer: { kind: "info", file: cur } })} aria-label="Info"><InfoRounded /></IconButton>
        {own && <IconButton color="inherit" onClick={() => actDelete([cur])} aria-label="Delete"><DeleteRounded /></IconButton>}
      </Box>
    </Box>
  );
}
