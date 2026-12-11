/**
 * Private vault crypto. Everything happens on this device; Telegram only ever sees ciphertext.
 *
 *  password ──PBKDF2-SHA256──▶ KEK ──AES-GCM──▶ master key (random, 256-bit)
 *  recovery code ──HKDF──────▶ RK  ──AES-GCM──▶ same master key
 *    Both wrapped copies live in one "vault" marker message, so any device can unlock.
 *  master key ──AES-GCM──▶ per-file key (random, 256-bit) + 8-byte nonce   (meta "vk")
 *  master key ──AES-GCM──▶ name, folder, type, checksum, tags, note        (meta "e")
 *
 *  File bytes, version 2 (new uploads):
 *    the file is cut into pieces of PIECE_PLAIN bytes; each is sealed with AES-GCM under the
 *    file key, a random 12-byte nonce, and "piece index / file size" as associated data, then
 *    stored as nonce ‖ ciphertext ‖ tag. A sealed piece is exactly CHUNK bytes (Telegram's
 *    upload and download unit), so files still stream, seek, split and resume piece by piece.
 *    Any changed, swapped, missing or cut-off piece fails to open instead of giving wrong bytes.
 *  File bytes, version 1 (files uploaded before): AES-CTR, counter = nonce ‖ (offset / 16).
 *    Still read; not protected against tampering, only against reading.
 *
 *  Which version a file is comes from the label its key was sealed with (inside the
 *  authenticated box), never from readable metadata, so a v2 file can't be passed off as v1.
 *  The master key is only kept in memory.
 */
import { CHUNK } from "../config";
import { guessMime, normPath } from "./meta";
import type { FileMeta, RawItem } from "./types";

export const VAULT_ITERATIONS = 310_000;
const te = new TextEncoder();
const td = new TextDecoder();
const subtle = () => globalThis.crypto.subtle;

export function b64(u: Uint8Array) {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rand = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));
function cat(...a: Uint8Array[]) {
  const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0));
  let p = 0;
  for (const x of a) {
    o.set(x, p);
    p += x.length;
  }
  return o;
}

const gcmKey = (raw: Uint8Array) => subtle().importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

async function seal(key: CryptoKey, data: Uint8Array, aad: string) {
  const iv = rand(12);
  return cat(iv, new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv, additionalData: te.encode(aad) }, key, data)));
}

async function unseal(key: CryptoKey, box: Uint8Array, aad: string) {
  return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: box.subarray(0, 12), additionalData: te.encode(aad) }, key, box.subarray(12)));
}

