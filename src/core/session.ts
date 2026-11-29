/** Telegram login session (kept in this browser) and backend start-up. */
import { connect, disconnect, useLibrary } from "./library";
import { DemoBackend } from "./demoBackend";
import { settings, useSettings } from "./settings";
import { findOrCreateChannel, makeClient, TelegramBackend } from "./telegramBackend";

const KEY = "nimbus-telegram";

export interface StoredSession {
  apiId: number;
  apiHash: string;
  session: string;
}

export function storedSession(): StoredSession | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "null");
  } catch {
    return null;
  }
}

export function saveSession(s: StoredSession) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export function clearSession() {
  localStorage.removeItem(KEY);
}

export const isDemo = () => localStorage.getItem("nimbus-mode") === "demo";

export async function startDemo() {
  localStorage.setItem("nimbus-mode", "demo");
  await connect(new DemoBackend());
}

/** Connect with a logged-in client: make sure the storage channel exists, then sync. */
export async function startTelegram(client: any) {
  localStorage.setItem("nimbus-mode", "telegram");
  const s = settings();
  let channel = s.channel;
  if (s.dest === "channel" && !channel) {
    channel = await findOrCreateChannel(client);
    useSettings.getState().set({ channel });
  }
  await connect(new TelegramBackend(client, s.dest, channel));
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
  await client.connect();
  if (!(await client.checkAuthorization())) {
    clearSession();
    return false;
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

export async function logout() {
  const { backend } = useLibrary.getState();
  try {
    await backend?.logout();
  } catch {
    /* already logged out */
  }
  clearSession();
  localStorage.removeItem("nimbus-mode");
  useSettings.getState().set({ channel: undefined });
  disconnect();
}
