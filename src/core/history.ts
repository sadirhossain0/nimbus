/** Small per-device lists: recently opened files and playback positions. */
import { NS } from "../config";
const RECENT = `${NS}-recent`;
const POS = `${NS}-positions`;

function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || "") ?? fallback;
  } catch {
    return fallback;
  }
}

export function markOpened(key: string) {
  const list = read<string[]>(RECENT, []).filter((k) => k !== key);
  list.unshift(key);
  localStorage.setItem(RECENT, JSON.stringify(list.slice(0, 60)));
}

export function recentKeys(): string[] {
  return read<string[]>(RECENT, []);
}

export interface Position {
  t: number;
  d: number;
  at: number;
}

export function savePosition(key: string, t: number, d: number) {
  const all = read<Record<string, Position>>(POS, {});
  if (d && t > 5 && t < d - 10) all[key] = { t, d, at: Date.now() };
  else delete all[key];
  const entries = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 100);
  localStorage.setItem(POS, JSON.stringify(Object.fromEntries(entries)));
}

export function getPosition(key: string): Position | undefined {
  return read<Record<string, Position>>(POS, {})[key];
}

export function allPositions(): Record<string, Position> {
  return read<Record<string, Position>>(POS, {});
}

const SEARCHES = `${NS}-searches`;

export function addRecentSearch(q: string) {
  q = q.trim();
  if (q.length < 2) return;
  const list = read<string[]>(SEARCHES, []).filter((s) => s.toLowerCase() !== q.toLowerCase());
  list.unshift(q);
  localStorage.setItem(SEARCHES, JSON.stringify(list.slice(0, 10)));
}

export function recentSearches(): string[] {
  return read<string[]>(SEARCHES, []);
}

export function clearRecentSearches() {
  localStorage.removeItem(SEARCHES);
}

export function clearHistory() {
  localStorage.removeItem(RECENT);
  localStorage.removeItem(POS);
  localStorage.removeItem(SEARCHES);
}