async function passwordKey(password: string, salt: Uint8Array, iterations: number) {
  const base = await subtle().importKey("raw", te.encode(password.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function recoveryKey(code: Uint8Array) {
  const base = await subtle().importKey("raw", code, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: te.encode("nimbus-vault"), info: te.encode("recovery") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

// ---- recovery code (base32, shown in groups of four) ------------------------------------

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function toBase32(bytes: Uint8Array) {
  let bits = 0;
  let val = 0;
  let out = "";
  for (const b of bytes) {
    val = ((val << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += B32[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += B32[(val << (5 - bits)) & 31];
  return out;
}

export function fromBase32(s: string) {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, "");
  const out: number[] = [];
  let bits = 0;
  let val = 0;
  for (const ch of clean) {
    val = ((val << 5) | B32.indexOf(ch)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

const groups = (s: string) => s.match(/.{1,4}/g)!.join("-");

// ---- master key -------------------------------------------------------------------------

let masterRaw: Uint8Array | null = null;
let master: CryptoKey | null = null;
let unlockedWith: string | null = null; // key of the marker message that unlocked the vault
const fileCiphers = new Map<string, Promise<FileCipher>>();
const plain = new Map<string, Inner>();

export const vaultUnlocked = () => !!master;
export const unlockedMarker = () => unlockedWith;
export const LOCKED = "The vault is locked. Unlock it to open this file.";

function need() {
  if (!master) throw new Error(LOCKED);
  return master;
}

async function setMaster(raw: Uint8Array, marker: string | null) {
  masterRaw = raw;
  master = await gcmKey(raw);
  unlockedWith = marker;
}

export function lockVaultKeys() {
  masterRaw?.fill(0);
  masterRaw = null;
  master = null;
  unlockedWith = null;
  fileCiphers.clear();
  plain.clear();
}

const itemKey = (i: { src: string; id: number }) => `${i.src}:${i.id}`;
export const isVaultMarker = (i: RawItem) => !!i.folderMarker && i.meta?.k === "vault";

/** A new vault: returns the marker metadata to store and the recovery code to show once. */
export async function newVault(password: string): Promise<{ meta: FileMeta; code: string }> {
  const raw = rand(32);
  const salt = rand(16);
  const code = rand(20);
  const w = await seal(await passwordKey(password, salt, VAULT_ITERATIONS), raw, "nimbus-vault-mk");
  const r = await seal(await recoveryKey(code), raw, "nimbus-vault-mk");
  await setMaster(raw, null);
  const meta: FileMeta = { v: 1, k: "vault", p: "/", s: b64(salt), it: VAULT_ITERATIONS, w: b64(w), r: b64(r) };
  return { meta, code: groups(toBase32(code)) };
}

export function markerCreated(marker: RawItem) {
  unlockedWith = itemKey(marker);
}

/** Try the password (or recovery code) against every vault marker. */
export async function tryUnlock(markers: RawItem[], secret: string, kind: "password" | "code") {
  for (const m of markers) {
    const meta = m.meta!;
    try {
      const key = kind === "password" ? await passwordKey(secret, unb64(meta.s!), meta.it || VAULT_ITERATIONS) : await recoveryKey(fromBase32(secret));
      const box = kind === "password" ? meta.w : meta.r;
      if (!box) continue;
      await setMaster(await unseal(key, unb64(box), "nimbus-vault-mk"), itemKey(m));
      return true;
    } catch {
      /* not this one */
    }
  }
  return false;
}

/** Marker metadata with the master key wrapped under a new password (the recovery code keeps working). */
export async function rewrap(meta: FileMeta, password: string): Promise<FileMeta> {
  if (!masterRaw) throw new Error(LOCKED);
  const salt = rand(16);
  const w = await seal(await passwordKey(password, salt, VAULT_ITERATIONS), masterRaw, "nimbus-vault-mk");
  return { ...meta, s: b64(salt), it: VAULT_ITERATIONS, w: b64(w) };
}

// ---- file contents ----------------------------------------------------------------------

/** v1: AES-CTR key and nonce. v2: AES-GCM key for sealed pieces. */
export type FileCipher = { v: 1; key: CryptoKey; nonce: Uint8Array } | { v: 2; key: CryptoKey };

const FK1 = "nimbus-vault-fk";
const FK2 = "nimbus-vault-fk2";
/** Bytes added to each sealed piece: nonce (12) and tag (16). */
export const PIECE_OVERHEAD = 28;
/** File bytes in one sealed piece; sealed, it is exactly CHUNK bytes. */
export const PIECE_PLAIN = CHUNK - PIECE_OVERHEAD;
export const DAMAGED = "This vault file was changed or damaged in Telegram, so it can't be opened safely.";

/** Stored size of `plain` file bytes in v2 pieces. */
export const sealedSize = (plain: number) => plain + Math.ceil(plain / PIECE_PLAIN) * PIECE_OVERHEAD;

/** A fresh per-file key (version 2), wrapped for storage in the file's metadata ("vk"). */
export async function newFileKey(): Promise<string> {
  const fk = rand(32);
  const box = await seal(need(), fk, FK2);
  fk.fill(0);
  return b64(box);
}

/** A version-1 key; only for tests that check old files still open. */
export async function newFileKeyV1(): Promise<string> {
  const fk = rand(32);
  const nonce = rand(8);
  const box = await seal(need(), fk, FK1);
  fk.fill(0);
  return b64(cat(nonce, box));
}

export function fileCipher(vk: string): Promise<FileCipher> {
  need();
  let p = fileCiphers.get(vk);
  if (!p) {
    p = (async (): Promise<FileCipher> => {
      const all = unb64(vk);
      // The label the key was sealed with decides the format (it can't be changed without the master key).
      let fk: Uint8Array | null = null;
      try {
        fk = await unseal(need(), all, FK2);
      } catch {
        /* not a version-2 key */
      }
      if (fk) {
        const key = await subtle().importKey("raw", fk, "AES-GCM", false, ["encrypt", "decrypt"]);
        fk.fill(0);
        return { v: 2, key };
      }
      const fk1 = await unseal(need(), all.subarray(8), FK1);
      const key = await subtle().importKey("raw", fk1, "AES-CTR", false, ["encrypt", "decrypt"]);
      fk1.fill(0);
      return { v: 1, key, nonce: all.slice(0, 8) };
    })();
    p.catch(() => fileCiphers.delete(vk));
    fileCiphers.set(vk, p);
  }
  return p;
}

const pieceAad = (index: number, size: number) => te.encode(`nimbus-vault-piece|${index}|${size}`);

/** Seal piece `index` (PIECE_PLAIN bytes, fewer for the last) of a v2 file of `size` bytes. */
export async function sealPiece(c: FileCipher, index: number, size: number, data: Uint8Array): Promise<Uint8Array> {
  if (c.v !== 2) throw new Error("Not a version-2 vault key");
  const iv = rand(12);
  return cat(iv, new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv, additionalData: pieceAad(index, size) }, c.key, data)));
}

/** Open piece `index` of a v2 file of `size` bytes; throws DAMAGED if anything about it was changed. */
export async function openPiece(c: FileCipher, index: number, size: number, box: Uint8Array): Promise<Uint8Array> {
  if (c.v !== 2) throw new Error("Not a version-2 vault key");
  const want = Math.min(PIECE_PLAIN, size - index * PIECE_PLAIN);
  if (want <= 0 || !box || box.length !== want + PIECE_OVERHEAD) throw new Error(DAMAGED);
  try {
    return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: box.subarray(0, 12), additionalData: pieceAad(index, size) }, c.key, box.subarray(12)));
  } catch {
    throw new Error(DAMAGED);
  }
}

/** Encrypt or decrypt (same operation) bytes that start at `offset` in a v1 file. */
export async function ctr(c: FileCipher, offset: number, data: Uint8Array): Promise<Uint8Array> {
  if (c.v !== 1) throw new Error("Not a version-1 vault key");
  if (offset % 16) throw new Error("Vault data must start on a 16-byte boundary");
  if (!data.length) return data;
  const counter = new Uint8Array(16);
  counter.set(c.nonce, 0);
  const block = offset / 16;
  const dv = new DataView(counter.buffer);
  dv.setUint32(8, Math.floor(block / 2 ** 32));
  dv.setUint32(12, block >>> 0);
  return new Uint8Array(await subtle().encrypt({ name: "AES-CTR", counter, length: 64 }, c.key, data));
}

// ---- file details (name, folder, type…) -------------------------------------------------

/** What only the vault owner gets to see about a file. */
export interface Inner {
  n: string;
  m?: string;
  p?: string;
  h?: string;
  ct?: number;
  tg?: string[];
  nt?: string;
  /** Version-2 files: the whole file's size (authenticated, so it can't be cut short unnoticed). */
  sz?: number;
}

export const cleanInner = (i: Inner): Inner => JSON.parse(JSON.stringify(i));

export async function sealInner(inner: Inner) {
  return b64(await seal(need(), te.encode(JSON.stringify(cleanInner(inner))), "nimbus-vault-meta"));
}

async function openInner(e: string): Promise<Inner> {
  return JSON.parse(td.decode(await unseal(need(), unb64(e), "nimbus-vault-meta")));
}

/** The decrypted details of a vault item, if known. */
export const innerOf = (item: { src: string; id: number }): Inner | undefined => plain.get(itemKey(item));

export function rememberPlain(item: { src: string; id: number }, inner: Inner) {
  plain.set(itemKey(item), cleanInner(inner));
}

/** Decrypt the details of vault items not seen yet. Returns how many became readable. */
export async function decryptMissing(items: RawItem[]) {
  let n = 0;
  for (const it of items) {
    if (!master || !it.meta?.vk || !it.meta.e || it.folderMarker || plain.has(itemKey(it))) continue;
    try {
      plain.set(itemKey(it), await openInner(it.meta.e));
      n++;
    } catch {
      /* made with another vault key, or damaged */
    }
  }
  return n;
}

/** Vault items as the owner sees them (real name, folder, type…), ready for assemble(). */
export function vaultView(items: RawItem[]): RawItem[] {
  const out: RawItem[] = [];
  if (!master) return out;
  for (const it of items) {
    if (!it.meta?.vk || it.folderMarker) continue;
    const p = plain.get(itemKey(it));
    if (!p) continue;
    const meta: FileMeta = { ...it.meta, n: p.n, p: normPath(p.p || "/"), h: p.h, ct: p.ct, tg: p.tg, nt: p.nt };
    // Version 2: the real size comes from the encrypted details, not from the stored (bigger) size.
    // (Details rewritten by an older app have no sz; then the readable t, which pieces check, is used.)
    if (p.sz !== undefined) meta.t = p.sz;
    for (const k of Object.keys(meta) as (keyof FileMeta)[]) if (meta[k] === undefined) delete meta[k];
    out.push({ ...it, name: p.n, mime: p.m || guessMime(p.n), meta, hasThumb: false, raw: it });
  }
  return out;
}
