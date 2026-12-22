import { clean, findPage, FULL, makePdf, paper, sizeOf, straighten, turned, valid, type Pixels, type Quad } from "../src/core/scan";

let failed = 0;
const ok = (c: boolean, m: string, got?: unknown) => { console.log(`${c ? "ok  " : "FAIL"} ${m}${c ? "" : ` (got ${JSON.stringify(got)})`}`); if (!c) failed++; };
const inside = (q: Quad, x: number, y: number) => q.every(([ax, ay], i) => { const [bx, by] = q[(i + 1) % 4]; return (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= 0; });
const make = (w: number, h: number, f: (x: number, y: number) => number | [number, number, number]): Pixels => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = f(x / (w - 1), y / (h - 1)); const c = typeof v === "number" ? [v, v, v] : v; data.set([...c, 255], (y * w + x) * 4); }
  return { data, width: w, height: h };
};
const at = (p: Pixels, x: number, y: number) => p.data[(Math.round(y * (p.height - 1)) * p.width + Math.round(x * (p.width - 1))) * 4];

const page: Quad = [[0.2, 0.12], [0.82, 0.2], [0.76, 0.9], [0.12, 0.8]];
// A sheet with lines of print on a dark, grainy table, darker on one side.
const photo = make(300, 400, (x, y) => {
  const grain = ((x * 9973 + y * 7919) % 1) * 14;
  if (!inside(page, x, y)) return 60 + grain;
  const print = y > 0.3 && y < 0.75 && x > 0.3 && x < 0.65 && Math.floor(y * 60) % 3 === 0;
  return (print ? 40 : 225 - x * 60) + grain;
});
const q = findPage(photo);
ok(!!q && q.every((p, i) => Math.hypot(p[0] - page[i][0], p[1] - page[i][1]) < 0.025), "finds a tilted sheet", q);
ok(findPage(make(200, 200, () => 200)) === null, "nothing to find on a plain picture");
ok(findPage(make(200, 200, (x, y) => (Math.hypot(x - 0.5, y - 0.5) < 0.4 ? 220 : 30))) === null, "a round plate isn't a page");
ok(valid(page) && valid(FULL) && !valid([[0, 0], [1, 1], [1, 0], [0, 1]]), "crossed corners aren't allowed");

// Straightening: a picture seen at an angle comes back square.
const corners = straighten(make(200, 200, (x, y) => (inside(page, x, y) ? 255 : 0)), page, 60, 80);
ok([[0.05, 0.05], [0.95, 0.05], [0.95, 0.95], [0.05, 0.95]].every(([x, y]) => at(corners, x, y) === 255), "the page fills the result");
const same = straighten(photo, FULL, 300, 400);
ok(same.data.every((v, i) => Math.abs(v - photo.data[i]) <= 1), "the whole picture stays as it was");
const s = sizeOf([[0, 0], [0.5, 0], [0.5, 1], [0, 1]], 4000, 3000);
ok(s.width === 1600 && s.height === 2400, "keeps the shape, at most 2400 pixels", s);

const flat = straighten(photo, page, 300, 400);
for (const look of ["color", "gray", "bw"] as const) {
  const c = clean(flat, look);
  ok(at(c, 0.05, 0.05) > 245 && at(c, 0.95, 0.95) > 245 && at(c, 0.95, 0.05) > 245, `${look}: white paper from corner to corner`, [at(c, 0.05, 0.05), at(c, 0.95, 0.95), at(c, 0.95, 0.05)]);
  let dark = 0;
  for (let i = 0; i < c.data.length; i += 4) if (c.data[i] < 90) dark++;
  ok(dark > 4000 && dark < 30000, `${look}: the print is still there`, dark);
}
ok(clean(flat, "photo") === flat, "as photographed: untouched");
const red = clean(make(100, 100, (x) => (x > 0.4 && x < 0.6 ? [200, 30, 30] : [210, 200, 180])), "color");
ok(red.data[(50 * 100 + 50) * 4] > 150 && red.data[(50 * 100 + 50) * 4 + 1] < 60, "a red stamp stays red");

ok(turned(turned(turned(turned(page)))).every((c, i) => Math.hypot(c[0] - page[i][0], c[1] - page[i][1]) < 1e-9) && valid(turned(page)), "corners turn with the picture");
ok(JSON.stringify([paper(1000, 1414), paper(1414, 1000), paper(1700, 2200)]) === JSON.stringify([[595.28, 841.89], [841.89, 595.28], [612, 792]]), "A4 and Letter");

const jpg = (n: number) => new Uint8Array([0xff, 0xd8, ...new Array(n).fill(7), 0xff, 0xd9]);
const pdf = new Uint8Array(await makePdf([{ jpeg: jpg(300), width: 100, height: 141 }, { jpeg: jpg(50), width: 141, height: 100 }], "Scan é (1)").arrayBuffer());
const text = Array.from(pdf, (c) => String.fromCharCode(c)).join("");
const refs = [...text.slice(text.lastIndexOf("xref\n0")).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => +m[1]);
ok(refs.length === 9 && refs.every((o, i) => text.startsWith(`${i + 1} 0 obj`, o)) && +/startxref\n(\d+)/.exec(text)![1] === text.lastIndexOf("xref\n0"), "PDF: every part is where its list says", refs);
// @ts-ignore (no types; run in this thread)
(globalThis as any).pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");
const doc = await pdfjs.getDocument({ data: pdf, verbosity: 0 }).promise;
const [one, two] = [await doc.getPage(1), await doc.getPage(2)].map((p) => p.view.map(Math.round).join());
ok(doc.numPages === 2 && one === "0,0,595,842" && two === "0,0,842,595" && (await doc.getMetadata()).info.Title === "Scan é (1)", "PDF: opens, with its pages and name", [doc.numPages, one, two]);
process.exit(failed ? 1 : 0);
