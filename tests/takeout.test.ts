import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js";
import { jsonsToRead, sidecars, sortOut, whenTaken, type Entry, type Sidecar } from "../src/core/takeout";

let failed = 0;
const eq = (a: unknown, b: unknown, m: string) => {
  const good = JSON.stringify(a) === JSON.stringify(b);
  console.log(`${good ? "ok  " : "FAIL"} ${m}${good ? "" : `\n     got  ${JSON.stringify(a)}\n     want ${JSON.stringify(b)}`}`);
  if (!good) failed++;
};
const sidecarFor = (name: string, jsons: string[]) => sidecars(jsons)(name);
const sm = ".supplemental-metadata";

eq(sidecarFor("a.jpg", ["b.jpg.json", `a.jpg${sm}.json`]), `a.jpg${sm}.json`, "today's name");
eq(sidecarFor("a.jpg", ["a.jpg.json"]), "a.jpg.json", "older name");
eq(sidecarFor("a.jpg", ["a.jpeg.json", "ab.jpg.json"]), "a.jpeg.json", "another ending only when there's nothing better");
const two = [`a.jpg${sm}.json`, `a.jpg${sm}(1).json`];
eq([sidecarFor("a.jpg", two), sidecarFor("a(1).jpg", two)], two, "a second one of the same name");
eq(sidecarFor("a(1).jpg", ["a(1).jpg.json", "a.jpg.json"]), "a(1).jpg.json", "a name that really has (1)");
eq([sidecarFor("a-edited.jpg", two), sidecarFor("a-bearbeitet(1).jpg", two)], two, "edited: the original's, in any language");
eq([sidecarFor("a.MP4", ["a.HEIC.json"]), sidecarFor("a(1).MP4", ["a.HEIC.json", "a.HEIC(1).json"])], ["a.HEIC.json", "a.HEIC(1).json"], "a live photo's video");
const long = "PXL_20230815_101112345.PORTRAIT.ORIGINAL.jpg";
eq(sidecarFor(long, [`${(long + sm).slice(0, 46)}.json`]), `${(long + sm).slice(0, 46)}.json`, "cut at 46 letters");
eq(sidecarFor("a.jpg", ["metadata.json"]), undefined, "none");
eq(sidecarFor("IMG_1.jpg", ["IMG_10.jpg.json"]), undefined, "IMG_1 isn't IMG_10");

const G = "Takeout/Google Photos/";
let crc = 1;
const e = (path: string, c = crc++): Entry => ({ path, size: 100, crc: c });
const taken = (d: string, more: Partial<Sidecar> = {}): Sidecar => ({ title: "x", photoTakenTime: { timestamp: String(Date.parse(d) / 1000) }, ...more });
const J = new Map<string, Sidecar>([
  [`${G}Photos from 2019/a.jpg.json`, taken("2019-05-01", { geoData: { latitude: 48.85837, longitude: 2.294481 }, favorited: true, description: " Tower " })],
  [`${G}Photos from 2019/t.jpg.json`, taken("2019-05-02", { trashed: true })],
  [`${G}Photos from 2020/b.jpg.json`, taken("2020-01-01", { geoData: { latitude: 0, longitude: 0 } })],
  [`${G}Paris/metadata.json`, { title: "Paris: 2019/May" }],
  [`${G}Paris/a.jpg.json`, taken("2019-05-01")],
  [`${G}Best/metadata.json`, { title: "Best" }],
  [`${G}Best/a.jpg.json`, taken("2019-05-01")],
  [`${G}Summer 2018/metadata.json`, { title: "Summer 2018" }],
  [`${G}Untitled(2)/b.jpg.json`, taken("2020-01-01")],
]);
const list = [...[...J.keys()].map((p) => e(p)),
  e(`${G}Photos from 2019/a.jpg`, 901), e(`${G}Paris/a.jpg`, 901), e(`${G}Best/a.jpg`, 901), e(`${G}Photos from 2019/t.jpg`), e(`${G}Photos from 2020/b.jpg`, 902), e(`${G}Untitled(2)/b.jpg`, 902),
  e(`${G}Summer 2018/c.jpg`), e("Takeout/Drive/scan.jpg"), e("Takeout/archive_browser.html")];
