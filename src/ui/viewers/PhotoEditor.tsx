// Edit a photo: crop, turn, straighten, light, contrast, colour. Saved as a new version; the
// original stays under Info → Versions.
import { CloseRounded, CropRounded, RestartAltRounded, Rotate90DegreesCcwRounded, TuneRounded } from "@mui/icons-material";
import { Box, Button, Chip, CircularProgress, IconButton, Slider, Typography } from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLibrary } from "../../core/library";
import { NO_EDIT, canvasBlob, cropFor, frameOf, isEdited, outputOf, renderEdit, type Edit } from "../../core/photoEdit";
import { enqueueUploads } from "../../core/transfers";
import type { CloudFile } from "../../core/types";
import { notify, setUI } from "../store";
import { useFileUrl } from "./open";

const RATIOS: { label: string; r: number | "orig" | null }[] = [
  { label: "Free", r: null },
  { label: "Original", r: "orig" },
  { label: "Square", r: 1 },
  { label: "4:3", r: 4 / 3 },
  { label: "3:4", r: 3 / 4 },
  { label: "16:9", r: 16 / 9 },
];
const MIN = 0.05;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function PhotoEditor({ file, list }: { file: CloudFile; list?: CloudFile[] }) {
  const { url, error } = useFileUrl(file, 100 * 1024 * 1024);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [loadErr, setLoadErr] = useState("");
  // Start from the photo as it's shown (a turn made with Rotate becomes part of the edit).
  const [e, setE] = useState<Edit>({ ...NO_EDIT, rot: (file.rot || 0) as Edit["rot"] });
  const [ratio, setRatio] = useState<number | "orig" | null>(null);
  const [tab, setTab] = useState<"crop" | "adjust">("crop");
  const [saving, setSaving] = useState(false);
  const back = () => setUI({ viewer: { kind: "photo", file, list } });

  useEffect(() => {
    if (!url) return;
    const im = new Image();
    im.decoding = "async";
    im.onload = () => setImg(im);
    im.onerror = () => setLoadErr("This photo can't be edited here (its format isn't one this browser can draw).");
    im.src = url;
  }, [url]);
  useEffect(() => {
    const key = (ev: KeyboardEvent) => ev.key === "Escape" && !saving && back();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  const fr = img ? frameOf(img.naturalWidth, img.naturalHeight, e.rot) : { w: 1, h: 1 };
  const pxRatio = (r: number | "orig" | null) => (r === "orig" ? fr.w / fr.h : r);
  // The whole picture (turned, straightened, toned), small; the crop box is drawn over it.
  const preview = useMemo(() => (img ? renderEdit(img, e, { maxSide: 1400, full: true }) : null), [img, e.rot, e.angle, e.light, e.contrast, e.color]);
  const cvRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = cvRef.current;
    if (!cv || !preview) return;
    cv.width = preview.width;
    cv.height = preview.height;
    cv.getContext("2d")!.drawImage(preview, 0, 0);
  }, [preview]);

  // The picture's box: as big as fits the space, at the picture's shape.
  const area = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSpace({ w: el.clientWidth - 32, h: el.clientHeight - 32 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [img]);
  const bw = Math.max(1, Math.min(space.w, (space.h * fr.w) / fr.h));
  const bh = (bw * fr.h) / fr.w;

  const set = (p: Partial<Edit>) => setE((x) => ({ ...x, ...p }));
  const turn = () => {
    const rot = ((e.rot + 270) % 360) as Edit["rot"];
    const f2 = img ? frameOf(img.naturalWidth, img.naturalHeight, rot) : fr;
    const r = ratio === "orig" ? f2.w / f2.h : ratio;
    setE((x) => ({ ...x, rot, crop: cropFor(r, f2.w, f2.h) }));
  };
  const pickRatio = (r: number | "orig" | null) => {
    setRatio(r);
    set({ crop: cropFor(pxRatio(r), fr.w, fr.h) });
  };

  // ---- dragging the crop box (inside it: move; corners: resize)
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: string; x: number; y: number; c: Edit["crop"] } | null>(null);
  const onDown = (mode: string) => (ev: React.PointerEvent) => {
    ev.stopPropagation();
    (ev.target as Element).setPointerCapture?.(ev.pointerId);
    drag.current = { mode, x: ev.clientX, y: ev.clientY, c: e.crop };
  };
  const onMove = (ev: React.PointerEvent) => {
    const d = drag.current;
    const el = box.current;
    if (!d || !el) return;
    const r = el.getBoundingClientRect();
    const dx = (ev.clientX - d.x) / r.width, dy = (ev.clientY - d.y) / r.height;
    let { x, y, w, h } = d.c;
    if (d.mode === "move") {
      x = clamp(x + dx, 0, 1 - w);
      y = clamp(y + dy, 0, 1 - h);
    } else {
      const left = d.mode.includes("w"), top = d.mode.includes("n");
      let x2 = x + w, y2 = y + h;
      if (left) x = clamp(x + dx, 0, x2 - MIN); else x2 = clamp(x2 + dx, x + MIN, 1);
      if (top) y = clamp(y + dy, 0, y2 - MIN); else y2 = clamp(y2 + dy, y + MIN, 1);
      w = x2 - x;
      h = y2 - y;
      const pr = pxRatio(ratio);
      if (pr) {
        // Keep the ratio: the height follows the width, within the picture.
        h = (w * fr.w) / pr / fr.h;
        if (top) y = y2 - h;
        if (y < 0 || y + h > 1) {
          h = top ? y2 : 1 - y;
          w = (h * fr.h * pr) / fr.w;
          if (top) y = y2 - h;
          if (left) x = x2 - w;
        }
      }
    }
    set({ crop: { x, y, w, h } });
  };
  const onUp = () => (drag.current = null);

  const save = async () => {
    if (!img || !isEdited(e)) return back();
    setSaving(true);
    try {
      const out = outputOf(file.name);
      const blob = await canvasBlob(renderEdit(img, e), out.mime);
      const edited = new File([blob], out.name, { type: out.mime, lastModified: Date.now() });
      // The new version keeps when and where the photo was taken (the drawn copy has no EXIF);
      // favorite, tags and note come over with the version history.
      const keep = { ...(file.taken ? { ct: file.taken } : {}), ...(file.geo ? { gp: file.geo } : {}) };
      enqueueUploads([edited], file.folder, file.src, false, {
        supersede: () => file.key,
        extra: () => keep,
        onDone: (_f, key) => {
          const nf = useLibrary.getState().files.find((f) => f.key === key);
          setSaving(false);
          notify("Saved. The original is under Info → Versions.");
          if (nf) setUI({ viewer: { kind: "photo", file: nf, list: (list || []).map((f) => (f.key === file.key ? nf : f)) } });
          else setUI({ viewer: null });
        },
        onFail: () => {
          setSaving(false);
          notify("Couldn't save the edited photo. See Transfers.");
        },
      });
    } catch (err: any) {
      setSaving(false);
      notify(String(err?.message || err));
    }
  };

  const c = e.crop;
  const pct = (v: number) => `${v * 100}%`;
  const handle = (mode: string, sx: object) => (
    <Box onPointerDown={onDown(mode)} data-testid={`crop-${mode}`} sx={{ position: "absolute", width: 22, height: 22, borderColor: "#fff", borderStyle: "solid", borderWidth: 0, touchAction: "none", ...sx }} />
  );
  return (
    <Box data-testid="photo-editor" sx={{ position: "fixed", inset: 0, zIndex: 1400, bgcolor: "#0c0c0e", color: "#fff", display: "flex", flexDirection: "column" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1, py: 1, pt: "max(8px, env(safe-area-inset-top))" }}>
        <IconButton color="inherit" onClick={back} disabled={saving} aria-label="Cancel editing" data-testid="edit-cancel"><CloseRounded /></IconButton>
        <Typography sx={{ flex: 1 }} noWrap>{file.name}</Typography>
        <Button color="inherit" startIcon={<RestartAltRounded />} disabled={saving || !isEdited({ ...e, rot: e.rot === (file.rot || 0) ? 0 : e.rot })} data-testid="edit-reset"
          onClick={() => { setRatio(null); setE({ ...NO_EDIT, rot: (file.rot || 0) as Edit["rot"] }); }}>Reset</Button>
        <Button variant="contained" disabled={saving || !img} onClick={save} data-testid="edit-save">{saving ? <CircularProgress size={20} color="inherit" /> : "Save"}</Button>
      </Box>

      <Box ref={area} sx={{ flex: 1, minHeight: 0, display: "grid", placeItems: "center", p: 2 }} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {!img && (error || loadErr ? <Typography color="warning.main">{error || loadErr}</Typography> : <CircularProgress color="inherit" />)}
        {img && (
          <Box ref={box} sx={{ position: "relative", width: bw, height: bh, lineHeight: 0 }}>
            <canvas ref={cvRef} data-testid="edit-canvas" style={{ width: "100%", height: "100%", display: "block" }} />
            {tab === "crop" && (
              <Box data-testid="crop-box" onPointerDown={onDown("move")}
                sx={{ position: "absolute", left: pct(c.x), top: pct(c.y), width: pct(c.w), height: pct(c.h), outline: "1px solid #fff", boxShadow: "0 0 0 9999px rgba(0,0,0,.55)", cursor: "move", touchAction: "none",
                  backgroundImage: "linear-gradient(to right, transparent 33.2%, #fff6 33.3%, transparent 33.4%, transparent 66.5%, #fff6 66.6%, transparent 66.7%), linear-gradient(to bottom, transparent 33.2%, #fff6 33.3%, transparent 33.4%, transparent 66.5%, #fff6 66.6%, transparent 66.7%)" }}>
                {handle("nw", { left: -3, top: -3, borderLeftWidth: 4, borderTopWidth: 4, cursor: "nwse-resize" })}
                {handle("ne", { right: -3, top: -3, borderRightWidth: 4, borderTopWidth: 4, cursor: "nesw-resize" })}
                {handle("sw", { left: -3, bottom: -3, borderLeftWidth: 4, borderBottomWidth: 4, cursor: "nesw-resize" })}
                {handle("se", { right: -3, bottom: -3, borderRightWidth: 4, borderBottomWidth: 4, cursor: "nwse-resize" })}
              </Box>
            )}
          </Box>
        )}
      </Box>

      <Box sx={{ px: 2, pb: "max(12px, env(safe-area-inset-bottom))", maxWidth: 720, width: "100%", mx: "auto" }}>
        {tab === "crop" ? (
          <>
            <Box sx={{ display: "flex", gap: 1, overflowX: "auto", pb: 1 }}>
              {RATIOS.map((r) => (
                <Chip key={r.label} label={r.label} data-testid="edit-ratio" data-ratio={r.label} onClick={() => pickRatio(r.r)} color={ratio === r.r ? "primary" : "default"}
                  sx={{ color: "#fff", flexShrink: 0 }} variant={ratio === r.r ? "filled" : "outlined"} />
              ))}
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
              <IconButton color="inherit" onClick={turn} aria-label="Turn left" data-testid="edit-turn"><Rotate90DegreesCcwRounded /></IconButton>
              <Typography variant="body2" sx={{ width: 80 }}>Straighten</Typography>
              <Slider size="small" min={-45} max={45} step={0.5} value={e.angle} onChange={(_, v) => set({ angle: v as number })} valueLabelDisplay="auto" valueLabelFormat={(v) => `${v}°`}
                slotProps={{ input: { "aria-label": "Straighten", "data-testid": "edit-angle" } as any }} marks={[{ value: 0 }]} />
            </Box>
          </>
        ) : (
          (["light", "contrast", "color"] as const).map((k) => (
            <Box key={k} sx={{ display: "flex", alignItems: "center", gap: 2 }}>
              <Typography variant="body2" sx={{ width: 80 }}>{{ light: "Light", contrast: "Contrast", color: "Colour" }[k]}</Typography>
              <Slider size="small" min={-100} max={100} value={e[k]} onChange={(_, v) => set({ [k]: v as number })} valueLabelDisplay="auto" marks={[{ value: 0 }]}
                slotProps={{ input: { "aria-label": k === "color" ? "Colour" : k[0].toUpperCase() + k.slice(1), "data-testid": `edit-${k}` } as any }} />
            </Box>
          ))
        )}
        <Box sx={{ display: "flex", justifyContent: "center", gap: 1, mt: 1 }}>
          <Button color="inherit" startIcon={<CropRounded />} onClick={() => setTab("crop")} data-testid="edit-tab-crop" sx={{ opacity: tab === "crop" ? 1 : 0.6 }}>Crop</Button>
          <Button color="inherit" startIcon={<TuneRounded />} onClick={() => setTab("adjust")} data-testid="edit-tab-adjust" sx={{ opacity: tab === "adjust" ? 1 : 0.6 }}>Adjust</Button>
        </Box>
        <Typography variant="caption" sx={{ display: "block", textAlign: "center", opacity: 0.6, mt: 0.5 }}>
          Saved as a new version; the original stays under Info → Versions.
        </Typography>
      </Box>
    </Box>
  );
}
