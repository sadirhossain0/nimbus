/**
 * What the native apps take over from this one, so moving to them doesn't mean setting everything up
 * again. They replace this app on the device and read the sign-in where it's kept already; how the
 * person likes the app is in the page's own storage, which they can't read. So that is written down
 * beside the sign-in, in the same protected store. Without one nothing is written.
 *
 * Read by native/core/src/client/carry.rs. Nothing here changes anything in this app.
 */
import { createStore, entries, get, type UseStore } from "idb-keyval";
import { FLAVOR, NS } from "../config";
import { allPositions, recentKeys } from "./history";
import { useLibrary } from "./library";
import { collectPrefs } from "./prefsBackup";
import { removeSecret, secureKind, writeProtected } from "./secureStore";
import { useSecurity } from "./security";
import { isDemo, onLogout } from "./session";
import { settings } from "./settings";

/** The protected store only takes names like this. */
export const CARRY = `${NS}-carry-telegram`;

const parts = new Map<string, () => unknown>();
/** Something else an app wants to take along. */
export const registerCarry = (key: string, collect: () => unknown) => void parts.set(key, collect);

let taken: UseStore | undefined;
const storedPhotos = (account: string) => get<number[]>(account, (taken ??= createStore(`${NS}-camera`, "done"))).catch(() => undefined);

let named: UseStore | undefined;
const namedPeople = () => entries<string, unknown>((named ??= createStore(`${NS}-people-names`, "names"))).catch(() => []);

const kept = (name: string): unknown => {
  try {
    return JSON.parse(localStorage.getItem(`${NS}-${name}`) || "null") ?? undefined;
  } catch {
    return undefined;
  }
};

export async function collectCarry(): Promise<Record<string, unknown> | null> {
  const { account } = useLibrary.getState();
  if (!account || isDemo()) return null;
  const s = settings();
  const sec = useSecurity.getState();
  const camera = kept("camera") as { on?: boolean } | undefined;
  const on = (name: string) => (kept(name) as { on?: boolean } | undefined)?.on === true;
  const extra: Record<string, unknown> = {};
  for (const [key, collect] of parts) {
    try {
      extra[key] = collect();
    } catch {
      /* the rest still goes along */
    }
  }
  return {
    v: 1,
    app: FLAVOR,
    account: account.id,
    dest: s.dest,
    channel: s.channel,
    // Its own library, while a copy of another one is open.
    before: kept("before-copy"),
    prefs: collectPrefs(),
    pin: sec.pinSalt && sec.pinHash ? { salt: sec.pinSalt, hash: sec.pinHash, lockOnOpen: sec.lockOnOpen, protect: sec.protectedMode, biometric: !!sec.bioId } : undefined,
    recent: recentKeys(),
    positions: allPositions(),
    drive: kept("drive"),
    // Which photos were stored already, so one deleted in Nimbus since doesn't come back.
    camera: camera?.on ? { ...camera, done: (await storedPhotos(account.id)) || [] } : undefined,
    smart: { photos: on("photoai"), people: on("people"), text: on("ocr") },
    names: on("people") ? Object.fromEntries(await namedPeople()) : undefined,
    ...extra,
  };
}

let last = "";
/** When it was written. A position in a film changes all the time; every few minutes is enough. */
let wrote = 0;
const OFTEN = 5 * 60_000;
let gone = 0;
/** Writes it down if it changed. Returns whether it's there. */
export async function keepCarry(): Promise<boolean> {
  if (secureKind() !== "system") return false; // a browser or an LG TV: no native app will come
  const round = gone;
  const note = await collectCarry().catch(() => null);
  if (!note || round !== gone) return false; // signed out meanwhile
  const compare = JSON.stringify({ ...note, prefs: { ...(note.prefs as object), at: 0 } });
  if (compare === last) return true;
  if (!writeProtected(CARRY, JSON.stringify(note), `${NS}-telegram`)) return false;
  last = compare;
  wrote = Date.now();
  return true;
}

function forget() {
  gone++;
  last = "";
  removeSecret(CARRY);
}

/** Once, a moment after the app started: soon after the library is open, and whenever the app is left. */
export function installCarryOver() {
  onLogout(async () => forget());
  const later = () => void keepCarry();
  let seen: string | undefined;
  const opened = () => {
    const id = useLibrary.getState().account?.id;
    if (id === seen) return;
    seen = id;
    if (id) setTimeout(later, 8000);
  };
  useLibrary.subscribe(opened);
  opened();
  document.addEventListener("visibilitychange", () => document.hidden && Date.now() - wrote > OFTEN && later());
}
