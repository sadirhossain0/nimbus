/** Upload link codes and how a link reads, with no app state (also used by the unit tests). */
import { FLAVOR } from "../config";
import { baseName } from "./meta";
import type { UploadLink } from "./types";

const RAND = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/**
 * A link's code says which app and channel it belongs to, so whichever app answers the bot knows
 * where the files go: "-1001234567890" → "n" + 1234567890 in base 36 + "_" + 10 random characters.
 * Telegram allows letters, digits, _ and - in a start link, up to 64 characters.
 */
export function makeCode(channelId: string, app: "nimbus" | "tv" = FLAVOR): string {
  const n = BigInt(channelId.replace(/^-100/, ""));
  const r = crypto.getRandomValues(new Uint8Array(10));
  return `${app === "tv" ? "t" : "n"}${n.toString(36)}_${Array.from(r, (b) => RAND[b % RAND.length]).join("")}`;
}

export function parseCode(code: string | undefined | null): { app: "nimbus" | "tv"; chatId: string } | null {
  const m = /^([nt])([0-9a-z]{1,13})_[A-Za-z0-9]{10}$/.exec(code || "");
  if (!m) return null;
  let n = BigInt(0);
  for (const ch of m[2]) n = n * BigInt(36) + BigInt(parseInt(ch, 36));
  return { app: m[1] === "t" ? "tv" : "nimbus", chatId: `-100${n}` };
}

export const linkUrl = (bot: string, code: string) => `https://t.me/${bot}?start=${code}`;

/** The name people see for a link's folder. */
export const linkLabel = (l: UploadLink) => l.n || (l.p === "/" ? "Home" : baseName(l.p));

export function linkState(l: UploadLink, now = Date.now()): "on" | "off" | "expired" {
  if (l.off) return "off";
  if (l.x && l.x <= now) return "expired";
  return "on";
}
