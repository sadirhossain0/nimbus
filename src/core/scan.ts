/**
 * Document scanner: finds the sheet of paper in a photo, straightens it, cleans it up, and puts the
 * pages in a PDF. All on this device. The picture work runs on plain pixels, see tests/scan.test.ts.
 */

export type Pt = [x: number, y: number];
/** Corners, as fractions of the picture: top left, top right, bottom right, bottom left. */
export type Quad = [Pt, Pt, Pt, Pt];
export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}
export type Look = "color" | "gray" | "bw" | "photo";

export const FULL: Quad = [[0, 0], [1, 0], [1, 1], [0, 1]];

/** Brightness that best splits the picture in dark and light (Otsu). */
export function split(gray: Uint8Array): number {
  const hist = new Array(256).fill(0);
  for (const g of gray) hist[g]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let n = 0, s = 0, best = 0, at = 128;
  for (let i = 0; i < 256; i++) {
    n += hist[i];
    s += i * hist[i];
    if (!n || n === gray.length) continue;
    const d = s / n - (sum - s) / (gray.length - n);
    const v = n * (gray.length - n) * d * d;
    if (v > best) [best, at] = [v, i];
  }
  return at;
}

const grayOf = ({ data, width, height }: Pixels) => {
  const g = new Uint8Array(width * height);
  for (let i = 0; i < g.length; i++) g[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
  return g;
};
const area = (q: Pt[]) => Math.abs(q.reduce((s, [x, y], i) => { const [a, b] = q[(i + 1) % q.length]; return s + x * b - a * y; }, 0)) / 2;

/** Where the paper is, in a small copy of the photo (about 400 pixels): the biggest light shape, if
 *  it has four sides. Null when that isn't clear, and the corners are then set by hand. */
export function findPage(p: Pixels): Quad | null {
  const { width: w, height: h } = p;
  const g = grayOf(p);
  // A light blur, so print and grain don't break the sheet up.
  const b = new Uint8Array(g.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, y - 2); j <= Math.min(h - 1, y + 2); j++) for (let i = Math.max(0, x - 2); i <= Math.min(w - 1, x + 2); i++) { s += g[j * w + i]; n++; }
    b[y * w + x] = s / n;
  }
  const t = split(b);
  const seen = new Uint8Array(g.length);
  const stack = new Int32Array(g.length);
  let best: Quad | null = null, most = 0;
  for (let i = 0; i < b.length; i++) {
    if (seen[i] || b[i] <= t) continue;
    let top = 0, n = 0;
    stack[top++] = i;
    seen[i] = 1;
    // Its four corners: the points furthest along each diagonal.
    const c = [i, i, i, i], v = [Infinity, -Infinity, -Infinity, Infinity];
    const rowMin = new Int32Array(h).fill(w), rowMax = new Int32Array(h).fill(-1);
    while (top) {
      const k = stack[--top];
      const x = k % w, y = (k - x) / w;
      n++;
      if (x < rowMin[y]) rowMin[y] = x;
      if (x > rowMax[y]) rowMax[y] = x;
      if (x + y < v[0]) [v[0], c[0]] = [x + y, k];
      if (x - y > v[1]) [v[1], c[1]] = [x - y, k];
      if (x + y > v[2]) [v[2], c[2]] = [x + y, k];
      if (x - y < v[3]) [v[3], c[3]] = [x - y, k];
      if (x > 0 && !seen[k - 1] && b[k - 1] > t) (seen[k - 1] = 1), (stack[top++] = k - 1);
      if (x < w - 1 && !seen[k + 1] && b[k + 1] > t) (seen[k + 1] = 1), (stack[top++] = k + 1);
      if (y > 0 && !seen[k - w] && b[k - w] > t) (seen[k - w] = 1), (stack[top++] = k - w);
      if (y < h - 1 && !seen[k + w] && b[k + w] > t) (seen[k + w] = 1), (stack[top++] = k + w);
    }
    if (n <= most) continue;
    most = n;
    const q = c.map((k) => [(k % w) / (w - 1), Math.floor(k / w) / (h - 1)] as Pt) as Quad;
    // Filled in (pictures on the page leave holes), it has to be about the shape of its four corners.
    let filled = 0;
    for (let y = 0; y < h; y++) if (rowMax[y] >= 0) filled += rowMax[y] - rowMin[y] + 1;
    const a = area(q) * w * h;
    best = a > 0.15 * w * h && a < 0.985 * w * h && filled / a > 0.88 && filled / a < 1.12 ? q : null;
  }
  return best;
}

