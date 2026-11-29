/** Watch progress kept on this device (finished videos included); synced to Telegram by the player. */
import { NS } from "@config";
import { create } from "zustand";

export interface Progress {
  /** Position and duration (s), when it was saved (ms). */
  t: number;
  d: number;
  at: number;
}

const KEY = `${NS}-watch`;

function load(): Record<string, Progress> {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}");
  } catch {
    return {};
  }
}

export const useProgress = create<{ all: Record<string, Progress> }>(() => ({ all: load() }));

export function saveLocalProgress(key: string, t: number, d: number) {
  const all = { ...useProgress.getState().all, [key]: { t, d, at: Date.now() } };
  const kept = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 500));
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    /* storage full: still kept in memory */
  }
  useProgress.setState({ all: kept });
}

export function clearLocalProgress(key: string) {
  const all = { ...useProgress.getState().all };
  delete all[key];
  localStorage.setItem(KEY, JSON.stringify(all));
  useProgress.setState({ all });
}
