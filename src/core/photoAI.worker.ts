// Photo search by content: runs the CLIP model on this device, in a background worker.
// Pictures become 512 numbers ("embeddings"); so do search words. Close numbers mean "shows that".
import { AutoProcessor, AutoTokenizer, CLIPTextModelWithProjection, CLIPVisionModelWithProjection, RawImage, env } from "@huggingface/transformers";

let vision: any, processor: any, textModel: any, tokenizer: any;
let ready: Promise<void> | null = null;

function unit(data: Float32Array) {
  let n = 0;
  for (let i = 0; i < data.length; i++) n += data[i] * data[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] / n;
  return out;
}

async function init(o: { host: string; cache: boolean; model: string; revision: string; mjs: string; wasm: ArrayBuffer }) {
  env.allowLocalModels = false;
  env.remoteHost = o.host;
  env.useBrowserCache = o.cache;
  const wasm = env.backends.onnx.wasm!;
  wasm.wasmPaths = { mjs: o.mjs } as any;
  (wasm as any).wasmBinary = o.wasm;
  wasm.numThreads = 1; // no SharedArrayBuffer needed; the app keeps working while it runs
  wasm.proxy = false;
  const opts: any = {
    revision: o.revision,
    dtype: "q8",
    device: "wasm",
    progress_callback: (p: any) => {
      if (p.status === "progress" || p.status === "done") postMessage({ progress: { file: p.file, loaded: p.loaded, total: p.total, done: p.status === "done" } });
    },
  };
  [processor, tokenizer, vision, textModel] = await Promise.all([
    AutoProcessor.from_pretrained(o.model, opts),
    AutoTokenizer.from_pretrained(o.model, opts),
    CLIPVisionModelWithProjection.from_pretrained(o.model, opts),
    CLIPTextModelWithProjection.from_pretrained(o.model, opts),
  ]);
}

async function image(blob: Blob) {
  const img = await RawImage.fromBlob(blob);
  const { image_embeds } = await vision(await processor(img));
  return unit(image_embeds.data as Float32Array);
}

async function text(words: string) {
  const { text_embeds } = await textModel(tokenizer([words], { padding: true, truncation: true }));
  return unit(text_embeds.data as Float32Array);
}

self.onmessage = async (e: MessageEvent) => {
  const { id, op } = e.data;
  try {
    let out: unknown;
    if (op === "init") {
      ready ??= init(e.data);
      await ready.catch((err) => { ready = null; throw err; });
    } else {
      if (!ready) throw new Error("not ready");
      await ready;
      out = op === "image" ? await image(e.data.blob) : await text(e.data.text);
    }
    postMessage({ id, out });
  } catch (err: any) {
    postMessage({ id, error: String(err?.message || err) });
  }
};
