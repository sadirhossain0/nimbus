/**
 * Two-step verification (the Telegram cloud password) at sign-in.
 *
 * The sign-in library hashes the password with a pure-JavaScript PBKDF2 in the browser build: about
 * 2 s on a computer and 15 s or more on phones and TVs, with the screen frozen, and its errors were
 * easy to lose. This does the same SRP proof (Telegram's spec) with the browser's own crypto
 * (milliseconds) and asks Telegram for the password parameters right when the password is
 * submitted. Where WebCrypto is missing it falls back to the library's implementation.
 */
import { Buffer } from "buffer";
import { Api, type TelegramClient } from "telegram";
import { computeCheck } from "telegram/Password";

const subtle = () => (globalThis.crypto && globalThis.crypto.subtle) || null;

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const sha256 = async (...parts: Uint8Array[]) => new Uint8Array(await subtle()!.digest("SHA-256", concat(parts)));
const big = (b: Uint8Array) => {
  let hex = "";
  for (const x of b) hex += x.toString(16).padStart(2, "0");
  return hex ? BigInt("0x" + hex) : 0n;
};
/** A number as Telegram hashes it: 256 bytes, big-endian. */
const bytes256 = (n: bigint) => {
  const hex = n.toString(16).padStart(512, "0");
  const out = new Uint8Array(256);
  for (let i = 0; i < 256; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const bits = (n: bigint) => (n === 0n ? 0 : n.toString(2).length);
function modPow(b: bigint, e: bigint, m: bigint) {
  let r = 1n;
  b %= m;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
}
/** Telegram's checks on g^a and g^b: well inside the 2048-bit group. */
function goodModExp(v: bigint, p: bigint) {
  const diff = p - v;
  return diff >= 0n && bits(diff) >= 2048 - 64 && bits(v) >= 2048 - 64 && Math.floor((bits(v) + 7) / 8) <= 256;
}

/** The SRP proof for `password` (account.getPassword result in, auth.checkPassword input out). */
export async function passwordProof(pw: Api.account.Password, password: string): Promise<Api.InputCheckPasswordSRP> {
  const algo = pw.currentAlgo;
  if (!(algo instanceof Api.PasswordKdfAlgoSHA256SHA256PBKDF2HMACSHA512iter100000SHA256ModPow)) {
    throw new Error("This account's password uses a method this app doesn't support yet. Sign in with a QR code from another device instead.");
  }
  if (!pw.srp_B || !pw.srpId) throw new Error("Telegram didn't send what's needed to check the password. Try again.");
  if (!subtle()) return computeCheck(pw, password);

  const salt1 = new Uint8Array(algo.salt1);
  const salt2 = new Uint8Array(algo.salt2);
  const h1 = await sha256(salt1, new TextEncoder().encode(password), salt1);
  const h2 = await sha256(salt2, h1, salt2);
  const key = await subtle()!.importKey("raw", h2, "PBKDF2", false, ["deriveBits"]);
  const h3 = new Uint8Array(await subtle()!.deriveBits({ name: "PBKDF2", hash: "SHA-512", salt: salt1, iterations: 100000 }, key, 512));
  const x = big(await sha256(salt2, h3, salt2));

  const p = big(new Uint8Array(algo.p));
  const g = BigInt(algo.g);
  const B = big(new Uint8Array(pw.srp_B));
  if (B <= 0n || B >= p) throw new Error("Telegram sent an invalid password check. Try again.");
  const pBytes = bytes256(p);
  const gBytes = bytes256(g);
  const bBytes = bytes256(B);
  const k = big(await sha256(pBytes, gBytes));
  const kgx = (k * modPow(g, x, p)) % p;

  let a = 0n;
  let A = 0n;
  let u = 0n;
  for (;;) {
    a = big(crypto.getRandomValues(new Uint8Array(256)));
    A = modPow(g, a, p);
    if (!goodModExp(A, p)) continue;
    u = big(await sha256(bytes256(A), bBytes));
    if (u > 0n) break;
  }
  const gB = (((B - kgx) % p) + p) % p;
  if (!goodModExp(gB, p)) throw new Error("Telegram sent an invalid password check. Try again.");
  const S = modPow(gB, a + u * x, p);
  const K = await sha256(bytes256(S));
  const [hp, hg, hs1, hs2] = await Promise.all([sha256(pBytes), sha256(gBytes), sha256(salt1), sha256(salt2)]);
  const pg = hp.map((v, i) => v ^ hg[i]);
  const M1 = await sha256(pg, hs1, hs2, bytes256(A), bBytes, K);
  return new Api.InputCheckPasswordSRP({ srpId: pw.srpId, A: Buffer.from(bytes256(A)), M1: Buffer.from(M1) });
}

/** The password hint, if the account set one. */
export async function passwordHint(client: TelegramClient): Promise<string> {
  const pw = await client.invoke(new Api.account.GetPassword());
  return pw.hint || "";
}

/** Finish signing in with the cloud password. Throws PASSWORD_HASH_INVALID for a wrong one. */
export async function signInWithPassword(client: TelegramClient, password: string) {
  const pw = await client.invoke(new Api.account.GetPassword());
  const proof = await passwordProof(pw, password);
  return client.invoke(new Api.auth.CheckPassword({ password: proof }));
}

/** Thrown from the sign-in library's password step so the app can run its own (above). */
export const TWO_STEP = "NIMBUS_TWO_STEP_NEEDED";
export const isTwoStepSignal = (e: unknown) => String((e as any)?.message || e).includes(TWO_STEP);
