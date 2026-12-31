/**
 * A light tap under the finger on Android phones: something was picked, moved, deleted or skipped.
 * In the app it's the system's own touch feedback (see haptic() in MainActivity), so it follows the
 * phone's setting and does nothing on a TV; on the website it's the browser's short vibration.
 */
import { native } from "./android";

export type Touch = "tap" | "hold" | "done";
const MS: Record<Touch, number> = { tap: 8, hold: 18, done: 14 };
let last = 0;

export function haptic(kind: Touch = "tap") {
  const now = Date.now();
  if (now - last < 60) return; // one press never buzzes twice
  last = now;
  try {
    if (native) native.haptic?.(kind); // (apps installed before this existed don't have it)
    else if (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) navigator.vibrate?.(MS[kind]);
  } catch { /* no feedback, nothing lost */ }
}
