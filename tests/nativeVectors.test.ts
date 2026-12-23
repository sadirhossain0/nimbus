// The native engine (native/core) must read and write exactly what this app does. The expected answers
// come from this app's code and are kept in native/core/tests/vectors; the engine's own tests check them.
// This test fails when the format here changes without the engine: run it again with UPDATE_VECTORS=1,
// then make the engine's tests pass.
// Run with: npm test
import { existsSync, readFileSync, writeFileSync } from "fs";
import { createRequire } from "module";
import { join } from "path";
import { assemble, buildCaption, categoryOf, extOf, guessMime, normPath, parentPath, parseCaption } from "../src/core/meta";
import type { RawItem } from "../src/core/types";
import { PIECE_PLAIN, b64, fileCipher, lockVaultKeys, newFileKey, newVault, openPiece, sealInner, sealPiece, tryUnlock, unb64, decryptMissing, innerOf } from "../src/core/vaultCrypto";

// Loaded by Node, not bundled: the Telegram library needs Node's own modules here.
const load = createRequire(join(process.cwd(), "package.json"));
const { AuthKey } = load("telegram/crypto/AuthKey");
const { StringSession } = load("telegram/sessions");

let failed = 0;
const ok = (c: unknown, m: string) => {
  if (c) console.log("ok  ", m);
  else { failed++; console.log("FAIL", m); }
};
const at = (f: string) => new URL(`../native/core/tests/vectors/${f}`, import.meta.url);
const update = !!process.env.UPDATE_VECTORS;

// ---- names, captions, files ----------------------------------------------------------------
let seed = 7;
const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 8) % n;
const pick = <T,>(a: T[]) => a[rnd(a.length)];
const some = <T,>(f: () => T) => (rnd(3) ? undefined : f());

const names = ["holiday.JPG", "a.tar.gz", "no extension", ".hidden", "x.y.z", "film.mkv", "x.verylongextension", "ünï.pdf", "日本.mp4", "trailing.", "a.b c", "emoji 😀.png", "part.001", ""];
const paths = ["/", "", "a/b", " /a / b/ ", "//x///y", "/Folder 10", "/Folder 2", "/日本/ü", "/\u0085x\ufeff/ y ", "/a\u00a0"];

const meta = (): any => JSON.parse(JSON.stringify({
  v: 1, p: normPath(pick(paths)), n: some(() => pick(names)), h: some(() => "ab".repeat(32)), f: some(() => 1), x: some(() => 1766000000000 + rnd(1e6)),
  tg: some(() => ["trip", "naïve 😀"].slice(0, rnd(3))), nt: some(() => pick(["", "line\nbreak \"quoted\" \\ / \u2028", "nimbus: inside a note", "x".repeat(700), "😀".repeat(340)])),
  ct: some(() => 1.5e12 + rnd(1e6)), gp: some(() => [51.5, -0.125]), ro: some(() => 90), vl: some(() => `L${rnd(4)}`), vo: some(() => 1 + rnd(5)),
  future: some(() => ({ kept: [1, 2.5, null, true] })),
}));

const metas: any[] = [
  { v: 1, k: "folder", p: "/Movies/2026" }, { v: 1, k: "links", p: "/" }, { v: 1, k: "profiles", p: "/", pr: [] }, { v: 1, k: "mylist", p: "/", pi: "a", ml: ["b"] },
  { v: 1, k: "vault", p: "/", s: "s", it: 310000, w: "w", r: "r" }, { v: 1, k: "share", p: "/", sd: { n: "Family" } }, { v: 1, k: "share", p: "/" },
  { v: 1, k: "about", p: "/", o: "Sam", n: "Films" }, { v: 1, k: "about", p: "/", n: "Films" },
  { v: 1, k: "prefs", p: "/", pf: { at: 1766412180000, dev: "Phone" } }, { v: 1, k: "prefs", p: "/", pf: { at: 951782399999 } }, { v: 1, k: "prefs", p: "/" },
  { v: 1, p: "/", vk: "key", e: "x" }, { v: 1, p: "/", vk: "key", g: "g", i: 1, c: 3, t: 9 }, { v: 1, p: "/a", g: "g", i: 0, c: 2, t: 9 }, { v: 1, p: "/a", nt: "y".repeat(990) },
  ...Array.from({ length: 80 }, meta),
];
const captions = metas.map((m, i) => ({ name: names[i % names.length], meta: m, nimbus: buildCaption(names[i % names.length], m) }));

