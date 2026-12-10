/**
 * Simple photo edits: turn, straighten, crop, light, contrast and colour. The same drawing makes the
 * preview (small) and the saved copy (full size), so what you see is what's saved. Saved as a new
 * version of the photo; the original stays under its earlier versions.
 */

export interface Edit {
  /** Quarter turns clockwise. */
  rot: 0 | 90 | 180 | 270;
  /** Straighten, degrees (-45…45), clockwise. */
  angle: number;
  /** Crop, as fractions of the turned and straightened picture. */
  crop: { x: number; y: number; w: number; h: number };
  /** -100…100; 0 leaves it as it is. */
  light: number;
  contrast: number;
  color: number;
}

export const NO_EDIT: Edit = { rot: 0, angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, light: 0, contrast: 0, color: 0 };

export const isEdited = (e: Edit) =>
  e.rot !== 0 || Math.abs(e.angle) > 0.01 || e.light !== 0 || e.contrast !== 0 || e.color !== 0 ||
  e.crop.x > 0.0005 || e.crop.y > 0.0005 || e.crop.w < 0.999 || e.crop.h < 0.999;

/** The picture's size after quarter turns. */
export const frameOf = (w: number, h: number, rot: number) => (rot === 90 || rot === 270 ? { w: h, h: w } : { w, h });

/** How much a picture turned by `deg` must grow to fill its own frame (no empty corners). */
export function straightenZoom(w: number, h: number, deg: number) {
  const a = Math.abs((deg * Math.PI) / 180);
  const c = Math.cos(a), s = Math.sin(a);
  return Math.max(c + (h / w) * s, c + (w / h) * s);
}

/** Largest canvas most browsers will make (iOS draws nothing past about 16.7 million pixels). */
const MAX_PIXELS = 16_000_000;
const MAX_SIDE = 8192;

/**
 * Draw `img` with the edit. `scale` shrinks the result (preview); `full` skips the crop (the
 * editor shows the whole picture with the crop box over it).
 */
export function renderEdit(img: CanvasImageSource & { width: number; height: number }, e: Edit, opts: { maxSide?: number; full?: boolean } = {}): HTMLCanvasElement {
  const iw = (img as HTMLImageElement).naturalWidth || img.width;
  const ih = (img as HTMLImageElement).naturalHeight || img.height;
  const fr = frameOf(iw, ih, e.rot);
  const crop = opts.full ? { x: 0, y: 0, w: 1, h: 1 } : e.crop;
  let ow = fr.w * crop.w, oh = fr.h * crop.h;
  let k = 1;
  const limit = Math.min(opts.maxSide || MAX_SIDE, MAX_SIDE);
  if (Math.max(ow, oh) > limit) k = limit / Math.max(ow, oh);
  if (ow * oh * k * k > MAX_PIXELS) k = Math.sqrt(MAX_PIXELS / (ow * oh));
  ow = Math.max(1, Math.round(ow * k));
  oh = Math.max(1, Math.round(oh * k));
  const cv = document.createElement("canvas");
  cv.width = ow;
  cv.height = oh;
  const g = cv.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  // Frame coordinates (scaled by k), moved so the crop's corner is at 0,0.
  g.translate(-crop.x * fr.w * k, -crop.y * fr.h * k);
  g.translate((fr.w * k) / 2, (fr.h * k) / 2);
  g.rotate(((e.rot + e.angle) * Math.PI) / 180);
  const z = straightenZoom(fr.w, fr.h, e.angle) * k;
  g.scale(z, z);
  g.drawImage(img, -iw / 2, -ih / 2, iw, ih);
  g.setTransform(1, 0, 0, 1, 0, 0);
  if (e.light || e.contrast || e.color) tone(g, ow, oh, e);
  return cv;
}

/** Light, contrast and colour, pixel by pixel (the same in every browser). */
function tone(g: CanvasRenderingContext2D, w: number, h: number, e: Edit) {
  const d = g.getImageData(0, 0, w, h);
  const p = d.data;
  // Light lifts or lowers the middle tones more than the ends (a gamma curve), so whites don't
  // clip at once; contrast pivots on mid grey; colour mixes towards or away from grey.
  const gamma = Math.pow(2, -e.light / 100);
  const c = e.contrast >= 0 ? 1 + e.contrast / 50 : 1 + e.contrast / 100;
  const sat = 1 + e.color / 100;
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = (Math.pow(i / 255, gamma) * 255 - 128) * c + 128;
  for (let i = 0; i < p.length; i += 4) {
    let r = lut[p[i]], gg = lut[p[i + 1]], b = lut[p[i + 2]];
    if (sat !== 1) {
      const y = 0.299 * r + 0.587 * gg + 0.114 * b;
      r = y + (r - y) * sat;
      gg = y + (gg - y) * sat;
      b = y + (b - y) * sat;
    }
    p[i] = r;
    p[i + 1] = gg;
    p[i + 2] = b;
  }
  g.putImageData(d, 0, 0);
}

/** What the saved copy is called and stored as: PNGs stay PNG, everything else becomes JPEG. */
export function outputOf(name: string): { name: string; mime: string } {
  const m = /^(.*?)(\.[^.]+)?$/.exec(name)!;
  const ext = (m[2] || "").toLowerCase();
  if (ext === ".png") return { name, mime: "image/png" };
  if (ext === ".jpg" || ext === ".jpeg") return { name, mime: "image/jpeg" };
  return { name: `${m[1]}.jpg`, mime: "image/jpeg" };
}

export function canvasBlob(cv: HTMLCanvasElement, mime: string): Promise<Blob> {
  return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't make the edited photo."))), mime, 0.92));
}

/** A crop box of this width:height ratio (in pixels), as big as fits, centred. */
export function cropFor(ratio: number | null, fw: number, fh: number): Edit["crop"] {
  if (!ratio) return { x: 0, y: 0, w: 1, h: 1 };
  let w = 1, h = (fw / ratio) / fh;
  if (h > 1) {
    h = 1;
    w = (fh * ratio) / fw;
  }
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}
