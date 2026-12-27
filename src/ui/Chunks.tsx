import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Long lists and grids (tens of thousands of files): only the slices near the screen are rendered;
 * the others keep their height as an empty block, so scrolling and the scrollbar stay right. This
 * also means only those files ask for their thumbnails.
 */

/** How far beyond the visible area slices are rendered (a screen or two either way). */
const MARGIN = "1600px 0px";

/** The element that scrolls this one (the page itself gives null). */
function scrollRoot(el: HTMLElement): Element | null {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === "auto" || o === "scroll") return p;
  }
  return null;
}

/**
 * What one item measured the last time a list like this was shown at this window size: coming back to
 * it, the page is as long as it was, so its place in the page is still the same place in the list.
 */
const known = new Map<string, number>();

function Slice({ height, eager, onSize, render }: { height: () => number; eager: boolean; onSize: (h: number) => void; render: () => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(eager);
  const size = useRef(onSize);
  size.current = onSize;
  useEffect(() => {
    const el = ref.current!;
    // A slice holding the focused item stays drawn even when it's far off screen (keyboard and
    // TV remotes can move focus faster than the page scrolls); it's let go once focus leaves it.
    let near = eager;
    const io = new IntersectionObserver(([e]) => {
      near = e.isIntersecting;
      setOn(near || el.contains(document.activeElement));
    }, { root: scrollRoot(el), rootMargin: MARGIN });
    const left = (e: FocusEvent) => { if (!near && !el.contains(e.relatedTarget as Node | null)) setOn(false); };
    io.observe(el);
    el.addEventListener("focusout", left);
    return () => { io.disconnect(); el.removeEventListener("focusout", left); };
  }, []);
  useEffect(() => {
    if (!on) return;
    const el = ref.current!;
    const ro = new ResizeObserver(() => el.offsetHeight && size.current(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [on]);
  return <div ref={ref} style={on ? undefined : { height: height() }} data-slice={on ? "on" : "off"}>{on ? render() : null}</div>;
}

/** The width of an element, kept up to date. */
export function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return width;
}

/**
 * `items` in slices of about `size`; `render` draws one slice (a list, or a grid of its own). For a
 * grid, `cols` gives the number of columns at a width, so slices are whole rows. `guess` is the height
 * of one item (a grid row divided by its columns) until a slice has been measured; `height` gives a
 * whole slice's instead, for slices that differ a lot. Lists that fit in the first two slices are
 * drawn in full straight away.
 */
export function Chunks<T>({ items, size = 48, guess, height, rev, cols, render }: {
  items: T[];
  size?: number;
  guess: number;
  /** How tall a slice is before it's measured, when `guess` per item says too little. */
  height?: (part: T[]) => number;
  /** Measured heights are forgotten when this changes (another width or picture size). */
  rev?: string;
  /** Columns at a width (measured here), or a number the caller already knows. */
  cols?: number | ((width: number) => number);
  render: (part: T[], start: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // What one item measured, and each slice's measured height (valid for this width).
  const per = useRef(guess);
  const measured = useRef(false);
  const [, redraw] = useState(0);
  const heights = useRef(new Map<number, number>());
  const measure = typeof cols === "function";
  useLayoutEffect(() => {
    if (!measure) return;
    const el = box.current!;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [measure]);
  const n = typeof cols === "number" ? Math.max(1, cols) : cols && width ? Math.max(1, cols(width)) : 1;
  const step = cols ? Math.max(n, Math.round(size / n) * n) : size;
  const widthKey = useRef("");
  if (widthKey.current !== `${n}:${rev}`) {
    widthKey.current = `${n}:${rev}`;
    heights.current = new Map();
    const before = known.get(`${guess}:${n}:${innerWidth}`);
    if (before) per.current = before;
    measured.current = false;
  }
  const slices: number[] = [];
  for (let i = 0; i < items.length; i += step) slices.push(i);
  return (
    <div ref={box} data-testid="chunks">
      {slices.map((start, i) => {
        const part = items.slice(start, start + step);
        const h = () => heights.current.get(start) ?? height?.(part) ?? Math.ceil(part.length / n) * n * per.current;
        return (
          <Slice key={`${step}:${start}`} eager={i < 2} height={h} render={() => render(part, start)}
            onSize={(px) => {
              heights.current.set(start, px);
              const one = px / (Math.ceil(part.length / n) * n), off = Math.abs(one - per.current) > 0.5;
              per.current = one;
              if (height) return;
              known.set(`${guess}:${n}:${innerWidth}`, one);
              // The first real size: the parts not drawn yet get it too, before anyone scrolls down to them.
              if (!measured.current && off) redraw((x) => x + 1);
              measured.current = true;
            }} />
        );
      })}
    </div>
  );
}
