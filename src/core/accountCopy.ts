/**
 * Copy on a second Telegram account: the library is also kept in a private channel that another of
 * your accounts owns, so it's still there if this account is lost. Telegram copies the files itself;
 * nothing is downloaded or uploaded. The other account signs in once, to make the channel, and is
 * signed out again: from then on this account posts there. Nimbus never
 * deletes anything there (Telegram would let this account delete what it posted).
 *
 * One-way, while Nimbus runs, on any device. What to copy is decided in accountCopyPlan.ts. To use
 * the copy, sign in with the other account and open it as that account's library (openCopy).
 */
import { createStore, del, get, set as idbSet } from "idb-keyval";
import { create } from "zustand";
import { NS } from "../config";
import { copyPlan, markOf, matchCopies, noteKey, type CopyNotes } from "./accountCopyPlan";
import { floodSeconds, PAGE_GAP } from "./chatCopy";
import { useLibrary } from "./library";
import { COPY_TITLE } from "./meta";
import { plainText } from "./plainError";
import { onLogout, startTelegram } from "./session";
import { settings, useSettings } from "./settings";
import { makeCopyChannel, TelegramBackend } from "./telegramBackend";
import type { Backend, CopyChannel, RawItem } from "./types";

const store = createStore(`${NS}-account-copy`, "notes");
/** Looked over in full now and then, whatever the notes say. */
const FULL = 7 * 86400_000;
const BATCH = 100;

interface Notes {
  notes: CopyNotes;
  /** The newest message in the copy that we know of: a newer one means another device added to it. */
  newest: number;
  /** When it was last looked over in full. */
  full: number;
}

export interface AccountCopyStatus {
  to: CopyChannel | null;
  paused: boolean;
  state: "idle" | "checking" | "copying" | "waiting" | "error";
  /** Files still to copy, and in the copy. */
  left: number;
  done: number;
  note: string;
  /** Telegram asked to wait until then. */
  waitUntil: number;
  /** When everything was last in the copy, and when this round began. */
  last: number;
  since: number;
}
const NONE: AccountCopyStatus = { to: null, paused: false, state: "idle", left: 0, done: 0, note: "", waitUntil: 0, last: 0, since: 0 };
export const useAccountCopy = create<AccountCopyStatus>(() => NONE);
const set = useAccountCopy.setState;

const KEY = () => `${NS}-account-copy:${useLibrary.getState().account?.id}`;
function remember() {
  const { to, paused, last } = useAccountCopy.getState();
  if (to) localStorage.setItem(KEY(), JSON.stringify({ to, paused, last }));
  else localStorage.removeItem(KEY());
}
function recall() {
  try {
    set({ ...NONE, ...JSON.parse(localStorage.getItem(KEY()) || "{}") });
  } catch {
    set(NONE);
  }
}

/** The open library is itself a copy (on the second account). */
export const isCopyOpen = () => settings().dest === "channel" && !!settings().channel?.title.startsWith(COPY_TITLE);
export const accountCopyAvailable = () => !!useLibrary.getState().backend?.copyInto;

const allowed = () => {
  const { backend, offline, lastSync, syncing, account } = useLibrary.getState();
  return !!backend?.copyInto && !!account && !offline && !!lastSync && !syncing && !isCopyOpen();
};

/** Counts up when the copy is stopped or another library opens, so a round still under way ends. */
let round = 0;
let running = false;
let again = false;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: any) => String(e?.errorMessage || e?.message || e);
const GONE = /CHANNEL_INVALID|CHANNEL_PRIVATE|CHAT_WRITE_FORBIDDEN|CHAT_ADMIN_REQUIRED|USER_BANNED_IN_CHANNEL|CHAT_FORBIDDEN/;
const nameFor = (i: RawItem) => i.meta?.n || (i.folderMarker || i.meta?.vk ? "" : i.name);

