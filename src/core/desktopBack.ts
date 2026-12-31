/**
 * The desktop apps' Back, the way a browser does it (a browser already has these, the app doesn't):
 * - Mac trackpad: swipe right with two fingers. An arrow slides in from the left edge, and letting
 *   go once it's filled goes back. A row that can still scroll left takes the swipe first.
 * - Mac: ⌘[ and ⌘← (and ⌘] for forward, when there is one).
 * - With `mouseAndAlt`: the mouse's back button and Alt+← (for a screen that doesn't handle them itself).
 * `back` returns false when there's nowhere to go back to; then nothing happens.
 */
export function installDesktopBack(back: () => boolean, opts: { forward?: () => boolean; mouseAndAlt?: boolean } = {}) {
  const desk = (window as any).NimbusDesktop as { platform?: string } | undefined;
  if (!desk || (window as any).__nimbusDesktopBack) return;
  (window as any).__nimbusDesktopBack = true;
  const mac = desk.platform === "darwin";

  if (opts.mouseAndAlt) window.addEventListener("mouseup", (e) => {
    if (e.button === 3) {
      e.preventDefault();
      back();
    }
  });

  window.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement | null;
    const typing = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
    if (e.shiftKey || e.ctrlKey) return;
    if (mac && e.metaKey && !e.altKey) {
      if (e.key === "[" || (e.key === "ArrowLeft" && !typing)) {
        e.preventDefault();
        back();
      } else if (opts.forward && (e.key === "]" || (e.key === "ArrowRight" && !typing))) {
        e.preventDefault();
        opts.forward();
      }
    } else if (opts.mouseAndAlt && e.altKey && !e.metaKey && e.key === "ArrowLeft" && !typing) {
      e.preventDefault();
      back();
    }
  });

  if (mac) installSwipe(back);
}

const FULL = 140; // px of sideways swipe for a full arrow

function installSwipe(back: () => boolean) {
  let dx = 0;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let blockedUntil = 0; // after going back, the rest of the swipe's glide is ignored
  let arrow: HTMLDivElement | null = null;
  const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  const show = (p: number) => {
    if (!arrow) {
      arrow = document.createElement("div");
      arrow.setAttribute("aria-hidden", "true");
      arrow.dataset.testid = "swipe-back";
      arrow.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>';
      Object.assign(arrow.style, {
        position: "fixed", left: "0", top: "50%", width: "44px", height: "44px", marginTop: "-22px", borderRadius: "50%",
        display: "grid", placeItems: "center", zIndex: "2147483000", pointerEvents: "none",
        background: "rgba(40,40,48,0.92)", color: "#fff", boxShadow: "0 4px 18px rgba(0,0,0,0.45)",
        transition: reduce() ? "none" : "background-color var(--go-fast), color var(--go-fast)",
      });
      document.body.appendChild(arrow);
    }
    const ready = p >= 1;
    arrow.style.transform = `translateX(${-48 + Math.min(1, p) * 64}px) scale(${ready ? 1.08 : 0.9 + 0.1 * Math.min(1, p)})`;
    arrow.style.opacity = String(Math.min(1, p * 1.4));
    arrow.style.background = ready ? "#fff" : "rgba(40,40,48,0.92)";
    arrow.style.color = ready ? "#000" : "#fff";
    arrow.dataset.ready = ready ? "1" : "";
  };
  const hide = () => {
    const a = arrow;
    arrow = null;
    if (!a) return;
    if (reduce()) return a.remove();
    a.style.transition = "transform .18s ease, opacity .18s ease";
    a.style.transform = "translateX(-48px)";
    a.style.opacity = "0";
    setTimeout(() => a.remove(), 200);
  };
  const finish = () => {
    const go = dx <= -FULL;
    dx = 0;
    hide();
    if (go && back()) blockedUntil = Date.now() + 500;
  };

  window.addEventListener("wheel", (e) => {
    if (e.ctrlKey) return; // pinch zoom
    const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.5;
    if (Date.now() < blockedUntil) {
      blockedUntil = Date.now() + 120;
      return;
    }
    if (!sideways && dx === 0) return;
    // Something under the pointer that can still scroll left (a row of cards) takes the swipe.
    if (dx === 0 && (e.deltaX >= 0 || canScrollLeft(e.target as Element | null))) return;
    dx = Math.min(0, dx + e.deltaX);
    if (dx === 0) {
      hide();
      return;
    }
    show(-dx / FULL);
    clearTimeout(quiet);
    quiet = setTimeout(finish, 140);
  }, { passive: true });
}

function canScrollLeft(el: Element | null) {
  for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
    if (n.scrollLeft > 0) {
      const o = getComputedStyle(n).overflowX;
      if (o === "auto" || o === "scroll") return true;
    }
  }
  return false;
}