/** Whether the corners still make a proper shape (not crossed or folded in). */
export function valid(q: Quad) {
  const side = q.map((a, i) => { const b = q[(i + 1) % 4], c = q[(i + 2) % 4]; return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]); });
  return side.every((s) => s > 0) && area(q) > 0.01;
}

/** Size of the straightened page in pixels. */
export function sizeOf(q: Quad, w: number, h: number, max = 2400) {
  const d = (a: Pt, b: Pt) => Math.hypot((a[0] - b[0]) * w, (a[1] - b[1]) * h);
  const pw = Math.max(d(q[0], q[1]), d(q[3], q[2])), ph = Math.max(d(q[0], q[3]), d(q[1], q[2]));
  const s = Math.min(1, max / Math.max(pw, ph));
  return { width: Math.max(1, Math.round(pw * s)), height: Math.max(1, Math.round(ph * s)) };
}

/** The part of the picture between the corners, straightened. */
export function straighten(src: Pixels, q: Quad, width: number, height: number): Pixels {
  const [p0, p1, p2, p3] = q.map(([x, y]) => [x * (src.width - 1), y * (src.height - 1)]);
  // Perspective: from the unit square to the four corners.
  const dx1 = p1[0] - p2[0], dx2 = p3[0] - p2[0], sx = p0[0] - p1[0] + p2[0] - p3[0];
  const dy1 = p1[1] - p2[1], dy2 = p3[1] - p2[1], sy = p0[1] - p1[1] + p2[1] - p3[1];
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den;
  const a = p1[0] - p0[0] + g * p1[0], b = p3[0] - p0[0] + h * p3[0], c = p0[0];
  const d = p1[1] - p0[1] + g * p1[1], e = p3[1] - p0[1] + h * p3[1], f = p0[1];
  const out = new Uint8ClampedArray(width * height * 4);
  const s = src.data, W = src.width, H = src.height;
  let o = 0;
  for (let y = 0; y < height; y++) {
    const v = height > 1 ? y / (height - 1) : 0;
    for (let x = 0; x < width; x++) {
      const u = width > 1 ? x / (width - 1) : 0;
      const z = g * u + h * v + 1;
      const X = Math.min(W - 1, Math.max(0, (a * u + b * v + c) / z)), Y = Math.min(H - 1, Math.max(0, (d * u + e * v + f) / z));
      const x0 = X | 0, y0 = Y | 0, x1 = x0 < W - 1 ? x0 + 1 : x0, y1 = y0 < H - 1 ? y0 + 1 : y0;
      const fx = X - x0, fy = Y - y0;
      const i = (y0 * W + x0) * 4, j = (y0 * W + x1) * 4, k = (y1 * W + x0) * 4, l = (y1 * W + x1) * 4;
      for (let n = 0; n < 3; n++) out[o++] = (s[i + n] * (1 - fx) + s[j + n] * fx) * (1 - fy) + (s[k + n] * (1 - fx) + s[l + n] * fx) * fy;
      out[o++] = 255;
    }
  }
  return { data: out, width, height };
}