const texts = [
  "", "hello", "nimbus:", "nimbus:{}", 'nimbus:{"v":2,"p":"/"}', 'nimbus:{"v":"1","p":"/"}', 'nimbus:{"v":1}', 'nimbus:{"v":1,"p":null}', 'nimbus:{"v":1,"p":5}', 'nimbus:{"v":1,"p":0}', 'nimbus:{"v":1.0,"p":"a//b "}',
  'nimbus:[1]', "nimbus:null", 'x\nnimbus:{"v":1,"p":"/"} \ufeff\n', 'nimbus:{"v":1,"p":"/"} more', 'nimbus:{"v":1,"p":"/","nt":"nimbus: twice"}', 'nimbus:{"v":1,"p":"/"}\nnimbus:{"v":1,"p":"/second"}',
  ...captions.map((c) => c.nimbus),
];

const item = (id: number): RawItem => {
  const m: any = rnd(8) ? meta() : null;
  const marker = !rnd(8);
  if (m && marker) m.k = pick(["folder", "folder", "vault", "prefs"]);
  else if (m && !rnd(3)) Object.assign(m, { g: `G${rnd(4)}`, c: 1 + rnd(4), i: rnd(4) }, rnd(2) ? { t: 5000 } : {});
  else if (m && !rnd(5)) m.ul = { c: "c", g: rnd(2), m: rnd(2), ...(rnd(2) ? { b: "Sam" } : {}) };
  if (m && !rnd(12)) m.vk = "key";
  return JSON.parse(JSON.stringify({
    src: rnd(5) ? "main" : "saved", id, date: 1766000000000 + rnd(1000) * 1000 + id, name: pick(names) || "photo_1.jpg", size: rnd(100000),
    mime: pick(["", "image/jpeg", "video/mp4", "application/octet-stream", "application/x-gzip"]), meta: m, hasThumb: !!rnd(2),
    media: some(() => ({ w: 10, h: 20 })), folderMarker: marker || undefined,
  }));
};
const libraries = Array.from({ length: 40 }, (_, k) => {
  // Messages come newest first, and sometimes not.
  const items = Array.from({ length: 5 + rnd(25) }, (_, i) => item(i + 1));
  if (k % 4) items.reverse();
  const out = assemble(items);
  // Folder order follows the device's language here, so only which folders there are is compared.
  return { items, out: { ...out, folders: [...out.folders].sort() } };
});

const mimes = ["", "image/x", "video/x", "audio/x", "text/x", "application/pdf", "application/x-zip"];
// ---- a saved sign-in, with a made-up key ------------------------------------------------------
const session = new StringSession("");
session.setDC(4, "vesta.web.telegram.org", 443);
const key = Buffer.from(Array.from({ length: 256 }, (_, i) => (i * 7) & 255));
const auth = new AuthKey();
await auth.setKey(key);
session.setAuthKey(auth);

const now = JSON.stringify({
  note: "Made by tests/nativeVectors.test.ts; don't edit by hand.",
  paths: paths.map((p) => [p, normPath(p), parentPath(p)]),
  names: names.flatMap((n, i) => mimes.slice(0, i ? 2 : 7).map((m) => [n, m, extOf(n), categoryOf(n, m), guessMime(n, m)])),
  captions, texts: texts.map((t) => ({ text: t, meta: parseCaption(t) })), libraries,
  session: { saved: session.save(), server: 4, key: key.toString("hex") },
}, null, 1) + "\n";
if (update) writeFileSync(at("format.json"), now);
ok(readFileSync(at("format.json"), "utf8") === now, "names, captions and files match what the native engine is tested against");

// ---- vault: made here once, opened by the engine; and one the engine made, opened here ----------
if (update && !existsSync(at("vault-web.json"))) {
  const { meta: marker, code } = await newVault("pässword 1");
  const vk = await newFileKey();
  const size = PIECE_PLAIN + 100;
  const tail = new Uint8Array(100).map((_, i) => i);
  const piece = b64(await sealPiece(await fileCipher(vk), 1, size, tail));
  writeFileSync(at("vault-web.json"), JSON.stringify({ password: "pässword 1", code, marker, vk, size, index: 1, piece, plain: b64(tail), e: await sealInner({ n: "résumé.pdf", p: "/Private", sz: size }) }, null, 1) + "\n");
}
for (const from of ["web", "native"]) {
  lockVaultKeys();
  const v = JSON.parse(readFileSync(at(`vault-${from}.json`), "utf8"));
  const marker = [{ src: "main", id: 1, folderMarker: true, meta: v.marker }] as any;
  ok(await tryUnlock(marker, v.code, "code"), `${from}: vault opens with its recovery code`);
  lockVaultKeys();
  ok(await tryUnlock(marker, v.password, "password"), `${from}: vault opens with its password`);
  const plain = await openPiece(await fileCipher(v.vk), v.index, v.size, unb64(v.piece));
  ok(b64(plain) === v.plain, `${from}: file piece opens`);
  const it: any = { src: from, id: 2, meta: { v: 1, p: "/", vk: v.vk, e: v.e } };
  await decryptMissing([it]);
  ok(innerOf(it)?.n === "résumé.pdf" && innerOf(it)?.sz === v.size, `${from}: file details open`);
}
process.exit(failed ? 1 : 0);
