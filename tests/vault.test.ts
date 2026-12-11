// Private vault: old files keep opening, new files round-trip, and any tampering is refused.
// Run with: npm test
import { readFileSync } from "fs";
import { CHUNK } from "../src/config";
import {
  DAMAGED, PIECE_PLAIN, b64, ctr, decryptMissing, fileCipher, lockVaultKeys, newFileKey, newFileKeyV1, newVault,
  sealInner, sealPiece, sealedSize, tryUnlock, unb64, vaultView,
} from "../src/core/vaultCrypto";
import { clearChunkCache, readRange, setReaderBackend } from "../src/core/reader";
import type { CloudFile, RawItem } from "../src/core/types";

let failed = 0;
const ok = (c: unknown, m: string) => {
  if (c) console.log("ok  ", m);
  else { failed++; console.log("FAIL", m); }
};
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const bytes = (n: number, seed = 1) => {
  const u = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; u[i] = x >>> 24; }
  return u;
};
/** The read must fail: with DAMAGED, or (when bytes are simply gone) with Telegram's end-of-file error. */
async function rejects(read: () => Promise<unknown>, m: string, anyError = false) {
  clearChunkCache(); // read from the (changed) store, not from what earlier reads kept
  try { await read(); ok(false, m + " (opened)"); } catch (e: any) { ok(anyError || e?.message === DAMAGED, `${m} → refused (${e?.message})`); }
}

// ---- a pretend Telegram: stored parts are byte arrays, read in CHUNK-sized pieces --------------
const store = new Map<number, Uint8Array>();
setReaderBackend({
  async readChunks(item: RawItem, first: number, count: number) {
    const d = store.get(item.id)!;
    const out: Uint8Array[] = [];
    for (let i = first; i < first + count; i++) { const c = d.slice(i * CHUNK, (i + 1) * CHUNK); if (c.length) out.push(c); }
    return out;
  },
} as any);
let nextId = 1;

/** Stores `plain` the way the uploader does for v2, in parts of `piecesPerPart` pieces. */
async function storeV2(plain: Uint8Array, piecesPerPart: number) {
  const vk = await newFileKey();
  const c = await fileCipher(vk);
  const partPlain = piecesPerPart * PIECE_PLAIN;
  const nParts = Math.max(1, Math.ceil(plain.length / partPlain));
  const parts: RawItem[] = [];
  for (let k = 0; k < nParts; k++) {
    const p = plain.subarray(k * partPlain, Math.min(plain.length, (k + 1) * partPlain));
    const sealed: Uint8Array[] = [];
    for (let i = 0; i * PIECE_PLAIN < p.length; i++) sealed.push(await sealPiece(c, k * piecesPerPart + i, plain.length, p.subarray(i * PIECE_PLAIN, (i + 1) * PIECE_PLAIN)));
    const data = new Uint8Array(sealed.reduce((s, x) => s + x.length, 0));
    let o = 0; for (const s of sealed) { data.set(s, o); o += s.length; }
    ok(data.length === sealedSize(p.length), `part ${k} stored size ${data.length} = sealedSize(${p.length})`);
    const id = nextId++;
    store.set(id, data);
    parts.push({ src: "main", id, size: data.length, meta: { v: 1, p: "/", vk, t: plain.length, e: await sealInner({ n: "f.bin", p: "/", sz: plain.length }), ...(nParts > 1 ? { g: "grp", i: k, c: nParts } : {}) } } as any);
  }
  await decryptMissing(parts);
  const view = vaultView(parts);
  const file = { key: "k", vault: true, size: view[0].meta!.t ?? view[0].size, parts, missing: [], partCount: nParts } as unknown as CloudFile;
  return { file, parts, vk };
}