/** Cleans a page up: shadows go and the paper turns white. "photo" leaves it as it is. */
export function clean(p: Pixels, look: Look): Pixels {
  if (look === "photo") return p;
  const { width: w, height: h } = p;
  const g = grayOf(p);
  // The paper's own brightness across the page: the light end of each tile, smoothed.
  const n = Math.max(8, Math.round(Math.max(w, h) / 40));
  const tw = Math.ceil(w / n), th = Math.ceil(h / n);
  let tile = new Float32Array(tw * th);
  for (let ty = 0; ty < th; ty++) for (let tx = 0; tx < tw; tx++) {
    const hist = new Uint16Array(256);
    let c = 0;
    for (let y = ty * n; y < Math.min(h, (ty + 1) * n); y += 2) for (let x = tx * n; x < Math.min(w, (tx + 1) * n); x += 2) { hist[g[y * w + x]]++; c++; }
    let i = 255, s = 0;
    while (i > 0 && (s += hist[i]) < c * 0.15) i--;
    tile[ty * tw + tx] = i;
  }
  const around = (from: Float32Array, r: number, f: (v: number[]) => number) => {
    const out = new Float32Array(from.length);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const v: number[] = [];
      for (let j = Math.max(0, y - r); j <= Math.min(th - 1, y + r); j++) for (let i = Math.max(0, x - r); i <= Math.min(tw - 1, x + r); i++) v.push(from[j * tw + i]);
      out[y * tw + x] = f(v);
    }
    return out;
  };
  // (Tiles inside a dark picture or thick print take the paper around them.)
  tile = around(tile, 2, (v) => v.sort((a, b) => a - b)[Math.floor(v.length * 0.8)]);
  tile = around(tile, 1, (v) => v.reduce((a, b) => a + b, 0) / v.length);
  const out = new Uint8ClampedArray(p.data.length);
  for (let y = 0; y < h; y++) {
    const ty = Math.min(th - 1, Math.max(0, y / n - 0.5)), y0 = ty | 0, y1 = Math.min(th - 1, y0 + 1), fy = ty - y0;
    for (let x = 0; x < w; x++) {
      const tx = Math.min(tw - 1, Math.max(0, x / n - 0.5)), x0 = tx | 0, x1 = Math.min(tw - 1, x0 + 1), fx = tx - x0;
      const paper = Math.max(40, (tile[y0 * tw + x0] * (1 - fx) + tile[y0 * tw + x1] * fx) * (1 - fy) + (tile[y1 * tw + x0] * (1 - fx) + tile[y1 * tw + x1] * fx) * fy);
      const i = (y * w + x) * 4;
      if (look === "color") for (let k = 0; k < 3; k++) out[i + k] = tone(p.data[i + k] / paper);
      else {
        const v = g[y * w + x] / paper;
        out[i] = out[i + 1] = out[i + 2] = look === "gray" ? tone(v) : (v - 0.6) * 1000 + 128;
      }
      out[i + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}
/** 0…1 of the paper's brightness → a darker print on a white page. */
const tone = (v: number) => (v >= 0.93 ? 255 : v <= 0.12 ? 0 : 255 * Math.pow((v - 0.12) / 0.81, 1.15));

/** Turned a quarter clockwise. */
export const turned = (q: Quad): Quad => [q[3], q[0], q[1], q[2]].map(([x, y]) => [1 - y, x]) as Quad;

// ---- PDF ----

export interface PageImage {
  jpeg: Uint8Array;
  width: number;
  height: number;
}
/** Paper size in points: A4 or Letter when the shape is close to one, else as long as A4. */
export function paper(w: number, h: number): [number, number] {
  const long = Math.max(w, h), short = Math.min(w, h), r = long / short;
  const [s, l] = Math.abs(r - 1.4142) < 0.06 ? [595.28, 841.89] : Math.abs(r - 1.2941) < 0.05 ? [612, 792] : [841.89 / r, 841.89];
  return w > h ? [l, s] : [s, l];
}

/** A PDF with one JPEG per page. */
export function makePdf(pages: PageImage[], title: string, now = new Date()): Blob {
  const parts: (string | Uint8Array)[] = [];
  const at: number[] = [];
  let size = 0;
  const put = (x: string | Uint8Array) => { parts.push(x); size += x.length; };
  const obj = (n: number, body: string, data?: string | Uint8Array) => {
    at[n] = size;
    put(`${n} 0 obj\n${body}\n`);
    if (data) { put("stream\n"); put(data); put("\nendstream\n"); }
    put("endobj\n");
  };
  put("%PDF-1.4\n%\x80\x81\x82\x83\n");
  const kids = pages.map((_, i) => 4 + i * 3);
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] >>`);
  const hex = [...title].flatMap((c) => c.split("")).map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const z = (n: number) => String(n).padStart(2, "0");
  obj(3, `<< /Title <feff${hex}> /Producer (Nimbus) /CreationDate (D:${now.getUTCFullYear()}${z(now.getUTCMonth() + 1)}${z(now.getUTCDate())}${z(now.getUTCHours())}${z(now.getUTCMinutes())}${z(now.getUTCSeconds())}Z) >>`);
  pages.forEach((p, i) => {
    const k = kids[i];
    const [w, h] = paper(p.width, p.height).map((v) => v.toFixed(2));
    const draw = `q ${w} 0 0 ${h} 0 0 cm /I Do Q`;
    obj(k, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /I ${k + 1} 0 R >> >> /Contents ${k + 2} 0 R >>`);
    obj(k + 1, `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
    obj(k + 2, `<< /Length ${draw.length} >>`, draw);
  });
  const xref = size;
  put(`xref\n0 ${at.length}\n0000000000 65535 f \n${at.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${at.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  // (Every character above is one byte, the ones over 127 included.)
  return new Blob(parts.map((x) => (typeof x === "string" ? Uint8Array.from(x, (c) => c.charCodeAt(0)) : x)) as BlobPart[], { type: "application/pdf" });
}