/** Brings the copy up to date. `full` looks over everything that's there, not just what's new. */
export async function runAccountCopy(full = false) {
  const { to, paused } = useAccountCopy.getState();
  if (!to || paused || !allowed()) return;
  if (running) return void (again = true);
  running = true;
  const mine = round;
  const b = useLibrary.getState().backend as Required<Backend>;
  const ok = () => mine === round && !useAccountCopy.getState().paused && !useLibrary.getState().offline && useLibrary.getState().backend === b;
  const key = `${useLibrary.getState().account!.id}:${b.storageId()}:${to.id}`;
  /** Does it, waiting as long as Telegram asks. Undefined when stopped meanwhile. */
  const patiently = async <T>(f: () => Promise<T>): Promise<T | undefined> => {
    for (let tries = 0; ok(); ) {
      try {
        return await f();
      } catch (e) {
        const wait = floodSeconds(e);
        if (!wait && (GONE.test(errText(e)) || ++tries > 3)) throw e;
        if (!wait) {
          await pause(2000 * tries);
          continue;
        }
        const was = useAccountCopy.getState().state;
        const until = Date.now() + wait * 1000 + 500;
        set({ state: "waiting", waitUntil: until });
        while (ok() && Date.now() < until) await pause(Math.min(1000, until - Date.now()));
        if (mine === round) set({ state: was, waitUntil: 0 });
      }
    }
    return undefined;
  };
  try {
    set({ state: "checking", since: Date.now() });
    const items = useLibrary.getState().items;
    let kept: Notes | undefined = full ? undefined : await get(key, store);
    const newest = await patiently(() => b.copyNewest(to));
    if (newest === undefined) return;
    if (!kept || kept.newest !== newest || Date.now() - kept.full > FULL) {
      const there = await patiently(() => b.copyList(to));
      const docs = there && (await patiently(() => b.fileIds(items)));
      if (!there || !docs || !ok()) return;
      kept = { notes: matchCopies(items, docs, there), newest, full: Date.now() };
      await idbSet(key, kept, store);
    }
    const known = kept;
    const save = () => idbSet(key, known, store);
    const p = copyPlan(items, known.notes);
    set({ state: p.add.length || p.edit.length ? "copying" : "checking", left: p.left, done: p.done });
    let failed = 0;
    let why = "";
    for (const { item, id } of p.edit) {
      if (!ok()) return;
      try {
        const there = await patiently(() => b.copyDetails(to, id, item.meta!, nameFor(item)));
        if (there === undefined) return;
        if (there) known.notes[noteKey(item)] = [id, markOf(item)];
        else {
          delete known.notes[noteKey(item)]; // deleted there: copied again next time
          again = true;
        }
      } catch (e) {
        if (GONE.test(errText(e))) throw e;
        failed++;
        why ||= plainText(e);
      }
      await save();
    }
    for (let i = 0; i < p.add.length; i += BATCH) {
      // Another device copying at the same time: look again, so nothing is there twice.
      const now = await patiently(() => b.copyNewest(to));
      if (now === undefined) return;
      if (now !== known.newest) return void (again = true);
      const part = p.add.slice(i, i + BATCH);
      const ids = await patiently(() => b.copyInto(to, part));
      if (!ids) return;
      part.forEach((item, n) => {
        const id = ids[n];
        if (id === null) failed++;
        else {
          known.notes[noteKey(item)] = [id, markOf(item)];
          known.newest = Math.max(known.newest, id);
        }
      });
      await save();
      if (mine !== round) return;
      const now2 = copyPlan(items, known.notes);
      set({ left: now2.left, done: now2.done });
      if (i + BATCH < p.add.length) await pause(PAGE_GAP);
    }
    if (!ok()) return;
    set(failed
      ? { state: "error", left: 0, note: `${failed.toLocaleString()} couldn't be copied and will be tried again${why ? `: ${why}` : "."}` }
      : { state: "idle", left: 0, note: "", last: Date.now() });
    remember();
  } catch (e) {
    if (mine === round) set({ state: "error", left: 0, note: GONE.test(errText(e)) ? "The copy can't be reached: its channel was deleted, or this account was removed from it. Stop this copy and set up a new one." : plainText(e) });
  } finally {
    running = false;
    const { state } = useAccountCopy.getState();
    if (mine === round && (state === "checking" || state === "copying")) set({ state: "idle", left: 0 });
    if (again) {
      again = false;
      setTimeout(runAccountCopy, 1500);
    }
  }
}

let started = false;
/** On start: carries on, and follows changes in the library. */
export function startAccountCopy() {
  if (started) return;
  started = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let was = false;
  let who = "";
  const look = (changed: boolean) => {
    const { backend, account } = useLibrary.getState();
    const now = backend && account ? `${account.id}:${backend.storageId()}` : "";
    if (now !== who) {
      who = now;
      round++;
      was = false;
      if (now) recall();
      else set(NONE);
    }
    const can = allowed();
    if (can && (!was || changed)) {
      clearTimeout(timer);
      timer = setTimeout(runAccountCopy, was ? 15_000 : 5000);
    }
    was = can;
  };
  useLibrary.subscribe((s, p) => look(s.items !== p.items));
  look(false);
  setInterval(() => void runAccountCopy(), 60 * 60_000);
}

export function beginAccountCopy(to: CopyChannel) {
  round++;
  set({ ...NONE, to });
  remember();
  void runAccountCopy();
}
/** With the other account signed in (only for this): makes the channel there and starts. Signs it out again, whatever happens. */
export async function setUpAccountCopy(other: any) {
  const { backend } = useLibrary.getState();
  try {
    if (!(backend instanceof TelegramBackend)) throw new Error("Sign in with Telegram first.");
    beginAccountCopy(await makeCopyChannel(backend.client, other));
  } finally {
    await signOut(other);
  }
}
/** Ends the other account's sign-in on this device. */
export async function signOut(other: any) {
  const { Api } = await import("telegram");
  await Promise.race([other.invoke(new Api.auth.LogOut()).catch(() => {}), pause(8000)]);
  await other.disconnect?.().catch?.(() => {});
}
export function pauseAccountCopy(on: boolean) {
  set({ paused: on, ...(on ? { state: "idle" as const, waitUntil: 0 } : {}) });
  remember();
  if (!on) void runAccountCopy();
}
export async function stopAccountCopy() {
  const { backend, account } = useLibrary.getState();
  const { to } = useAccountCopy.getState();
  round++;
  set(NONE);
  remember();
  if (backend && account && to) await del(`${account.id}:${backend.storageId()}:${to.id}`, store);
}

// ---- On the second account: using the copy as its library -----------------------------------------

const BEFORE = `${NS}-before-copy`;
/** Opens a copy this account holds as its library, or (null) goes back to its own. */
export async function openCopy(ch: CopyChannel | null) {
  const { backend } = useLibrary.getState();
  if (!(backend instanceof TelegramBackend)) return;
  if (ch) {
    const { dest, channel } = settings();
    if (!isCopyOpen()) localStorage.setItem(BEFORE, JSON.stringify({ dest, channel }));
    useSettings.getState().set({ dest: "channel", channel: ch });
  } else {
    let was: any = {};
    try {
      was = JSON.parse(localStorage.getItem(BEFORE) || "{}");
    } catch {
      /* its own channel is looked for again */
    }
    localStorage.removeItem(BEFORE);
    useSettings.getState().set({ dest: was.dest || "channel", channel: was.channel });
  }
  await startTelegram(backend.client);
}
onLogout(async () => localStorage.removeItem(BEFORE));