(async () => {
  // ---- 1. A vault file made by Nimbus 1.6 (v1, AES-CTR) still opens ----------------------------
  const fx = JSON.parse(readFileSync(new URL("./fixtures/vault-v1.json", import.meta.url), "utf8"));
  const marker = { src: "main", id: 999, folderMarker: true, meta: fx.marker } as any;
  ok(await tryUnlock([marker], fx.password, "password"), "v1 vault unlocks with its password");
  const c1 = await fileCipher(fx.vk);
  ok(c1.v === 1, "v1 file key is recognised as version 1");
  ok(same(await ctr(c1, 0, unb64(fx.cipher)), unb64(fx.plain)), "v1 file decrypts to the original bytes");
  const v1item = { src: "main", id: 998, size: fx.size, meta: { v: 1, p: "/", vk: fx.vk, e: fx.e } } as any;
  await decryptMissing([v1item]);
  const v1view = vaultView([v1item]);
  ok(v1view[0]?.name === "holiday.jpg" && v1view[0].meta!.t === undefined, "v1 details decrypt; size stays the stored size");
  store.set(998, unb64(fx.cipher));
  const v1file = { key: "v1", vault: true, size: fx.size, parts: [v1item], missing: [], partCount: 1 } as unknown as CloudFile;
  ok(same(await readRange(v1file, 1000, 60000), unb64(fx.plain).subarray(1000, 60000)), "v1 file reads through readRange");
  lockVaultKeys();
  ok(await tryUnlock([marker], fx.code, "code"), "v1 vault unlocks with its recovery code");

  // ---- 2. Version 2 round trips -----------------------------------------------------------------
  ok(CHUNK - PIECE_PLAIN === 28, "a sealed piece is exactly one Telegram chunk");
  const sizes = [0, 1, 100, PIECE_PLAIN - 1, PIECE_PLAIN, PIECE_PLAIN + 1, 3 * PIECE_PLAIN + 5, 7 * PIECE_PLAIN];
  for (const n of sizes) {
    const plain = bytes(n, n);
    const { file } = await storeV2(plain, 2);
    ok(file.size === n, `size ${n}: library shows the real size`);
    ok(same(await readRange(file, 0, Math.max(n, 1)), plain), `size ${n}: whole file reads back (${file.parts.length} part(s))`);
  }
  const big = bytes(9 * PIECE_PLAIN + 777, 7);
  const { file: bf, parts: bp } = await storeV2(big, 3);
  let rngOk = true;
  let s = 42;
  for (let t = 0; t < 300; t++) {
    s = (s * 1103515245 + 12345) >>> 0; const a = s % big.length;
    s = (s * 1103515245 + 12345) >>> 0; const b = Math.min(big.length, a + 1 + (s % (3 * PIECE_PLAIN)));
    if (!same(await readRange(bf, a, b), big.subarray(a, b))) { rngOk = false; console.log("  bad range", a, b); break; }
  }
  ok(rngOk, "300 random ranges (across pieces and parts) match the original");
  ok(same(await readRange(bf, 3 * PIECE_PLAIN - 10, 3 * PIECE_PLAIN + 10), big.subarray(3 * PIECE_PLAIN - 10, 3 * PIECE_PLAIN + 10)), "a read across a part boundary matches");

  // ---- 3. Tampering is refused ------------------------------------------------------------------
  const clean = (id: number) => store.get(id)!.slice();
  const edit = async (label: string, change: () => void, read: [number, number], restore: () => void) => {
    change();
    await rejects(() => readRange(bf, read[0], read[1], false), label);
    restore();
  };
  const p0 = clean(bp[0].id), p1 = clean(bp[1].id), p3 = clean(bp[3].id);
  await edit("one flipped bit", () => { store.get(bp[0].id)![CHUNK + 100] ^= 1; }, [PIECE_PLAIN, PIECE_PLAIN + 10], () => store.set(bp[0].id, p0.slice()));
  await edit("two pieces swapped", () => {
    const d = store.get(bp[0].id)!; const a = d.slice(0, CHUNK); d.set(d.slice(CHUNK, 2 * CHUNK), 0); d.set(a, CHUNK);
  }, [0, 10], () => store.set(bp[0].id, p0.slice()));
  await edit("a piece moved from another part", () => { store.get(bp[0].id)!.set(p1.slice(0, CHUNK), 0); }, [0, 10], () => store.set(bp[0].id, p0.slice()));
  {
    const other = await storeV2(bytes(PIECE_PLAIN * 2, 99), 3);
    store.get(bp[0].id)!.set(store.get(other.parts[0].id)!.slice(0, CHUNK), 0);
    await rejects(() => readRange(bf, 0, 10, false), "a piece from another vault file");
    store.set(bp[0].id, p0.slice());
  }
  // The last part holds 1 piece (777 bytes). Cut it off: the piece before can't pass for the last one.
  store.set(bp[3].id, new Uint8Array());
  await rejects(() => readRange(bf, bf.size - 10, bf.size, false), "last piece dropped");
  store.set(bp[3].id, p3.slice(0, p3.length - 5));
  await rejects(() => readRange(bf, bf.size - 10, bf.size, false), "last piece cut short");
  store.set(bp[3].id, p3.slice());
  // The readable size is bigger or smaller than the authenticated one.
  await rejects(() => readRange({ ...bf, size: bf.size - 777 } as CloudFile, 0, 10, false), "file size changed in readable metadata");
  // Pieces dropped from the end so the one before has to pass as the last: its check names another size.
  store.set(bp[3].id, new Uint8Array());
  await rejects(() => readRange({ ...bf, size: 9 * PIECE_PLAIN } as CloudFile, 9 * PIECE_PLAIN - 10, 9 * PIECE_PLAIN, false), "file shortened to a whole number of pieces");
  store.set(bp[3].id, p3.slice());
  // A v2 file relabelled as v1 (8-byte nonce + box): the key label doesn't match, so it isn't opened.
  lockVaultKeys(); await tryUnlock([marker], fx.password, "password");
  const v2vk = (await storeV2(bytes(1000), 1)).vk;
  const relabelled = b64(new Uint8Array([...new Uint8Array(8), ...unb64(v2vk)]));
  try { await fileCipher(relabelled); ok(false, "v2 key passed off as v1 opened"); } catch { ok(true, "v2 key passed off as v1 → refused"); }
  const v1vk = await newFileKeyV1();
  ok((await fileCipher(v1vk)).v === 1, "new v1 keys (tests only) still read as v1");
  ok((await fileCipher(v2vk)).v === 2, "v2 keys read as v2");
  // A bad piece read with caching on isn't kept: once the bytes are right again, the next read works.
  clearChunkCache();
  store.get(bp[0].id)![50] ^= 1;
  try { await readRange(bf, 0, 10, true); ok(false, "cached tamper read opened"); } catch (e: any) { ok(e.message === DAMAGED, "tampered piece refused with caching on"); }
  store.set(bp[0].id, p0.slice());
  ok(same(await readRange(bf, 0, 10, true), big.subarray(0, 10)), "…and isn't cached: the next read (no cache clear) gets the good bytes");

  // Details rewritten by an older app (no sz): the readable size still opens it; a wrong one is refused.
  {
    const plain = bytes(PIECE_PLAIN + 300, 5);
    const one = await storeV2(plain, 4);
    const item = one.parts[0] as any;
    const old = { ...item, id: nextId++, meta: { ...item.meta, e: await sealInner({ n: "renamed by 1.6.bin", p: "/" }) } };
    store.set(old.id, store.get(item.id)!);
    await decryptMissing([old]);
    const v = vaultView([old])[0];
    const f = { key: "o", vault: true, size: v.meta!.t ?? v.size, parts: [old], missing: [], partCount: 1 } as unknown as CloudFile;
    ok(v.name === "renamed by 1.6.bin" && f.size === plain.length, "details without sz: size comes from the readable t");
    ok(same(await readRange(f, 0, plain.length), plain), "…and the file still opens");
    const bad = { ...old, id: nextId++, meta: { ...old.meta, t: plain.length - 1 } };
    store.set(bad.id, store.get(item.id)!);
    await decryptMissing([bad]);
    const vb = vaultView([bad])[0];
    const fb = { key: "b", vault: true, size: vb.meta!.t, parts: [bad], missing: [], partCount: 1 } as unknown as CloudFile;
    await rejects(() => readRange(fb, 0, 10, false), "no sz and a changed readable size");
  }

  clearChunkCache();
  // Recovered after the tamper tests: the untouched file reads fine (bad bytes weren't cached).
  ok(same(await readRange(bf, 0, big.length), big), "after the tamper tests the file reads back whole again");

  console.log(failed ? `\n${failed} failed` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
