import { ArrowBackRounded, ChevronLeftRounded, ChevronRightRounded, DeleteRounded, EditRounded, DownloadRounded, InfoRounded, RotateRightRounded, ShareRounded, StarBorderRounded, StarRounded } from "@mui/icons-material";
import { Box, CircularProgress, IconButton, Typography } from "@mui/material";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLibrary } from "../../core/library";
import { EASE_MOVE, EASE_OUT, FAST, MID, SLOW, boxOf, coverOf, fitBox, still, whenDone } from "../../core/motion";
import { cachedPreview } from "../../core/thumbs";
import type { CloudFile } from "../../core/types";
import { actDelete, actDownload, actFavorite, actRotate, actShare } from "../actions";
import { useThumb } from "../common";
import { setUI } from "../store";
import { cornerOf, thumbnailOf } from "./flight";
import { useFileUrl } from "./open";

const notMine = (f: CloudFile) => f.src.startsWith("chat:") || f.src.startsWith("space:");
// Turned a quarter: the picture's width is limited by the screen's height and the other way round.
const onSide = (f: CloudFile) => f.rot === 90 || f.rot === 270;
/** Between two photos while swiping. */
const GAP = 24;
const HOME = { s: 1, x: 0, y: 0 };
type View = typeof HOME;
const css = (v: View) => `translate(${v.x}px, ${v.y}px) scale(${v.s})`;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function useScreen() {
  const [size, set] = useState(() => ({ w: innerWidth, h: innerHeight }));
  useEffect(() => {
    const on = () => set({ w: innerWidth, h: innerHeight });
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return size;
}

/** One photo in the middle of the screen: its thumbnail straight away, the photo itself over it once it's here. */
function Slide({ file, at, on, ratio, screen, frame }: {
  file: CloudFile; at: number; on: boolean; ratio?: number; screen: { w: number; h: number }; frame: (el: HTMLDivElement | null) => void;
}) {
  const side = onSide(file);
  const { url, error } = useFileUrl(on ? file : null, 100 * 1024 * 1024);
  const small = useThumb(file);
  const thumb = cachedPreview(file) || small;
  const [real, setReal] = useState<{ w: number; h: number } | null>(null);
  const [guess, setGuess] = useState(ratio);
  const [here, setHere] = useState(false);
  useEffect(() => setHere(false), [url]);
  // Turning goes the short way round, also from 270 degrees back to 0.
  const turn = useRef(file.rot || 0);
  turn.current += ((((file.rot || 0) - turn.current) % 360) + 540) % 360 - 180;

  const known = real || (file.media?.w && file.media.h ? { w: file.media.w, h: file.media.h } : null);
  const shape = known ? (side ? known.h / known.w : known.w / known.h) : guess || 4 / 3;
  const f = fitBox(shape, screen.w, screen.h, known ? (side ? known.h : known.w) : undefined);
  const w = side ? f.h : f.w, h = side ? f.w : f.h;
  return (
    <div className="pv-slide" style={{ transform: at ? `translateX(${at * (screen.w + GAP)}px)` : undefined }} aria-hidden={!on}>
      <div ref={frame} className="pv-frame" style={{ left: f.x, top: f.y, width: f.w, height: f.h }}>
        {thumb && (
          <img className={here ? "pv-thumb done" : "pv-thumb"} src={thumb} alt="" draggable={false}
            onLoad={(e) => { const i = e.currentTarget; if (!known && i.naturalWidth) setGuess(i.naturalWidth / i.naturalHeight); }} />
        )}
        {url && (
          <img className={here ? "pv-full on" : "pv-full"} src={url} alt={file.name} draggable={false} data-testid={on ? "photo-full" : undefined}
            onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth) setReal({ w: i.naturalWidth, h: i.naturalHeight }); setHere(true); }}
            style={{ width: w, height: h, left: (f.w - w) / 2, top: (f.h - h) / 2, transform: `rotate(${turn.current}deg)` }} />
        )}
      </div>
      {on && !here && !error && <CircularProgress className="pv-wait" sx={{ color: "#fff" }} />}
      {on && error && <Typography sx={{ color: "#fff", px: 4, textAlign: "center", position: "relative" }}>{error}</Typography>}
    </div>
  );
}

/**
 * The photo viewer. A photo grows out of its thumbnail (`fly`) and shrinks back into it when the viewer
 * closes (`leaving`, then `onGone`); swiping moves the photos with the finger, pulling down closes.
 * Movement is written straight to the elements, so a finger isn't kept waiting for React.
 */