const r = sortOut(list, J);
eq(r.items.map((i) => [i.name, i.album, i.more, i.year, i.taken && new Date(i.taken).toISOString().slice(0, 10), i.gps, i.note, i.fav]), [
  ["c.jpg", "Summer 2018", [], "", null, null, null, null],
  ["a.jpg", "Best", ["Paris: 2019-May"], "2019", "2019-05-01", [48.85837, 2.29448], "Tower", true],
  ["b.jpg", null, [], "2020", "2020-01-01", null, null, null],
], "once each, in its album or year; other Google services left alone");
eq([r.trashed, r.albums], [1, ["Best", "Paris: 2019-May", "Summer 2018"]], "trash left out, albums listed");
eq(jsonsToRead(list).length, J.size, "every .json next to a picture is read");
const de = "Takeout/Google Fotos/";
const D = new Map([[`${de}Aufnahmen 2019/a.jpg.json`, taken("2019-05-01")], [`${de}Aufnahmen 2020/b.jpg.json`, taken("2020-05-01")]]);
eq(sortOut([...[...D.keys()].map((p) => e(p)), e(`${de}Aufnahmen 2019/a.jpg`), e(`${de}Aufnahmen 2020/b.jpg`)], D).items.map((i) => [i.album, i.year]), [[null, "2019"], [null, "2020"]], "year folders in a language it doesn't know");
const many: Entry[] = [], M = new Map<string, Sidecar>();
for (let i = 0; i < 40_000; i++) { const p = `${G}Photos from ${2010 + (i % 4)}/IMG_${i}.jpg`; many.push(e(p), e(`${p}${sm}.json`)); M.set(`${p}${sm}.json`, taken("2012-01-01")); }
const t0 = performance.now();
eq([sortOut(many, M).items.length, performance.now() - t0 < 5000], [40_000, true], "40,000 pictures, in seconds");
const H = 3600_000, T = Date.parse("2020-01-01T12:00:00Z");
eq([whenTaken(T, T + 9 * H), whenTaken(T, T + 90 * H), whenTaken(undefined, T), whenTaken(T, undefined)], [T + 9 * H, T, T, T], "camera's clock unless the date was changed in Google Photos");

// Reading real ZIPs, stored and packed, with a picture and its .json in different ones.
const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
(globalThis as any).localStorage ??= store();
const { readTakeout, entryFile, folderOf } = await import("../src/core/takeoutImport");
const zip = async (name: string, files: Record<string, string>, level: number) => {
  const w = new ZipWriter(new BlobWriter("application/zip"), { useWebWorkers: false });
  for (const [p, t] of Object.entries(files)) await w.add(p, new TextReader(t), { level });
  return new File([await w.close()], name);
};
const z1 = await zip("1.zip", { [`${G}Photos from 2019/a.jpg`]: "stored picture", [`${G}Photos from 2019/b.jpg.json`]: JSON.stringify(taken("2019-06-01")) }, 0);
const z2 = await zip("2.zip", { [`${G}Photos from 2019/b.jpg`]: "packed picture ".repeat(50), [`${G}Photos from 2019/a.jpg.json`]: JSON.stringify(taken("2019-05-01")) }, 6);
const got = await readTakeout([z1, z2]);
const out = [];
for (const i of got.items) { const f = await entryFile(i.entry, i.name, i.taken!); out.push([f.name, f.type, f.lastModified, (await f.text()).slice(0, 14), f.size === i.entry.size, folderOf(i)]); }
eq(out, [["a.jpg", "image/jpeg", Date.parse("2019-05-01"), "stored picture", true, "/Google Photos/2019"], ["b.jpg", "image/jpeg", Date.parse("2019-06-01"), "packed picture", true, "/Google Photos/2019"]], "pictures read from the ZIPs, dates across ZIPs");
const why = (p: Promise<unknown>) => p.then(() => "fine", (x) => String(x.message));
eq((await why(readTakeout([new File(["nope"], "x.zip")]))).startsWith("x.zip can't be opened: it isn't a complete ZIP"), true, "a broken ZIP is named");
eq((await why(readTakeout([await zip("y.zip", { "a.jpg": "1" }, 0)]))).startsWith("There are no Google Photos pictures"), true, "another ZIP");
process.exit(failed ? 1 : 0);
