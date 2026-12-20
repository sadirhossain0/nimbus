// Back / forward between places on the desktop layouts (buttons, mouse side buttons, Alt+←/→).
import { create } from "zustand";
import { setUI, useUI } from "../store";

type Loc = Pick<ReturnType<typeof useUI.getState>, "tab" | "folder" | "mode" | "category" | "lb" | "lbKind" | "page">;
const locOf = (s: ReturnType<typeof useUI.getState>): Loc => ({ tab: s.tab, folder: s.folder, mode: s.mode, category: s.category, lb: s.lb, lbKind: s.lbKind, page: s.page });
const same = (a: Loc, b: Loc) => JSON.stringify(a) === JSON.stringify(b);

export const useNav = create<{ past: Loc[]; future: Loc[] }>(() => ({ past: [], future: [] }));
let applying = false;
let started = false;

export function startNavHistory() {
  if (started) return;
  started = true;
  useUI.subscribe((s, prev) => {
    if (applying || same(locOf(s), locOf(prev))) return;
    useNav.setState((n) => ({ past: [...n.past.slice(-49), locOf(prev)], future: [] }));
  });
}

function jump(to: Loc) {
  applying = true;
  setUI({ ...to, selected: [], anchor: null, query: "", searchOpen: false });
  applying = false;
}

export function navBack(): boolean {
  const { past, future } = useNav.getState();
  const to = past[past.length - 1];
  if (!to) return false;
  useNav.setState({ past: past.slice(0, -1), future: [locOf(useUI.getState()), ...future] });
  jump(to);
  return true;
}

export function navForward(): boolean {
  const { past, future } = useNav.getState();
  const to = future[0];
  if (!to) return false;
  useNav.setState({ past: [...past, locOf(useUI.getState())], future: future.slice(1) });
  jump(to);
  return true;
}
