/**
 * Small secrets (the Telegram login) in the system's protected storage where the app has one:
 * the Android Keystore in the APK, the OS key store in the desktop app (Windows DPAPI, macOS
 * Keychain, Linux Secret Service). In a plain browser there is none, so localStorage is used,
 * as before. Everything here is synchronous: the login is read while the app starts.
 */
import { native } from "./android";

interface Store {
  available(): boolean;
  get(name: string): string | null;
  set(name: string, value: string): boolean;
  remove(name: string): void;
}

function pick(): Store | null {
  const desk: Store | undefined = (window as any).NimbusDesktop?.secure;
  if (desk) return desk;
  if (native?.secureGet && native.secureSet && native.secureRemove && native.secureAvailable) {
    return {
      available: () => !!native!.secureAvailable!(),
      get: (n) => native!.secureGet!(n),
      set: (n, v) => !!native!.secureSet!(n, v),
      remove: (n) => native!.secureRemove!(n),
    };
  }
  return null;
}

let store: Store | null | undefined;
/** The protected store, if this app has a working one. */
function secure(): Store | null {
  if (store === undefined) {
    const s = pick();
    try {
      store = s && s.available() ? s : null;
    } catch {
      store = null;
    }
  }
  return store;
}

/** Where secrets are kept on this device, for Settings → Privacy. */
export const secureKind = (): "system" | "browser" => (secure() ? "system" : "browser");

/** Reads a secret. A copy left in localStorage by an older version is moved into the protected store. */
export function readSecret(name: string): string | null {
  const s = secure();
  const old = localStorage.getItem(name);
  if (!s) return old;
  const v = s.get(name);
  if (old !== null) {
    // Moved only when the protected copy is in place (or already there); otherwise keep using the old one.
    if (v === null ? s.set(name, old) : true) localStorage.removeItem(name);
    return v ?? old;
  }
  return v;
}

export function writeSecret(name: string, value: string) {
  const s = secure();
  if (s && s.set(name, value)) localStorage.removeItem(name);
  else localStorage.setItem(name, value);
}

/**
 * Only into the protected store: false when there is none, and then it's kept nowhere. `beside`: a
 * secret that has to be readable first. The desktop app keeps all in one file, and starts a new one
 * when it can't read it, which would lose the other.
 */
export function writeProtected(name: string, value: string, beside: string): boolean {
  try {
    const s = secure();
    return !!s && s.get(beside) !== null && s.set(name, value);
  } catch {
    return false;
  }
}

export function removeSecret(name: string) {
  localStorage.removeItem(name);
  try {
    secure()?.remove(name);
  } catch {
    /* nothing stored */
  }
}
