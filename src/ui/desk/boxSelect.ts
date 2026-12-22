/**
 * Drag a box over empty space to select files, as in Explorer and Finder. With Ctrl/⌘ or Shift held
 * the files are added to the selection. Near the top or bottom edge the page scrolls. Esc puts the
 * selection back as it was.
 */
import { type RefObject, useEffect } from "react";
import { setUI, ui } from "../store";

export interface Rect { left: number; top: number; right: number; bottom: number }

export const boxOf = (x1: number, y1: number, x2: number, y2: number): Rect =>
  ({ left: Math.min(x1, x2), top: Math.min(y1, y2), right: Math.max(x1, x2), bottom: Math.max(y1, y2) });

/** The files the box touches, added after `keep` (what was selected before, when adding). */
export function boxed(box: Rect, places: Map<string, Rect>, keep: string[] = []): string[] {
  const out = new Set(keep);
  for (const [key, r] of places) if (r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top) out.add(key);
  return [...out];
}

/** How far the mouse moves before it's a box rather than a click. */
const START = 5;
/** Within this many px of the edge the page scrolls, faster the closer it gets. */
const EDGE = 48;
/** Pressing on any of these isn't empty space: files drag to move, buttons press. */
const BUSY = "[data-key],[data-path],[draggable=true],button,a,input,textarea,select,[role=button],[role=menuitem],[role=slider],.MuiAlert-root,.MuiChip-root";

/** The click that follows letting go would clear the selection. */
function eatClick() {
  const eat = (e: MouseEvent) => e.stopPropagation();
  window.addEventListener("click", eat, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", eat, true), 0);
}

export function useBoxSelect(main: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = main.current;
    if (!el) return;
    let stop: (() => void) | null = null;

    const down = (e: PointerEvent) => {
      const t = e.target as Element;
      if (stop || e.button !== 0 || e.pointerType !== "mouse" || !el.querySelector("[data-testid=desk-browser]") || t.closest(BUSY)) return;
      const frame = el.getBoundingClientRect();
      if (e.clientX - frame.left >= el.clientWidth) return; // the scrollbar

      // Everything is measured from the top of the scrolled content, so scrolling doesn't move the start.
      const at = (x: number, y: number) => ({
        x: Math.max(0, Math.min(x - frame.left, el.clientWidth)) + el.scrollLeft,
        y: Math.max(0, Math.min(y - frame.top, el.clientHeight)) + el.scrollTop,
      });
      const from = at(e.clientX, e.clientY);
      const before = { selected: ui().selected, anchor: ui().anchor };
      const keep = e.ctrlKey || e.metaKey || e.shiftKey ? before.selected : [];
      // Files scrolled far away stop being drawn, so where each one was seen is remembered.
      const places = new Map<string, Rect>();
      let mouse = { x: e.clientX, y: e.clientY };
      let box: HTMLDivElement | null = null;
      let frameId = 0;

      const draw = () => {
        frameId = 0;
        if (!box) return;
        const over = mouse.y - (frame.bottom - EDGE), under = frame.top + EDGE - mouse.y;
        const by = over > 0 ? Math.min(over, EDGE * 1.5) / 3 : under > 0 ? -Math.min(under, EDGE * 1.5) / 3 : 0;
        const was = el.scrollTop;
        if (by) el.scrollTop += by;
        const to = at(mouse.x, mouse.y);
        const r = boxOf(from.x, from.y, to.x, to.y);
        Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
        for (const f of el.querySelectorAll<HTMLElement>("[data-testid=desk-browser] [data-key]")) {
          const p = f.getBoundingClientRect();
          const dx = el.scrollLeft - frame.left, dy = el.scrollTop - frame.top;
          places.set(f.dataset.key!, { left: p.left + dx, right: p.right + dx, top: p.top + dy, bottom: p.bottom + dy });
        }
        const now = boxed(r, places, keep);
        const had = ui().selected;
        if (now.length !== had.length || now.some((k, i) => k !== had[i])) setUI({ selected: now, anchor: now[now.length - 1] ?? null });
        if (el.scrollTop !== was) frameId = requestAnimationFrame(draw);
      };
      const next = () => { frameId ||= requestAnimationFrame(draw); };
      const move = (ev: PointerEvent) => {
        mouse = { x: ev.clientX, y: ev.clientY };
        if (!box) {
          if (Math.hypot(mouse.x - e.clientX, mouse.y - e.clientY) < START) return;
          box = document.createElement("div");
          box.dataset.testid = "select-box";
          Object.assign(box.style, { position: "absolute", zIndex: "5", pointerEvents: "none", border: "1px solid #4b8df8", background: "rgba(75,141,248,.16)", borderRadius: "4px" });
          el.appendChild(box);
          document.body.style.userSelect = "none";
          getSelection()?.removeAllRanges();
          (document.activeElement as HTMLElement | null)?.blur?.();
        }
        next();
      };
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || !box) return;
        ev.preventDefault();
        ev.stopPropagation();
        end();
        setUI(before);
        window.addEventListener("pointerup", eatClick, { once: true });
      };
      const up = () => {
        if (box) {
          if (frameId) { cancelAnimationFrame(frameId); draw(); }
          eatClick();
        } else if (!keep.length && ui().selected.length) {
          setUI({ selected: [], anchor: null }); // a plain click, in the margins too
        }
        end();
      };
      const end = () => {
        cancelAnimationFrame(frameId);
        box?.remove();
        box = null;
        document.body.style.userSelect = "";
        el.removeEventListener("scroll", next);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", end);
        window.removeEventListener("blur", end);
        window.removeEventListener("keydown", key, true);
        stop = null;
      };
      stop = end;
      el.addEventListener("scroll", next);
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", end);
      window.addEventListener("blur", end);
      window.addEventListener("keydown", key, true);
    };
    el.addEventListener("pointerdown", down);
    return () => {
      stop?.();
      el.removeEventListener("pointerdown", down);
    };
  }, []);
}
