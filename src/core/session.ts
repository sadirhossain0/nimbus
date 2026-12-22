/** Telegram login session (in the system's protected storage where the app has one) and backend start-up. */
import { Api } from "telegram";
import { backOnline, cachedAccount, connect, disconnect, goOffline, keepAccount, useLibrary } from "./library";
import { holdCalls } from "./holdCalls";
import { wipeOffline } from "./offline";
import { DemoBackend } from "./demoBackend";
import { settings, useSettings } from "./settings";
import { findOrCreateChannel, makeClient, TelegramBackend } from "./telegramBackend";
import type { Account } from "./types";
import { NS } from "../config";
import { readSecret, removeSecret, writeSecret } from "./secureStore";

const KEY = `${NS}-telegram`;

export interface StoredSession {
  apiId: number;
  apiHash: string;
  session: string;
}

export function storedSession(): StoredSession | null {
  try {
    return JSON.parse(readSecret(KEY) || "null");
  } catch {
    return null;
  }
}

export function saveSession(s: StoredSession) {
  writeSecret(KEY, JSON.stringify(s));
}

export function clearSession() {
  removeSecret(KEY);
}

export const isDemo = () => localStorage.getItem(`${NS}-mode`) === "demo";

export async function startDemo() {
  localStorage.setItem(`${NS}-mode`, "demo");
  await connect(new DemoBackend());
}

/** Connect with a logged-in client: make sure the storage channel exists, then sync. */
export async function startTelegram(client: any, offline = false) {
  localStorage.setItem(`${NS}-mode`, "telegram");
  const s = settings();
  let channel = s.channel;
  if (s.dest === "channel" && !channel) {
    if (offline) throw new Error("No internet connection.");
    channel = await findOrCreateChannel(client);
    useSettings.getState().set({ channel });
  }
  const backend = new TelegramBackend(client, s.dest, channel);
  if (offline) await connect(backend, { offline: true, account: cachedAccount()! });
  else await connect(backend);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
}

/** Errors that really mean "this login is no longer valid" (as opposed to no internet). */
const AUTH_GONE = /AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED/;

/** Keep trying to reconnect after an offline start. */
function watchConnection(client: any) {
  let busy = false;
  const attempt = async () => {
    if (busy || !useLibrary.getState().offline) return;
    busy = true;
    try {
      await withTimeout(client.connect(), 15000);
      await withTimeout(client.invoke(new Api.updates.GetState()), 15000);
      backOnline();
    } catch {
      /* still offline */
    } finally {
      busy = false;
    }
  };
  window.addEventListener("online", attempt);
  const timer = setInterval(() => (useLibrary.getState().offline ? attempt() : clearInterval(timer)), 30000);
}

/**
 * Opens the saved library at once and connects behind it, so a start doesn't wait for Telegram.
 * What needs Telegram meanwhile (the sync, playing, changes) waits for the connection. If there's
 * none, the app goes offline; if the login has ended, the saved list closes and sign-in shows.
 */
async function openSaved(client: any, account: Account) {
  localStorage.setItem(`${NS}-mode`, "telegram");
  const { dest, channel } = settings();
  const backend = new TelegramBackend(client, dest, channel);
  const mine = () => (useLibrary.getState().backend as TelegramBackend | null)?.client === client;
  let opened: () => void;
  const shown = new Promise<void>((ok) => (opened = ok));
  const link = holdCalls(client, async (invoke) => {
    try {
      await withTimeout(client.connect(), 12000);
      await withTimeout(invoke(new Api.updates.GetState()), 12000);
    } catch (e: any) {
      await shown;
      if (mine()) {
        if (AUTH_GONE.test(String(e?.errorMessage || e?.message))) endSession();
        else {
          goOffline();
          watchConnection(client);
        }
      }
      throw e;
    }
  });
  link.then(async () => {
    // The name may have changed; and never keep showing another account's list.
    const me = await backend.account();
    if (!mine()) return;
    if (me.id !== account.id) return startTelegram(client);
    keepAccount(me);
  }).catch(() => {});
  try {
    await connect(backend, { account });
  } finally {
    opened!();
  }
}

/** Resume the previous session on app start. Returns false when the user has to log in. */
export async function restore(): Promise<boolean> {
  if (isDemo()) {
    await startDemo();
    return true;
  }
  const s = storedSession();
  if (!s?.session) return false;
  const client = makeClient(s.apiId, s.apiHash, s.session);
  const account = cachedAccount();
  const { dest, channel } = settings();
  if (navigator.onLine !== false && account && (dest === "saved" || channel)) {
    await openSaved(client, account);
    return true;
  }
  // The phone already knows it has no network: open the saved library at once.
  let online = navigator.onLine !== false;
  if (online) try {
    await withTimeout(client.connect(), 12000);
    await withTimeout(client.invoke(new Api.updates.GetState()), 12000);
  } catch (e: any) {
    // Only a real "login revoked" answer logs you out; no internet just means offline mode.
    if (AUTH_GONE.test(String(e?.errorMessage || e?.message))) {
      clearSession();
      return false;
    }
    online = false;
  }
  if (!online) {
    if (!cachedAccount()) throw new Error("No internet connection. Connect once to load your library.");
    await startTelegram(client, true);
    watchConnection(client);
    return true;
  }
  await startTelegram(client);
  return true;
}

/** Switch storage destination (channel / Saved Messages) and re-sync. */
export async function switchDestination(dest: "channel" | "saved") {
  const { backend } = useLibrary.getState();
  useSettings.getState().set({ dest });
  if (backend instanceof TelegramBackend) await startTelegram(backend.client);
}

const logoutHooks: (() => Promise<void>)[] = [];
/** Run on sign-out (features that keep things on this device register here, so they stay out of apps that don't use them). */
export const onLogout = (f: () => Promise<void>) => void logoutHooks.push(f);

/**
 * The Telegram login has ended on its own (signed out elsewhere, or expired): forget it and go back
 * to sign-in, keeping files kept offline. They're stored per account, so signing in again with the
 * same account finds them, and another account doesn't see them.
 */
export function endSession() {
  clearSession();
  disconnect();
}

export async function logout() {
  const { backend } = useLibrary.getState();
  try {
    if (backend && !useLibrary.getState().offline) await withTimeout(backend.logout(), 10000);
  } catch {
    /* already logged out */
  }
  clearSession();
  localStorage.removeItem(`${NS}-mode`);
  localStorage.removeItem(`${NS}-account`);
  await wipeOffline().catch(() => {});
  for (const f of logoutHooks) await f().catch(() => {});
  useSettings.getState().set({ channel: undefined });
  disconnect();
}
