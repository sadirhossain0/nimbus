// Mouse selection for the desktop layouts: click, Ctrl/⌘-click, Shift-click, right-click.
import type { CloudFile } from "../../core/types";
import { setUI, ui } from "../store";

/** The files currently on screen, in order (for Select all and Shift ranges). */
let visible: CloudFile[] = [];
export const setVisible = (list: CloudFile[]) => void (visible = list);
export const getVisible = () => visible;

export const coarse = () => matchMedia("(pointer: coarse)").matches;

export function selectClick(e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }, f: CloudFile, list = visible, toggle = false) {
  const { selected, anchor } = ui();
  if (e.shiftKey && anchor) {
    const a = list.findIndex((x) => x.key === anchor);
    const b = list.findIndex((x) => x.key === f.key);
    if (a >= 0 && b >= 0) {
      const range = list.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.key);
      return setUI({ selected: e.metaKey || e.ctrlKey ? [...new Set([...selected, ...range])] : range });
    }
  }
  if (toggle || e.metaKey || e.ctrlKey) {
    return setUI({ selected: selected.includes(f.key) ? selected.filter((k) => k !== f.key) : [...selected, f.key], anchor: f.key });
  }
  setUI({ selected: [f.key], anchor: f.key });
}

export function openContext(e: React.MouseEvent, f: CloudFile) {
  e.preventDefault();
  e.stopPropagation();
  const { selected } = ui();
  const keys = selected.includes(f.key) ? selected : [f.key];
  if (!selected.includes(f.key)) setUI({ selected: [f.key], anchor: f.key });
  setUI({ ctx: { x: e.clientX, y: e.clientY, keys } });
}

export function clearSelection() {
  setUI({ selected: [], anchor: null });
}