export function PhotoViewer({ file, list, fly, leaving, onGone }: { file: CloudFile; list: CloudFile[]; fly?: boolean; leaving?: boolean; onGone?: () => void }) {
  const liveFiles = useLibrary((s) => s.files);
  const vaultFiles = useLibrary((s) => s.vaultFiles);
  // Library photos follow the library (renamed, rotated, deleted); photos from a chat or a shared space stay as given.
  const photos = useMemo(() => {
    const now = new Map<string, CloudFile>();
    for (const f of liveFiles) now.set(f.key, f);
    const vault = new Map(vaultFiles.map((f) => [f.key, f]));
    return list.map((p) => (notMine(p) ? p : (p.vault ? vault : now).get(p.key))).filter((f): f is CloudFile => !!f && !f.trashed);
  }, [list, liveFiles, vaultFiles]);
  const [idx, setIdx] = useState(() => Math.max(0, photos.findIndex((f) => f.key === file.key)));
  const at = Math.min(idx, photos.length - 1);
  const cur = photos[at];
  // Rotate, star and delete are for your own files (not a chat's or a shared space's).
  const own = !!cur && !notMine(cur);
  const screen = useScreen();
  const [chrome, setChrome] = useState(true);
  // The thumbnail it opens from; its shape is the photo's.
  const [from] = useState(() => (fly && cur ? thumbnailOf(cur.key) : null));

  const root = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<string, HTMLDivElement>());
  const view = useRef<View>(HOME);
  const drag = useRef(0);
  const hidden = useRef<HTMLElement | null>(null);
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<any>(null);
  const frame = () => (cur ? frames.current.get(cur.key) : undefined);

  /** Hides the thumbnail while its photo is out, as if it had been picked up. */
  const lift = (img: HTMLElement | null) => {
    if (hidden.current) hidden.current.style.visibility = "";
    hidden.current = img;
    if (img) img.style.visibility = "hidden";
  };
  const show = (v: View, ms = 0) => {
    const el = frame();
    if (!el) return;
    const was = getComputedStyle(el).transform;
    el.getAnimations?.().forEach((a) => a.cancel());
    view.current = v;
    el.style.transform = v === HOME ? "" : css(v);
    if (ms && !still()) el.animate?.([{ transform: was }, { transform: css(v) }], { duration: ms, easing: EASE_OUT });
  };
  const slide = (x: number, ms = 0) => {
    const el = track.current!;
    const m = getComputedStyle(el).transform;
    const was = m && m !== "none" ? new DOMMatrixReadOnly(m).m41 : 0;
    el.getAnimations?.().forEach((a) => a.cancel());
    drag.current = x;
    el.style.transform = x ? `translateX(${x}px)` : "";
    if (ms && !still()) el.animate?.([{ transform: `translateX(${was}px)` }, { transform: `translateX(${x}px)` }], { duration: ms, easing: EASE_OUT });
    return was;
  };

  useLayoutEffect(() => {
    if (!fly || !cur) return;
    const el = frame(), soft = { duration: MID, easing: EASE_OUT };
    back.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], soft);
    root.current?.querySelectorAll(".pv-bar").forEach((b) => b.animate?.([{ opacity: 0 }, { opacity: 1 }], soft));
    if (!el) return;
    if (!from || still()) return void el.animate?.([{ opacity: 0, transform: still() ? "none" : "scale(.96)" }, { opacity: 1, transform: "none" }], { duration: MID, easing: EASE_OUT });
    const to = coverOf(boxOf(el), boxOf(from), cornerOf(from));
    lift(from);
    const a = el.animate?.([to, { transform: "none", clipPath: "inset(0px 0px round 0px)" }], { duration: SLOW, easing: EASE_OUT });
    whenDone(a, SLOW, () => alive.current && hidden.current === from && lift(null));
  }, []);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; lift(null); };
  }, []);

  // Going back into the thumbnail, or fading when it isn't on the page.
  useLayoutEffect(() => {
    if (!leaving) return;
    const el = frame();
    if (!el || !cur) return onGone?.();
    const to = still() ? null : thumbnailOf(cur.key, cur.key !== file.key);
    const ms = to ? MID : FAST, soft = { duration: ms, easing: EASE_OUT, fill: "forwards" as const };
    const b = back.current;
    b?.animate?.([{ opacity: getComputedStyle(b).opacity }, { opacity: 0 }], soft);
    root.current?.querySelectorAll(".pv-bar").forEach((x) => x.animate?.([{ opacity: getComputedStyle(x).opacity }, { opacity: 0 }], { duration: FAST, fill: "forwards" }));
    const now = getComputedStyle(el);
    const was = { transform: now.transform, clipPath: now.clipPath === "none" ? "inset(0px 0px round 0px)" : now.clipPath, opacity: 1 };
    let end: Keyframe = { ...was, opacity: 0 };
    if (to) {
      el.getAnimations?.().forEach((a) => a.cancel());
      el.style.transform = "";
      const r = boxOf(el);
      end = { ...coverOf({ ...r, x: r.x - drag.current }, boxOf(to), cornerOf(to)), opacity: 1 };
      if (drag.current) slide(0, ms);
      lift(to);
    }
    const a = el.animate?.([was, end], { duration: ms, easing: to ? EASE_MOVE : EASE_OUT, fill: "forwards" });
    whenDone(a, ms, () => { if (alive.current) { lift(null); onGone?.(); } });
  }, [leaving]);

  // Another photo: the row slides over from wherever the finger let go.
  const shown = useRef({ key: cur?.key, at });
  useLayoutEffect(() => {
    const was = shown.current;
    shown.current = { key: cur?.key, at };
    if (!cur || was.key === cur.key) return;
    view.current = HOME;
    frames.current.forEach((el) => { el.getAnimations?.().forEach((a) => a.cancel()); el.style.transform = ""; });
    if (back.current) back.current.style.opacity = "";
    const step = screen.w + GAP, by = Math.sign(at - was.at) * step;
    const moved = slide(0);
    if (by && !still()) {
      const x = clamp(moved + by, -step, step);
      track.current!.animate?.([{ transform: `translateX(${x}px)` }, { transform: "none" }], { duration: SLOW, easing: EASE_OUT });
    }
  }, [cur?.key]);

  useEffect(() => {
    if (!cur && !leaving) setUI({ viewer: null });
  }, [cur, leaving]);
  useEffect(() => {
    if (leaving) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  if (!cur) return null;

  function close() {
    setUI({ viewer: null });
  }
  function go(d: number) {
    setIdx(clamp(at + d, 0, photos.length - 1));
  }

  /** Zoomed in, a photo can't be pushed off the screen. */
  const inside = (v: View): View => {
    const el = frame();
    if (!el || v.s <= 1.01) return HOME;
    const mx = Math.max(0, (el.offsetWidth * v.s - screen.w) / 2), my = Math.max(0, (el.offsetHeight * v.s - screen.h) / 2);
    return { s: v.s, x: clamp(v.x, -mx, mx), y: clamp(v.y, -my, my) };
  };
  /** Zoomed to `s`, keeping what's under a point of the screen where it is. */
  const around = (v: View, s: number, px: number, py: number): View => {
    const cx = px - screen.w / 2, cy = py - screen.h / 2, k = s / v.s;
    return { s, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
  };
  const two = (p: { x: number; y: number }[]) => ({ d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y), x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
  const begin = () => {
    const pts = [...ptrs.current.values()];
    if (pts.length === 2) start.current = { pinch: two(pts), v: view.current };
    else if (pts.length === 1) start.current = { ...pts[0], v: view.current, dx: drag.current, at: Date.now(), last: [], way: view.current.s > 1 ? "pan" : drag.current ? "x" : "", again: !!start.current };
    else start.current = null;
  };
  const onDown = (e: React.PointerEvent) => {
    if (leaving || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (!ptrs.current.size) {
      // Caught while still moving: carry on from there.
      const m = getComputedStyle(track.current!).transform;
      const x = m && m !== "none" ? new DOMMatrixReadOnly(m).m41 : 0;
      slide(Math.abs(x) > 4 ? x : 0);
    }
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    begin();
  };
  const onMove = (e: React.PointerEvent) => {
    const st = start.current;
    if (!ptrs.current.has(e.pointerId) || !st) return;
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...ptrs.current.values()];
    if (st.pinch) {
      if (pts.length < 2) return;
      const p = two(pts), v = around(st.v, clamp((st.v.s * p.d) / (st.pinch.d || 1), 0.75, 6), st.pinch.x, st.pinch.y);
      return show({ s: v.s, x: v.x + p.x - st.pinch.x, y: v.y + p.y - st.pinch.y });
    }
    const dx = e.clientX - st.x, dy = e.clientY - st.y;
    st.last = [...st.last.filter((l: any) => e.timeStamp - l.t < 90), { t: e.timeStamp, x: e.clientX, y: e.clientY }];
    if (!st.way) {
      if (Math.hypot(dx, dy) < 8) return;
      st.way = dy > Math.abs(dx) * 1.2 ? "down" : "x";
    }
    if (st.way === "pan") show({ s: st.v.s, x: st.v.x + dx, y: st.v.y + dy });
    else if (st.way === "x") {
      const x = st.dx + dx, end = (x > 0 && at === 0) || (x < 0 && at === photos.length - 1);
      slide(end ? x / 3 : x); // nothing further that way: it gives a little
    } else {
      const far = Math.max(0, dy) / screen.h;
      show({ s: 1 - Math.min(0.45, far * 0.7), x: dx, y: Math.max(dy, dy / 4) });
      back.current!.style.opacity = String(1 - Math.min(0.85, far * 1.6));
    }
  };
  const onUp = (e: React.PointerEvent) => {
    if (!ptrs.current.delete(e.pointerId)) return;
    const st = start.current;
    if (ptrs.current.size) {
      if (view.current.s <= 1) show(HOME, 200);
      return begin(); // a finger left after a pinch goes on moving the photo
    }
    start.current = null;
    if (!st) return;
    if (st.pinch || st.way === "pan") return show(inside(view.current.s > 5 ? around(view.current, 5, screen.w / 2, screen.h / 2) : view.current), MID);
    const first = st.last[0], gone = e.type === "pointercancel";
    const speed = (k: "x" | "y") => (first && e.timeStamp > first.t ? ((k === "x" ? e.clientX : e.clientY) - first[k]) / (e.timeStamp - first.t) : 0);
    if (st.way === "down") {
      if (!gone && speed("y") > -0.1 && (view.current.y > screen.h * 0.16 || speed("y") > 0.6)) return close();
      show(HOME, MID);
      const was = back.current!.style.opacity;
      back.current!.style.opacity = "";
      back.current!.animate?.([{ opacity: was || 1 }, { opacity: 1 }], { duration: MID, easing: EASE_OUT });
    } else if (st.way === "x") {
      const v = speed("x"), x = drag.current, d = x < 0 ? 1 : -1;
      const next = !gone && !!photos[at + d] && (Math.abs(x) > screen.w * 0.35 || Math.abs(x) > 70 && Math.sign(v) !== -Math.sign(x) || Math.abs(v) > 0.4 && Math.sign(v) === Math.sign(x));
      if (next) go(d);
      else slide(0, MID);
    } else {
      if (drag.current) slide(0, 200);
      if (!gone && !st.again && Date.now() - st.at < 300) setChrome((c) => !c);
    }
  };
  const zoomAt = (e: React.MouseEvent) => show(view.current.s > 1 ? HOME : inside(around(HOME, 2.5, e.clientX, e.clientY)), 260);

  const bar = { position: "absolute", left: 0, right: 0, display: "flex", alignItems: "center", gap: 1, px: 1, py: 1, color: "#fff", zIndex: 2, transition: "opacity var(--go-fast)", opacity: chrome ? 1 : 0, pointerEvents: chrome ? "auto" : "none" } as const;
  return (
    <Box ref={root} sx={{ position: "fixed", inset: 0, zIndex: 1300, overflow: "hidden", touchAction: "none", userSelect: "none", ...(leaving && { pointerEvents: "none", "& *": { pointerEvents: "none !important" } }) }} data-testid={leaving ? undefined : "photo-viewer"} aria-hidden={leaving}>
      <div ref={back} className="pv-back" />
      <Box className="pv-bar" sx={{ ...bar, top: 0, background: "linear-gradient(#000a, transparent)", pt: "max(8px, var(--top-inset))" }}>
        <IconButton color="inherit" onClick={close} aria-label="Close"><ArrowBackRounded /></IconButton>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography noWrap fontWeight={600}>{cur.name}</Typography>
          <Typography variant="caption" sx={{ opacity: 0.8 }}>{at + 1} of {photos.length}</Typography>
        </Box>
      </Box>
      <div className="pv-stage" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={zoomAt}
        onWheel={(e) => { const v = view.current; show(inside(around(v, clamp(v.s * (e.deltaY < 0 ? 1.15 : 0.87), 1, 5), e.clientX, e.clientY))); }}>
        <div ref={track} className="pv-track">
          {[at - 1, at, at + 1].map((i) => photos[i] && (
            <Slide key={photos[i].key} file={photos[i]} at={i - at} on={i === at} screen={screen}
              ratio={from && photos[i].key === file.key ? from.naturalWidth / from.naturalHeight : undefined}
              frame={(el) => { el ? frames.current.set(photos[i].key, el) : frames.current.delete(photos[i].key); }} />
          ))}
        </div>
      </div>
      {photos.length > 1 && chrome && (
        <>
          <IconButton className="pv-bar" onClick={() => go(-1)} disabled={at === 0} sx={{ position: "absolute", left: 4, top: "50%", color: "#fff", bgcolor: "#0006", display: { xs: "none", sm: "flex" } }} aria-label="Previous"><ChevronLeftRounded /></IconButton>
          <IconButton className="pv-bar" onClick={() => go(1)} disabled={at === photos.length - 1} sx={{ position: "absolute", right: 4, top: "50%", color: "#fff", bgcolor: "#0006", display: { xs: "none", sm: "flex" } }} aria-label="Next"><ChevronRightRounded /></IconButton>
        </>
      )}
      <Box className="pv-bar" sx={{ ...bar, bottom: 0, justifyContent: "space-around", background: "linear-gradient(transparent, #000a)", pb: "max(10px, env(safe-area-inset-bottom))" }}>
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
