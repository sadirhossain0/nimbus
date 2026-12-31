/**
 * Pull down to refresh, on phones: from the very top of a screen, a circle follows the finger and the
 * library is read again when it's pulled far enough. It only listens (the page scrolls as always) and
 * only moves and fades. Sideways swipes, a second finger and anything open on top are left alone.
 */
import { RefreshRounded } from "@mui/icons-material";
import { Box } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { haptic } from "../core/haptics";
import { sync, useLibrary } from "../core/library";
import { EASE_OUT, FAST, MID, still } from "../core/motion";

/** How far the finger goes before letting go refreshes, and where the circle waits meanwhile. */
const FAR = 110, REST = 64, SIZE = 40;
/** On top of the page (or with its own idea of a downward pull). */
const ABOVE = ".MuiModal-root, [role=dialog], [data-nav-layer], [data-no-pull], input, textarea";

/** Reads the library again; when that's already happening, waits for it instead of asking twice. */
async function refresh() {
  if (!useLibrary.getState().syncing) return sync();
  await new Promise<void>((done) => {
    const stop = useLibrary.subscribe((s) => { if (!s.syncing) { stop(); done(); } });
  });
}

const innerScroll = (el: Element | null) => {
  for (let e = el; e && e !== document.body; e = e.parentElement) if (e.scrollTop > 0) return true;
  return false;
};

export function PullRefresh({ on }: { on: boolean }) {
  const dot = useRef<HTMLDivElement>(null);
  const icon = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    if (!on) return;
    let from: { x: number; y: number; id: number } | null = null, pulling = false, far = 0;
    const place = (y: number, seen: number, ms = 0) => {
      const el = dot.current;
      if (!el) return;
      el.style.transition = ms && !still() ? `transform ${ms}ms ${EASE_OUT}, opacity ${ms}ms ${EASE_OUT}` : "none";
      el.style.transform = `translateY(${y}px)`;
      el.style.opacity = String(seen);
    };
    const away = () => place(0, 0, FAST);
    const start = (e: TouchEvent) => {
      const t = e.touches[0];
      if (pulling && e.touches.length > 1) { pulling = false; away(); }
      from = null;
      if (working.current || e.touches.length !== 1 || window.scrollY > 0) return;
      const el = e.target instanceof Element ? e.target : null;
      if (document.querySelector(".MuiModal-root:not([aria-hidden=true])") || el?.closest(ABOVE) || innerScroll(el)) return;
      from = { x: t.clientX, y: t.clientY, id: t.identifier };
      far = 0;
    };
    const move = (e: TouchEvent) => {
      if (!from) return;
      const t = [...e.touches].find((x) => x.identifier === from!.id);
      if (!t) return;
      const dx = t.clientX - from.x, dy = t.clientY - from.y;
      if (!pulling) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (dy <= 0 || Math.abs(dx) > dy || window.scrollY > 0) { from = null; return; }
        pulling = true;
      }
      const was = far;
      far = Math.max(0, dy);
      // Follows the finger at first, then gives way less and less.
      const y = REST * 1.5 * (1 - Math.exp(-far / FAR));
      place(y, Math.min(1, far / (FAR * 0.6)));
      if (icon.current) icon.current.style.transform = `rotate(${Math.min(1, far / FAR) * 270}deg)`;
      if (dot.current) dot.current.dataset.ready = String(far >= FAR);
      if (was < FAR && far >= FAR) haptic("tap");
    };
    const end = (e: TouchEvent) => {
      if (!pulling) { from = null; return; }
      pulling = false;
      from = null;
      if (e.type === "touchcancel" || far < FAR) return away();
      working.current = true;
      setBusy(true);
      place(REST, 1, MID);
      // Seen for a moment even when it's quick, so it's clear that it did something.
      Promise.all([refresh().catch(() => {}), new Promise((r) => setTimeout(r, 600))]).then(() => {
        working.current = false;
        if (!alive.current) return;
        setBusy(false);
        away();
      });
    };
    const o = { passive: true } as const;
    addEventListener("touchstart", start, o);
    addEventListener("touchmove", move, o);
    addEventListener("touchend", end, o);
    addEventListener("touchcancel", end, o);
    return () => {
      removeEventListener("touchstart", start);
      removeEventListener("touchmove", move);
      removeEventListener("touchend", end);
      removeEventListener("touchcancel", end);
      if (pulling) away();
    };
  }, [on]);

  return (
    <Box ref={dot} data-testid="pull-refresh" data-busy={busy} role="status" aria-label={busy ? "Refreshing" : undefined}
      sx={{ position: "fixed", top: `calc(env(safe-area-inset-top, 0px) - ${SIZE}px)`, left: "50%", ml: `${-SIZE / 2}px`, width: SIZE, height: SIZE, zIndex: 1040, borderRadius: "50%", opacity: 0,
        pointerEvents: "none", display: "grid", placeItems: "center", bgcolor: "background.paper", color: "text.secondary", border: 1, borderColor: "divider", boxShadow: "0 4px 14px rgba(0,0,0,.28)",
        "&[data-ready=true], &[data-busy=true]": { color: "primary.main" },
        "&[data-busy=true] svg": { animation: "pullSpin .8s linear infinite" }, "@keyframes pullSpin": { to: { transform: "rotate(360deg)" } } }}>
      <Box ref={icon} sx={{ display: "grid" }}><RefreshRounded sx={{ fontSize: 24 }} /></Box>
    </Box>
  );
}
