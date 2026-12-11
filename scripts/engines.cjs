// Puts the on-device engines inside the desktop and Android apps, so photo search, people in photos and
// reading text in photos work without downloading anything first:
//   - CLIP (photo search by content), MIT licence
//   - YuNet + SFace (people in photos), Apache-2.0 / MIT
//   - ONNX Runtime for WebAssembly (runs both), MIT
//   - Tesseract and its English + Bangla data (text in photos), Apache-2.0
// The web app keeps downloading them once, from the same pinned addresses.
//
// Usage: node scripts/engines.cjs <www folder>   (desktop/prepare.js and android/build-apk.sh run it)
// Every file is checked against its SHA-256 and kept in .engines/ so it is downloaded once per machine.
// The app finds them at engines/<path>, laid out like the sites they come from.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const CLIP = "Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/";
const FILES = [
  // [path inside engines/, where it comes from, sha256]
  ["hf/" + CLIP + "config.json", "https://huggingface.co/" + CLIP + "config.json", "493ef57ff783e42d1530c91b53469b7fdf8db8a9c1408e86998fcb7899a4f495"],
  ["hf/" + CLIP + "preprocessor_config.json", "https://huggingface.co/" + CLIP + "preprocessor_config.json", "6f638fb9401a6d6296feff533ee7efe657b787c49f954f82f5906b36ef2a1b1f"],
  ["hf/" + CLIP + "special_tokens_map.json", "https://huggingface.co/" + CLIP + "special_tokens_map.json", "c4864a9376a8401918425bed71fc14fc0e81f9b59ec45c1cf96cccb2df508eac"],
  ["hf/" + CLIP + "tokenizer.json", "https://huggingface.co/" + CLIP + "tokenizer.json", "f7f3b7af117d467b58374797691a6438d3e6b9e9cef800dfd5dced7f697a90cd"],
  ["hf/" + CLIP + "tokenizer_config.json", "https://huggingface.co/" + CLIP + "tokenizer_config.json", "60ba2912bc6344c94bc16bbdec27fa1209409167b6f2fdf3cfe9e65462ea3967"],
  ["hf/" + CLIP + "onnx/text_model_quantized.onnx", "https://huggingface.co/" + CLIP + "onnx/text_model_quantized.onnx", "73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a"],
  ["hf/" + CLIP + "onnx/vision_model_quantized.onnx", "https://huggingface.co/" + CLIP + "onnx/vision_model_quantized.onnx", "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299"],
];
const fromTs = (file, re) => {
  // The other pins live in the app's code; read them from there so they can't drift apart.
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "core", file), "utf8");
  const out = [];
  for (const m of src.matchAll(re)) out.push(m.groups);
  if (!out.length) throw new Error(`No pins found in ${file}`);
  return out;
};
for (const p of fromTs("people.ts", /path: "(?<path>[^"]+)",\s*sha: "(?<sha>[0-9a-f]{64})"/g)) {
  FILES.push(["hf/" + p.path, "https://huggingface.co/" + p.path, p.sha]);
}
for (const p of fromTs("textSearch.ts", /path: "(?<path>[^"]+)", sha: "(?<sha>[0-9a-f]{64})"/g)) {
  FILES.push(["npm/" + p.path, "https://cdn.jsdelivr.net/npm/" + p.path, p.sha]);
}
const ort = fromTs("ortRuntime.ts", /const RUNTIME = "(?<url>[^"]+)";\s*export const RUNTIME_SHA256 = "(?<sha>[0-9a-f]{64})"/g)[0];
FILES.push(["ort/" + path.basename(ort.url), ort.url, ort.sha]);

const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

async function main() {
  const dest = process.argv[2];
  if (!dest || !fs.existsSync(path.join(dest, "index.html"))) throw new Error("Usage: node scripts/engines.cjs <www folder with index.html>");
  const cache = path.join(__dirname, "..", ".engines");
  let total = 0;
  for (const [rel, url, want] of FILES) {
    const kept = path.join(cache, rel);
    if (!fs.existsSync(kept) || sha(kept) !== want) {
      console.log(`Downloading ${url}`);
      for (let i = 1; ; i++) {
        try {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          fs.mkdirSync(path.dirname(kept), { recursive: true });
          fs.writeFileSync(kept + ".part", Buffer.from(await res.arrayBuffer()));
          break;
        } catch (e) {
          if (i >= 4) throw new Error(`${url}: ${e.message}`);
          await new Promise((r) => setTimeout(r, 2000 * i));
        }
      }
      if (sha(kept + ".part") !== want) {
        fs.rmSync(kept + ".part");
        throw new Error(`Checksum mismatch for ${url}`);
      }
      fs.renameSync(kept + ".part", kept);
    }
    const out = path.join(dest, "engines", rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(kept, out);
    total += fs.statSync(out).size;
  }
  // The app looks for this to know the engines came with it.
  fs.writeFileSync(path.join(dest, "engines", "index.json"), JSON.stringify({ files: FILES.map((f) => f[0]) }));
  fs.writeFileSync(
    path.join(dest, "engines", "NOTICE.txt"),
    [
      "Engines included with Nimbus, used unmodified:",
      "- CLIP ViT-B/32 (OpenAI), ONNX build by Xenova: MIT licence. https://huggingface.co/Xenova/clip-vit-base-patch32",
      "- YuNet face detection (OpenCV Zoo): MIT licence. https://huggingface.co/opencv/face_detection_yunet",
      "- SFace face recognition (OpenCV Zoo): Apache-2.0. https://huggingface.co/opencv/face_recognition_sface",
      "- ONNX Runtime Web: MIT licence. https://github.com/microsoft/onnxruntime",
      "- Tesseract and tesseract.js-core, tessdata_best (eng, ben): Apache-2.0. https://github.com/naptha/tesseract.js",
      "",
    ].join("\n"),
  );
  console.log(`Engines inside the app: ${FILES.length} files, ${(total / 1e6).toFixed(0)} MB`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
