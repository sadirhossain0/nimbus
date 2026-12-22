// Scan a document: photos of pages → straightened, cleaned up → one PDF (or pictures) in Nimbus.
import { AddAPhotoRounded, ArrowBackRounded, ArrowForwardRounded, CloseRounded, DeleteOutlineRounded, PhotoLibraryRounded, RotateRightRounded, ZoomOutMapRounded } from "@mui/icons-material";
import { Box, Button, ButtonBase, Chip, CircularProgress, IconButton, TextField, ThemeProvider, Tooltip, Typography } from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { canvasBlob } from "../core/photoEdit";
import { clean, findPage, FULL, makePdf, sizeOf, straighten, turned, valid, type Look, type Pixels, type Pt, type Quad } from "../core/scan";
import { useSettings } from "../core/settings";
import { enqueueUploads } from "../core/transfers";
import { makeTheme } from "../theme";
import { confirm, go, notify, notifyError, setUI, ui, useUI } from "./store";

interface Page {
  id: number;
  /** The photo, upright, at most 3000 pixels. */
  src: HTMLCanvasElement;
  quad: Quad;
  look: Look;
  /** The finished page, as last made. */
  out?: { url: string; blob: Blob; width: number; height: number };
}
const LOOKS: [Look, string][] = [["color", "Color"], ["gray", "Grayscale"], ["bw", "Black & white"], ["photo", "As photographed"]];
const LAST_LOOK = "nimbus-scan-look";
let ids = 0;
let back = () => {};
/** The Back button or gesture, while the scanner is open. */
export const scanBack = () => back();

const canvas = (w: number, h: number) => Object.assign(document.createElement("canvas"), { width: w, height: h });
const pixels = (c: HTMLCanvasElement): Pixels => c.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height);
function small(src: HTMLCanvasElement, max: number) {
  const s = Math.min(1, max / Math.max(src.width, src.height));
  const c = canvas(Math.max(1, Math.round(src.width * s)), Math.max(1, Math.round(src.height * s)));
  c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
async function open(file: File): Promise<Page> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error(`${file.name} can't be opened as a picture here.`); });
    const s = Math.min(1, 3000 / Math.max(img.naturalWidth, img.naturalHeight));
    const src = canvas(Math.max(1, Math.round(img.naturalWidth * s)), Math.max(1, Math.round(img.naturalHeight * s)));
    src.getContext("2d")!.drawImage(img, 0, 0, src.width, src.height);
    const look = localStorage.getItem(LAST_LOOK) as Look;
    return { id: ++ids, src, quad: findPage(pixels(small(src, 400))) || FULL, look: LOOKS.some(([l]) => l === look) ? look : "color" };
  } finally {
    URL.revokeObjectURL(url);
  }
}
function render(p: Page, max?: number) {
  const src = max ? small(p.src, max) : p.src;
  const { width, height } = sizeOf(p.quad, src.width, src.height);
  const r = clean(straighten(pixels(src), p.quad, width, height), p.look);
  const c = canvas(width, height);
  c.getContext("2d")!.putImageData(new ImageData(r.data as any, width, height), 0, 0);
  return c;
}
const pause = () => new Promise((r) => setTimeout(r, 30)); // lets the screen show what's going on
const today = () => { const d = new Date(), z = (n: number) => String(n).padStart(2, "0"); return `Scan ${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}.${z(d.getMinutes())}`; };

