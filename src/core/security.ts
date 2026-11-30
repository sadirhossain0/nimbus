/**
 * App-level protection: a PIN (and optionally the phone's fingerprint/face unlock via
 * WebAuthn) for sensitive actions and app opening. This protects the app's screens on
 * this device; it does not encrypt anything in Telegram.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { isAndroidApp, native, nativeBiometric } from "./android";
import { NS } from "../config";

interface AuthRequest {
  reason: string;
  resolve: (ok: boolean) => void;
}

interface SecState {
  pinSalt?: string;
  pinHash?: string;
  bioId?: string;
  protectedMode: boolean;
  lockOnOpen: boolean;
  request: AuthRequest | null;
  unlocked: boolean;
}

export const useSecurity = create<SecState>()(
  persist(
    () => ({ protectedMode: false, lockOnOpen: false, request: null, unlocked: false }) as SecState,
    {
      name: `${NS}-security`,
      partialize: (s) => ({ pinSalt: s.pinSalt, pinHash: s.pinHash, bioId: s.bioId, protectedMode: s.protectedMode, lockOnOpen: s.lockOnOpen }) as any,
    },
  ),
);

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(pin: string, salt: Uint8Array) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 150000 }, key, 256);
  return b64(bits);
}

export const hasPin = () => !!useSecurity.getState().pinHash;

export async function setPin(pin: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  useSecurity.setState({ pinSalt: b64(salt), pinHash: await derive(pin, salt) });
}

export function removePin() {
  useSecurity.setState({ pinSalt: undefined, pinHash: undefined, bioId: undefined, protectedMode: false, lockOnOpen: false });
}

export async function checkPin(pin: string) {
  const { pinSalt, pinHash } = useSecurity.getState();
  if (!pinSalt || !pinHash) return false;
  return (await derive(pin, unb64(pinSalt))) === pinHash;
}

export function biometricAvailable() {
  if (isAndroidApp) return native!.biometricAvailable();
  if ((window as any).NimbusDesktop) return false; // the desktop app has no fingerprint prompt
  return typeof PublicKeyCredential !== "undefined" && window.isSecureContext;
}

export async function enableBiometric(): Promise<boolean> {
  if (!biometricAvailable()) return false;
  if (isAndroidApp) {
    if (!(await nativeBiometric("Turn on fingerprint unlock"))) return false;
    useSecurity.setState({ bioId: "android" });
    return true;
  }
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "Nimbus Cloud" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `${NS}-user`, displayName: "Nimbus" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required" },
      timeout: 60000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) return false;
  useSecurity.setState({ bioId: b64(cred.rawId) });
  return true;
}

export async function verifyBiometric(): Promise<boolean> {
  const { bioId } = useSecurity.getState();
  if (!bioId || !biometricAvailable()) return false;
  if (isAndroidApp) return nativeBiometric("Unlock Nimbus");
  try {
    const res = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        allowCredentials: [{ type: "public-key", id: unb64(bioId) }],
        userVerification: "required",
        timeout: 60000,
      },
    });
    return !!res;
  } catch {
    return false;
  }
}

/**
 * Ask for PIN/biometric before a sensitive action. Resolves true straight away when
 * Protected Storage Mode is off (or no PIN is set), unless `force` is true.
 */
export function requireAuth(reason: string, force = false): Promise<boolean> {
  const s = useSecurity.getState();
  if (!s.pinHash || (!force && !s.protectedMode)) return Promise.resolve(true);
  return new Promise((resolve) => useSecurity.setState({ request: { reason, resolve } }));
}

export function answerAuth(ok: boolean) {
  const req = useSecurity.getState().request;
  useSecurity.setState({ request: null });
  req?.resolve(ok);
}
