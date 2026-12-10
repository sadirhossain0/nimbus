// The maths behind "people in photos", kept free of browser APIs so it can be tested on its own.
// 1. YuNet finds faces and 5 points on each (eyes, nose, mouth corners).
// 2. Each face is turned and scaled so those points land where SFace expects them (112×112).
// 3. SFace turns the face into 128 numbers; the same person gives close numbers.
// 4. Faces are grouped: a face joins the group it's closest to, if it's close enough.

/** YuNet's fixed input size. */
export const DET_SIZE = 640;
export const REC_SIZE = 112;

export type RawFace = { x: number; y: number; w: number; h: number; score: number; pts: [number, number][] };

/** Read YuNet's outputs (for an image letterboxed into 640×640 at scale `k`) into faces in image pixels. */
export function decodeYunet(out: Record<string, { data: ArrayLike<number> }>, k: number, minScore = 0.6, nms = 0.3): RawFace[] {
  const faces: RawFace[] = [];
  for (const s of [8, 16, 32]) {
    const cols = DET_SIZE / s;
    const cls = out[`cls_${s}`].data, obj = out[`obj_${s}`].data, bb = out[`bbox_${s}`].data, kp = out[`kps_${s}`].data;
    const n = cls.length;
    for (let i = 0; i < n; i++) {
      const score = Math.sqrt(clamp01(cls[i]) * clamp01(obj[i]));
      if (score < minScore) continue;
      const r = Math.floor(i / cols), c = i % cols;
      const cx = (c + bb[i * 4]) * s, cy = (r + bb[i * 4 + 1]) * s;
      const w = Math.exp(bb[i * 4 + 2]) * s, h = Math.exp(bb[i * 4 + 3]) * s;
      const pts: [number, number][] = [];
      for (let p = 0; p < 5; p++) pts.push([((kp[i * 10 + p * 2] + c) * s) / k, ((kp[i * 10 + p * 2 + 1] + r) * s) / k]);
      faces.push({ x: (cx - w / 2) / k, y: (cy - h / 2) / k, w: w / k, h: h / k, score, pts });
    }
  }
  faces.sort((a, b) => b.score - a.score);
  const keep: RawFace[] = [];
  for (const f of faces) if (keep.every((g) => iou(f, g) < nms)) keep.push(f);
  return keep;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

function iou(a: RawFace, b: RawFace) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return i / (a.w * a.h + b.w * b.h - i + 1e-9);
}

/** Where SFace (like ArcFace) expects the eyes, nose and mouth corners in its 112×112 input. */
const TEMPLATE: [number, number][] = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

/** The turn + scale + shift that best moves `src` points onto the template: [a, b, c, d, e, f] as in canvas setTransform. */
export function alignMatrix(src: [number, number][]): [number, number, number, number, number, number] {
  const n = src.length;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) (sx += src[i][0]), (sy += src[i][1]), (dx += TEMPLATE[i][0]), (dy += TEMPLATE[i][1]);
  (sx /= n), (sy /= n), (dx /= n), (dy /= n);
  let a = 0, b = 0, norm = 0;
  for (let i = 0; i < n; i++) {
    const px = src[i][0] - sx, py = src[i][1] - sy, qx = TEMPLATE[i][0] - dx, qy = TEMPLATE[i][1] - dy;
    a += px * qx + py * qy;
    b += px * qy - py * qx;
    norm += px * px + py * py;
  }
  const ca = a / (norm || 1), sb = b / (norm || 1);
  // x' = ca*x - sb*y + tx ; y' = sb*x + ca*y + ty
  const tx = dx - (ca * sx - sb * sy), ty = dy - (sb * sx + ca * sy);
  return [ca, sb, -sb, ca, tx, ty];
}

/** RGBA pixels (112×112) to SFace's input: RGB planes, 0–255. */
export function toRecInput(rgba: Uint8ClampedArray): Float32Array {
  const n = REC_SIZE * REC_SIZE;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = rgba[i * 4];
    out[n + i] = rgba[i * 4 + 1];
    out[2 * n + i] = rgba[i * 4 + 2];
  }
  return out;
}

/** RGBA pixels (640×640) to YuNet's input: BGR planes, 0–255. */
export function toDetInput(rgba: Uint8ClampedArray): Float32Array {
  const n = DET_SIZE * DET_SIZE;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = rgba[i * 4 + 2];
    out[n + i] = rgba[i * 4 + 1];
    out[2 * n + i] = rgba[i * 4];
  }
  return out;
}

