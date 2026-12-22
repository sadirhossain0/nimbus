/** The shapes behind boxSelect.ts, on their own so they can be tested without a browser. */
export interface Rect { left: number; top: number; right: number; bottom: number }

export const boxOf = (x1: number, y1: number, x2: number, y2: number): Rect =>
  ({ left: Math.min(x1, x2), top: Math.min(y1, y2), right: Math.max(x1, x2), bottom: Math.max(y1, y2) });

/** The files the box touches, added after `keep` (what was selected before, when adding). */
export function boxed(box: Rect, places: Map<string, Rect>, keep: string[] = []): string[] {
  const out = new Set(keep);
  for (const [key, r] of places) if (r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top) out.add(key);
  return [...out];
}