/** One page: drag the corners, pick how it looks. */
function PageEditor({ page, onDone, onCancel, single }: { page: Page; onDone: (p: Page) => void; onCancel: () => void; single: boolean }) {
  const [p, setP] = useState(page);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [space, setSpace] = useState({ w: 0, h: 0 });
  const [drag, setDrag] = useState<{ i: number; off: Pt } | null>(null);
  useEffect(() => {
    const ro = new ResizeObserver(() => area.current && setSpace({ w: area.current.clientWidth - 48, h: area.current.clientHeight - 48 }));
    ro.observe(area.current!);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const s = small(p.src, 1400);
    Object.assign(cv.current!, { width: s.width, height: s.height });
    cv.current!.getContext("2d")!.drawImage(s, 0, 0);
  }, [p.src]);
  const bw = Math.max(1, Math.min(space.w, (space.h * p.src.width) / p.src.height)), bh = (bw * p.src.height) / p.src.width;
  const place = (i: number, x: number, y: number) => setP((o) => {
    const quad = o.quad.map((c, j) => (j === i ? [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))] : c)) as Quad;
    return valid(quad) ? { ...o, quad } : o;
  });
  const at = (e: React.PointerEvent): Pt => { const r = box.current!.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
  const turn = () => {
    const src = canvas(p.src.height, p.src.width), g = src.getContext("2d")!;
    g.translate(src.width, 0);
    g.rotate(Math.PI / 2);
    g.drawImage(p.src, 0, 0);
    setP({ ...p, src, quad: turned(p.quad) });
  };
  const done = async () => {
    setBusy(true);
    await pause();
    try {
      const c = render(p);
      const blob = await canvasBlob(c, "image/jpeg");
      try { localStorage.setItem(LAST_LOOK, p.look); } catch { /* private mode */ }
      onDone({ ...p, out: { url: URL.createObjectURL(blob), blob, width: c.width, height: c.height } });
    } catch (e) {
      setBusy(false);
      notifyError(e, "Couldn't make this page");
    }
  };
  const pts = p.quad.map(([x, y]) => `${x * bw},${y * bh}`).join(" ");
  const NAMES = ["Top left", "Top right", "Bottom right", "Bottom left"];
  return (
    <>
      <Box ref={area} sx={{ flex: 1, minHeight: 0, display: "grid", placeItems: "center", p: 3, overflow: "hidden" }}>
        <Box ref={box} data-testid="scan-photo" sx={{ position: "relative", width: bw, height: bh, touchAction: "none" }}
          onPointerMove={(e) => { if (drag) { const [x, y] = at(e); place(drag.i, x + drag.off[0], y + drag.off[1]); } }} onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)}>
          <canvas ref={cv} style={{ width: "100%", height: "100%", display: "block" }} />
          <svg width={bw} height={bh} style={{ position: "absolute", inset: 0, overflow: "visible", pointerEvents: "none" }}>
            <path d={`M0 0H${bw}V${bh}H0Z M${pts.replace(/ /g, "L")}Z`} fillRule="evenodd" fill="rgba(0,0,0,.5)" />
            <polygon points={pts} fill="none" stroke="#5b9dff" strokeWidth={2} />
          </svg>
          {p.quad.map(([x, y], i) => (
            <Box key={i} role="slider" tabIndex={0} aria-label={`${NAMES[i]} corner`} aria-valuenow={Math.round(x * 100)} aria-valuetext={`${Math.round(x * 100)}% across, ${Math.round(y * 100)}% down`} data-testid={`scan-corner-${i}`}
              onPointerDown={(e) => { e.preventDefault(); e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); const [a, b] = at(e); setDrag({ i, off: [x - a, y - b] }); }}
              onKeyDown={(e) => { const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, Pt>)[e.key]; if (d) { e.preventDefault(); place(i, x + d[0] * 0.005, y + d[1] * 0.005); } }}
              sx={{ position: "absolute", left: x * bw - 22, top: y * bh - 22, width: 44, height: 44, display: "grid", placeItems: "center", touchAction: "none", cursor: "grab", outline: "none",
                "&::after": { content: '""', width: 20, height: 20, borderRadius: "50%", bgcolor: "#fff", border: "3px solid #2f6fe0", boxSizing: "border-box" }, "&:focus-visible::after": { outline: "3px solid #fff" } }} />
          ))}
        </Box>
      </Box>
      <Box sx={{ px: 2, pb: "max(12px, env(safe-area-inset-bottom))", maxWidth: 720, width: "100%", mx: "auto" }}>
        <Box sx={{ display: "flex", gap: 1, overflowX: "auto", pb: 1.5 }}>
          {LOOKS.map(([l, n]) => <Chip key={l} label={n} onClick={() => setP({ ...p, look: l })} color={p.look === l ? "primary" : "default"} variant={p.look === l ? "filled" : "outlined"} aria-pressed={p.look === l} sx={{ color: "#fff", flexShrink: 0 }} />)}
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
          <Tooltip title="Turn"><IconButton color="inherit" onClick={turn} aria-label="Turn"><RotateRightRounded /></IconButton></Tooltip>
          <Tooltip title="Use the whole photo"><IconButton color="inherit" onClick={() => setP({ ...p, quad: FULL })} aria-label="Use the whole photo"><ZoomOutMapRounded /></IconButton></Tooltip>
          <Box sx={{ flex: 1 }} />
          <Button color="inherit" onClick={onCancel} disabled={busy}>{single ? "Cancel" : "Back"}</Button>
          <Button variant="contained" onClick={done} disabled={busy} data-testid="scan-page-done">{busy ? <CircularProgress size={20} color="inherit" /> : "Done"}</Button>
        </Box>
      </Box>
    </>
  );
}

