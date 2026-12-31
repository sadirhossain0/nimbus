/**
 * Small helpers for movement, shared by both apps. Only `transform`, `opacity` and `clip-path` are
 * animated: nothing is laid out again on each frame, so it keeps up with 90, 120 and 144 Hz screens,
 * with old web views and with TVs.
 */

/** Quick to start, soft to stop: things arriving. */
export const EASE_OUT = "cubic-bezier(.22,1,.36,1)";
/** Things leaving, or sliding from one place to another. */
export const EASE_MOVE = "cubic-bezier(.3,.7,.2,1)";

/**
 * The only three speeds in both apps (milliseconds). Small answers to a finger or mouse, and anything
 * closing, are FAST; things arriving are MID; only what crosses the screen is SLOW. So closing is always
 * quicker than opening. Endless ones (spinners, progress, countdowns) keep their own time.
 */
export const FAST = 140;
export const MID = 220;
export const SLOW = 320;

/** The same for stylesheets: `transition: "opacity var(--go-fast)"`. Each app puts this on its page once. */
export const MOTION_CSS = `:root{--go-fast:${FAST}ms ${EASE_OUT};--go-mid:${MID}ms ${EASE_OUT};--go-slow:${SLOW}ms ${EASE_OUT}}`;

/** And for the ready-made parts (dialogs, menus, sheets, switches), through each app's theme. */
export const MOTION_THEME = {
  easing: { easeInOut: EASE_MOVE, easeOut: EASE_OUT, easeIn: EASE_MOVE, sharp: EASE_MOVE },
  duration: { shortest: FAST, shorter: FAST, short: MID, standard: MID, complex: SLOW, enteringScreen: MID, leavingScreen: FAST },
};

/** The person asked their system for less movement: fade in place instead. */
export const still = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export interface Box4 { x: number; y: number; w: number; h: number }

export const boxOf = (el: Element): Box4 => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};

/**
 * How a picture drawn at `full` has to be moved, scaled and cropped to cover `small` exactly as a
 * thumbnail with rounded corners does. Never stretched: the crop makes up for another shape.
 */
export function coverOf(full: Box4, small: Box4, radius = 0) {
  const k = Math.max(small.w / full.w, small.h / full.h) || 1;
  const cutX = Math.max(0, (full.w - small.w / k) / 2);
  const cutY = Math.max(0, (full.h - small.h / k) / 2);
  const x = small.x + small.w / 2 - (full.x + full.w / 2);
  const y = small.y + small.h / 2 - (full.y + full.h / 2);
  const px = (n: number) => `${Math.round(n * 100) / 100}px`;
  return {
    transform: `translate(${px(x)}, ${px(y)}) scale(${Math.round(k * 1e4) / 1e4})`,
    clipPath: `inset(${px(cutY)} ${px(cutX)} round ${px(radius / k)})`,
  };
}

/** The largest box of a shape (width / height) that fits in the middle of a screen, never above `max` wide. */
export function fitBox(ratio: number, w: number, h: number, max = Infinity): Box4 {
  const width = Math.min(w, h * ratio, max);
  return { x: (w - width) / 2, y: (h - width / ratio) / 2, w: width, h: width / ratio };
}

/** Calls back when the animation is over, also if the window was hidden meanwhile. */
export function whenDone(a: Animation | undefined, ms: number, done: () => void) {
  let over = false;
  const end = () => { if (!over) { over = true; clearTimeout(t); done(); } };
  const t = setTimeout(end, ms + 250);
  if (a) a.onfinish = a.oncancel = end;
  else end();
}

/** How many pictures a second the app really draws on this screen (60, 90, 120…), measured over a moment. */
export function drawRate(): Promise<number> {
  return new Promise((done) => {
    const gaps: number[] = [];
    let last = 0;
    const step = (t: number) => {
      if (last) gaps.push(t - last);
      last = t;
      if (gaps.length < 40) return void requestAnimationFrame(step);
      gaps.sort((a, b) => a - b);
      done(Math.round(1000 / gaps[20]));
    };
    requestAnimationFrame(step);
  });
}
