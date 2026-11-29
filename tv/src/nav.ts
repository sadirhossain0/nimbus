/**
 * Screens are a stack kept in step with the browser history, so every kind of Back works:
 * the remote's Back, Esc, the browser's back button and Android's back gesture.
 */
import { create } from "zustand";
import type { Cat } from "./model";

export type Route =
  | { name: "home" }
  | { name: "browse"; cat: Cat }
  | { name: "title"; id: string }
  | { name: "search" }
  | { name: "settings" }
  | { name: "add"; cat?: Cat }
  | { name: "player"; titleId: string; key: string; fromStart?: boolean };

export const useNav = create<{ stack: Route[] }>(() => ({ stack: [{ name: "home" }] }));
const S = () => useNav.getState().stack;

export const current = () => S()[S().length - 1];

export function installHistory() {
  history.replaceState({ d: 0 }, "");
  window.addEventListener("popstate", (e) => {
    const d = typeof e.state?.d === "number" ? e.state.d : 0;
    if (d + 1 < S().length) useNav.setState({ stack: S().slice(0, d + 1) });
  });
}

export function go(r: Route) {
  useNav.setState({ stack: [...S(), r] });
  history.pushState({ d: S().length - 1 }, "");
}

export function replace(r: Route) {
  useNav.setState({ stack: [...S().slice(0, -1), r] });
}

/** Top-level sections (rail / tabs): Home, or Home + one section. */
export function section(r: Route) {
  const len = S().length;
  if (r.name === "home") {
    if (len > 1) history.go(-(len - 1));
    return;
  }
  if (len === 1) return go(r);
  useNav.setState({ stack: [S()[0], r] });
  if (len > 2) history.go(-(len - 2));
}

/** Returns false when already on Home. */
export function back(): boolean {
  if (S().length <= 1) return false;
  history.back();
  return true;
}