export function Scanner() {
  const folder = useUI((s) => s.scan);
  const accent = useSettings((s) => s.accent);
  const theme = useMemo(() => makeTheme("dark", accent, true), [accent]); // on black, whatever the app's theme
  return folder === null ? null : <ThemeProvider theme={theme}><Scan folder={folder} /></ThemeProvider>;
}

function Scan({ folder }: { folder: string }) {
  const [pages, setPages] = useState<Page[]>([]);
  /** Photos just taken, still to be checked. */
  const [queue, setQueue] = useState<Page[]>([]);
  const [edit, setEdit] = useState<Page | null>(null);
  const [name, setName] = useState(today);
  const [busy, setBusy] = useState("");
  const snap = useRef<HTMLInputElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const touch = matchMedia("(pointer: coarse)").matches;
  const now = edit || queue[0];
  const all = useRef<Page[]>([]);
  all.current = pages;
  useEffect(() => () => all.current.forEach((p) => p.out && URL.revokeObjectURL(p.out.url)), []);

  const add = async (list: FileList | null) => {
    const files = Array.from(list || []);
    if (!files.length) return;
    setBusy("Opening…");
    await pause();
    for (const f of files) {
      try {
        const p = await open(f);
        setQueue((q) => [...q, p]);
      } catch (e) {
        notifyError(e);
      }
    }
    setBusy("");
  };
  const close = async () => {
    if ((pages.length || queue.length) && !(await confirm("Leave the scanner?", "The pages you scanned haven't been saved.", "Leave", true))) return;
    setUI({ scan: null });
  };
  const skip = () => (edit ? setEdit(null) : setQueue((q) => q.slice(1)));
  back = () => (now ? skip() : void close());
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && !ui().dialog && !e.defaultPrevented && back();
    addEventListener("keydown", key);
    return () => { removeEventListener("keydown", key); back = () => {}; };
  }, []);
  const keep = (p: Page) => {
    if (edit) {
      if (edit.out) URL.revokeObjectURL(edit.out.url);
      setPages((l) => l.map((x) => (x.id === p.id ? p : x)));
      setEdit(null);
    } else {
      setPages((l) => [...l, p]);
      setQueue((q) => q.slice(1));
    }
  };
  const move = (i: number, d: number) => setPages((l) => { const n = [...l]; [n[i], n[i + d]] = [n[i + d], n[i]]; return n; });
  const save = async () => {
    setBusy("Saving…");
    await pause();
    try {
      const n = (name.trim() || today()).replace(/[/\\]/g, "-").replace(/\.pdf$/i, "");
      const jpgs = await Promise.all(pages.map(async (p) => ({ jpeg: new Uint8Array(await p.out!.blob.arrayBuffer()), width: p.out!.width, height: p.out!.height })));
      enqueueUploads([new File([makePdf(jpgs, n)], `${n}.pdf`, { type: "application/pdf", lastModified: Date.now() })], folder);
      setUI({ scan: null });
      notify(`Saving “${n}.pdf”`, { label: "View", run: () => go("transfers") });
    } catch (e) {
      setBusy("");
      notifyError(e, "Couldn't save the scan");
    }
  };

  const buttons = (
    <>
      {touch && <Button variant={pages.length ? "outlined" : "contained"} color={pages.length ? "inherit" : "primary"} startIcon={<AddAPhotoRounded />} onClick={() => snap.current?.click()} data-testid="scan-snap">{pages.length ? "Add page" : "Take a photo"}</Button>}
      <Button variant={touch || pages.length ? "outlined" : "contained"} color={touch || pages.length ? "inherit" : "primary"} startIcon={<PhotoLibraryRounded />} onClick={() => pick.current?.click()} data-testid="scan-pick">{touch ? "From photos" : pages.length ? "Add photos" : "Choose photos"}</Button>
    </>
  );
  return (
    <Box data-testid="scanner" role="dialog" aria-label="Scan a document" sx={{ position: "fixed", inset: 0, zIndex: 1250, bgcolor: "#0c0c0e", color: "#fff", display: "flex", flexDirection: "column" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1, pb: 1, pt: "max(8px, env(safe-area-inset-top))" }}>
        <IconButton color="inherit" onClick={close} aria-label="Close the scanner"><CloseRounded /></IconButton>
        <Typography sx={{ flex: 1 }} fontWeight={600} noWrap>{now ? (edit ? "Edit page" : queue.length > 1 ? `Check the edges (${queue.length} to go)` : "Check the edges") : "Scan a document"}</Typography>
      </Box>
      {now ? (
        <PageEditor key={now.id} page={now} single={!edit} onDone={keep} onCancel={skip} />
      ) : pages.length ? (
        <>
          <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto", p: 2, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 2, alignContent: "start", maxWidth: 1000, width: "100%", mx: "auto" }}>
            {pages.map((p, i) => (
              <Box key={p.id} data-testid="scan-page">
                <ButtonBase onClick={() => setEdit(p)} aria-label={`Edit page ${i + 1}`} sx={{ width: "100%", height: 200, bgcolor: "#1b1b1f", borderRadius: 0.75, p: 1 }}>
                  <img src={p.out!.url} alt="" style={{ maxWidth: "100%", maxHeight: "100%", display: "block" }} />
                </ButtonBase>
                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <IconButton size="small" color="inherit" disabled={!i} onClick={() => move(i, -1)} aria-label={`Move page ${i + 1} earlier`}><ArrowBackRounded fontSize="small" /></IconButton>
                  <Typography variant="body2">{i + 1}</Typography>
                  <IconButton size="small" color="inherit" disabled={i === pages.length - 1} onClick={() => move(i, 1)} aria-label={`Move page ${i + 1} later`}><ArrowForwardRounded fontSize="small" /></IconButton>
                  <IconButton size="small" color="inherit" onClick={() => { URL.revokeObjectURL(p.out!.url); setPages((l) => l.filter((x) => x.id !== p.id)); }} aria-label={`Remove page ${i + 1}`}><DeleteOutlineRounded fontSize="small" /></IconButton>
                </Box>
              </Box>
            ))}
          </Box>
          <Box sx={{ px: 2, pt: 1.5, pb: "max(16px, env(safe-area-inset-bottom))", maxWidth: 720, width: "100%", mx: "auto" }}>
            <TextField fullWidth size="small" label="Name" value={name} onChange={(e) => setName(e.target.value)} helperText={`Saved as a PDF in ${folder === "/" ? "All files" : folder}`} inputProps={{ "data-testid": "scan-name" }} sx={{ mb: 1.5 }} />
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>{buttons}<Box sx={{ flex: 1 }} /><Button variant="contained" onClick={save} disabled={!!busy} data-testid="scan-save">Save</Button></Box>
          </Box>
        </>
      ) : (
        <Box sx={{ flex: 1, display: "grid", placeItems: "center", p: 3 }}>
          <Box sx={{ textAlign: "center", maxWidth: 360 }}>
            {busy ? <CircularProgress color="inherit" /> : (
              <>
                <Typography sx={{ mb: 3, opacity: 0.8 }}>{touch ? "Take a photo of each page" : "Choose a photo of each page"}. The edges are found and straightened, and the pages become one PDF. It all happens on this device.</Typography>
                <Box sx={{ display: "flex", gap: 1, justifyContent: "center", flexWrap: "wrap" }}>{buttons}</Box>
              </>
            )}
          </Box>
        </Box>
      )}
      <input ref={snap} type="file" accept="image/*" capture="environment" hidden data-testid="scan-snap-input" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
      <input ref={pick} type="file" accept="image/*" multiple hidden data-testid="scan-pick-input" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
    </Box>
  );
}
