/** Where a photo is on the page behind the viewer, so it can grow out of its thumbnail and go back into it. */
let tapped = { x: 0, y: 0 };

/** Called as a photo opens: the same photo can be on the page twice, and it leaves from the one pressed. */
export function rememberTap() {
  const e = window.event as MouseEvent | undefined;
  if (e && "clientX" in e && (e.clientX || e.clientY)) tapped = { x: e.clientX, y: e.clientY };
}

const onScreen = (r: DOMRect) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;

/** The photo's thumbnail on the page, if it's drawn and in view (`reveal`: scrolled into view when it's drawn but off screen). */
export function thumbnailOf(key: string, reveal = false): HTMLImageElement | null {
  const all = [...document.querySelectorAll<HTMLElement>("[data-pic]")].filter((e) => e.dataset.pic === key)
    .map((e) => (e instanceof HTMLImageElement ? e : e.querySelector("img"))).filter((i): i is HTMLImageElement => !!i && i.naturalWidth > 0);
  const far = (i: Element) => { const r = i.getBoundingClientRect(); return Math.hypot(r.left + r.width / 2 - tapped.x, r.top + r.height / 2 - tapped.y); };
  let seen = all.filter((i) => onScreen(i.getBoundingClientRect()));
  if (!seen.length && reveal && all[0]) {
    all[0].scrollIntoView({ block: "center", inline: "nearest" });
    seen = all.filter((i) => onScreen(i.getBoundingClientRect()));
  }
  return seen.sort((a, b) => far(a) - far(b))[0] || null;
}

/** The rounded corners a thumbnail is cut to (its own, or those of the box around it). */
export function cornerOf(img: HTMLElement) {
  for (let e: HTMLElement | null = img, n = 0; e && n < 3; e = e.parentElement, n++) {
    const r = parseFloat(getComputedStyle(e).borderTopLeftRadius);
    if (r) return r;
  }
  return 0;
}