export function unit(v: ArrayLike<number>): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** 128 numbers kept as small whole numbers (a quarter of the space); `s` turns them back. */
export type QVec = { q: Int8Array; s: number };
export function quantize(v: Float32Array): QVec {
  let m = 0;
  for (let i = 0; i < v.length; i++) m = Math.max(m, Math.abs(v[i]));
  const s = 127 / (m || 1);
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.round(v[i] * s);
  return { q, s };
}

// ---- grouping ----

/** A face to group. `size` is the face's width in pixels of the picture it was found in. */
export type GFace = { id: string; v: QVec; size: number; score: number };
/** Someone the user has named: faces they confirmed, and faces they said aren't them. */
export type Named = { pid: string; yes: string[]; no: string[] };
export type Group = { pid: string; named: boolean; faces: string[] };

/** A face joins the closest group if it's at least this close to the group's average face. */
export const JOIN = 0.5;
/** Two groups whose average faces are this close are the same person. */
export const MERGE = 0.6;
/** Smaller faces can join a group but don't start one (too blurry to be sure of). */
export const MIN_SEED = 28;

function deq(v: QVec): Float32Array {
  const out = new Float32Array(v.q.length);
  for (let i = 0; i < out.length; i++) out[i] = v.q[i] / v.s;
  return out;
}

const dot = (a: Float32Array, b: Float32Array) => {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
};

type G = { pid: string; named: boolean; sum: Float32Array; c: Float32Array; faces: string[]; no: Set<string> };

function refresh(g: G) {
  g.c = unit(g.sum);
}

/** Group faces into people. Named people keep their name; new groups get the id of their clearest face. */
export function groupFaces(faces: GFace[], named: Named[], join = JOIN, merge = MERGE): Group[] {
  const vec = new Map<string, Float32Array>();
  for (const f of faces) vec.set(f.id, deq(f.v));
  const owner = new Map<string, G>();
  const groups: G[] = [];
  for (const p of named) {
    const g: G = { pid: p.pid, named: true, sum: new Float32Array(128), c: new Float32Array(128), faces: [], no: new Set(p.no) };
    for (const id of p.yes) {
      const v = vec.get(id);
      if (!v || owner.has(id)) continue;
      for (let i = 0; i < 128; i++) g.sum[i] += v[i];
      g.faces.push(id);
      owner.set(id, g);
    }
    refresh(g);
    groups.push(g);
  }
  // clearest faces first: they make better group averages
  const order = faces.filter((f) => !owner.has(f.id)).sort((a, b) => b.size * b.score - a.size * a.score);
  for (const f of order) {
    const v = vec.get(f.id)!;
    let best: G | null = null;
    let bs = join;
    for (const g of groups) {
      if (!g.faces.length || g.no.has(f.id)) continue;
      const s = dot(v, g.c);
      if (s >= bs) (bs = s), (best = g);
    }
    if (!best) {
      if (f.size < MIN_SEED) continue;
      best = { pid: f.id, named: false, sum: new Float32Array(128), c: new Float32Array(128), faces: [], no: new Set() };
      groups.push(best);
    }
    for (let i = 0; i < 128; i++) best.sum[i] += v[i];
    best.faces.push(f.id);
    refresh(best);
  }
  // join groups that turned out to be the same person (never two named people: that's the user's call)
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < groups.length && !changed; i++) {
      for (let j = i + 1; j < groups.length && !changed; j++) {
        const a = groups[i], b = groups[j];
        if (!a.faces.length || !b.faces.length || (a.named && b.named)) continue;
        if (dot(a.c, b.c) < merge) continue;
        const [keep, gone] = b.named || (!a.named && b.faces.length > a.faces.length) ? [b, a] : [a, b];
        const moving = gone.faces.filter((id) => !keep.no.has(id));
        if (!moving.length) continue;
        for (const id of moving) {
          const v = vec.get(id)!;
          for (let k = 0; k < 128; k++) keep.sum[k] += v[k];
          keep.faces.push(id);
        }
        gone.faces = gone.faces.filter((id) => keep.no.has(id));
        gone.sum = new Float32Array(128);
        for (const id of gone.faces) {
          const v = vec.get(id)!;
          for (let k = 0; k < 128; k++) gone.sum[k] += v[k];
        }
        refresh(keep);
        refresh(gone);
        changed = true;
      }
    }
  }
  return groups.filter((g) => g.faces.length || g.named).map((g) => ({ pid: g.pid, named: g.named, faces: g.faces }));
}
