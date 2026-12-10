// People in photos: finds faces and describes each one with 128 numbers, on this device, in a background worker.
// Also does the grouping, so a big library doesn't make the app stutter.
import * as ort from "onnxruntime-web";
import { DET_SIZE, REC_SIZE, alignMatrix, decodeYunet, groupFaces, toDetInput, toRecInput, unit, type GFace, type Named } from "./faceMath";

let det: ort.InferenceSession | null = null;
let rec: ort.InferenceSession | null = null;

async function init(o: { mjs: string; wasm: ArrayBuffer; det: ArrayBuffer; rec: ArrayBuffer }) {
  if (det && rec) return;
  ort.env.wasm.wasmPaths = { mjs: o.mjs } as any;
  ort.env.wasm.wasmBinary = o.wasm;
  ort.env.wasm.numThreads = 1; // no SharedArrayBuffer needed; the app keeps working while it runs
  ort.env.wasm.proxy = false;
  ort.env.logLevel = "error"; // the models' harmless "initializer in graph inputs" notes aren't for the user's console
  const opts: ort.InferenceSession.SessionOptions = { executionProviders: ["wasm"], graphOptimizationLevel: "all", logSeverityLevel: 3 };
  det = await ort.InferenceSession.create(new Uint8Array(o.det), opts);
  rec = await ort.InferenceSession.create(new Uint8Array(o.rec), opts);
}

/** Faces in a picture: where (as parts of the picture, 0–1), how sure, how big (pixels), and their 128 numbers. */
async function faces(blob: Blob) {
  const bmp = await createImageBitmap(blob);
  const W = bmp.width, H = bmp.height;
  try {
    const k = DET_SIZE / Math.max(W, H);
    const c = new OffscreenCanvas(DET_SIZE, DET_SIZE);
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.fillStyle = "#000";
    g.fillRect(0, 0, DET_SIZE, DET_SIZE);
    g.drawImage(bmp, 0, 0, Math.round(W * k), Math.round(H * k));
    const input = new ort.Tensor("float32", toDetInput(g.getImageData(0, 0, DET_SIZE, DET_SIZE).data), [1, 3, DET_SIZE, DET_SIZE]);
    const out = await det!.run({ input });
    const found = decodeYunet(out as any, k);
    const r = new OffscreenCanvas(REC_SIZE, REC_SIZE);
    const rg = r.getContext("2d", { willReadFrequently: true })!;
    const res: { b: [number, number, number, number]; score: number; size: number; v: Float32Array }[] = [];
    for (const f of found.slice(0, 20)) {
      if (f.w < 16) continue;
      rg.setTransform(1, 0, 0, 1, 0, 0);
      rg.fillStyle = "#000";
      rg.fillRect(0, 0, REC_SIZE, REC_SIZE);
      rg.setTransform(...alignMatrix(f.pts));
      rg.drawImage(bmp, 0, 0);
      const px = rg.getImageData(0, 0, REC_SIZE, REC_SIZE).data;
      const o = await rec!.run({ data: new ort.Tensor("float32", toRecInput(px), [1, 3, REC_SIZE, REC_SIZE]) });
      const v = unit((Object.values(o)[0] as ort.Tensor).data as Float32Array);
      res.push({ b: [f.x / W, f.y / H, f.w / W, f.h / H], score: f.score, size: f.w, v });
    }
    return { w: W, h: H, faces: res };
  } finally {
    bmp.close();
  }
}

self.onmessage = async (e: MessageEvent) => {
  const { id, op } = e.data;
  try {
    let out: unknown;
    if (op === "init") await init(e.data);
    else if (op === "faces") {
      if (!det || !rec) throw new Error("not ready");
      out = await faces(e.data.blob);
    } else if (op === "group") out = groupFaces(e.data.faces as GFace[], e.data.named as Named[]);
    postMessage({ id, out });
  } catch (err: any) {
    postMessage({ id, error: String(err?.message || err) });
  }
};
