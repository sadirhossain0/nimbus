/** What the device says about its connection, and what that allows in the background. */

export interface NetInfo {
  /** Data Saver is on. */
  saveData?: boolean;
  /** navigator.connection.type: "wifi", "ethernet", "cellular"…; most computers and TVs don't say. */
  type?: string;
  /** From the Android app: true on Wi-Fi/Ethernet, false on mobile data; null where it can't tell. */
  unmetered?: boolean | null;
  /** A phone-sized touch screen (likely on mobile data when the device doesn't say). */
  phone?: boolean;
}

const METERED = new Set(["cellular", "bluetooth", "wimax"]);
const FREE = new Set(["wifi", "ethernet"]);

/** On mobile data or with Data Saver on, as far as the device says. */
export function isMetered(n: NetInfo): boolean {
  if (n.saveData) return true;
  if (n.unmetered === false) return true;
  return !!n.type && METERED.has(n.type);
}

/**
 * May the app fetch ahead of time (the start of a film you're about to play)? Only on Wi-Fi or
 * Ethernet. When the device doesn't say, computers and TVs count as yes and phones as no.
 */
export function canPreload(n: NetInfo): boolean {
  if (isMetered(n)) return false;
  if (n.unmetered === true) return true;
  if (n.type && FREE.has(n.type)) return true;
  if (n.type && n.type !== "unknown" && n.type !== "other") return false; // "none", "mixed"…
  return !n.phone;
}

/** This device, now. */
export function netInfo(): NetInfo {
  const c = (globalThis as any).navigator?.connection;
  const a = (globalThis as any).NimbusAndroid;
  let unmetered: boolean | null = null;
  try {
    if (a && typeof a.unmetered === "function") unmetered = !!a.unmetered();
  } catch {
    unmetered = null;
  }
  const mq = (q: string) => !!(globalThis as any).matchMedia?.(q)?.matches;
  return {
    saveData: c?.saveData === true,
    type: typeof c?.type === "string" ? c.type : undefined,
    unmetered,
    phone: mq("(pointer: coarse)") && mq("(max-width: 900px)"),
  };
}
