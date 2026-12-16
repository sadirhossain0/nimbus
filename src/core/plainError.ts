/**
 * Turn what Telegram, the browser or the disk throws into a sentence a person can act on.
 * Pure (no Telegram, no UI), so both apps and the tests can use it.
 */

export type ErrorKind =
  /** Telegram asked to slow down: wait `seconds`, then try again. */
  | "wait"
  /** This login is no longer valid: sign in again. */
  | "signin"
  /** No connection to Telegram right now. */
  | "offline"
  /** This device has no room left. */
  | "space"
  /** The message or file is gone from Telegram. */
  | "gone"
  /** No longer allowed into that chat or channel. */
  | "access"
  /** The file is too big for Telegram. */
  | "too-big"
  /** Anything else: the original message, tidied. */
  | "other";

export interface PlainError {
  kind: ErrorKind;
  text: string;
  /** For "wait": how long Telegram asked for. */
  seconds?: number;
}

/** The raw text of anything thrown (GramJS errors keep it in errorMessage). */
export function rawText(e: unknown): string {
  if (e == null) return "";
  if (typeof e === "string") return e;
  const x = e as any;
  return String(x.errorMessage || x.message || "") || String(e);
}

/** What to match against: the text plus the error's name ("QuotaExceededError"), which isn't shown. */
function matchText(e: unknown): string {
  const name = typeof (e as any)?.name === "string" ? (e as any).name : "";
  return name && name !== "Error" ? `${name} ${rawText(e)}` : rawText(e);
}

/** "45 seconds", "2 minutes", "1 hour 5 minutes". */
export function fmtWait(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.ceil(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `${h} hour${h === 1 ? "" : "s"}${rest ? ` ${rest} minute${rest === 1 ? "" : "s"}` : ""}`;
}

const AUTH_GONE = /AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED/;
const OFFLINE = /^timeout$|TIMEOUT|timed? ?out|Not connected|disconnected|Connection (?:closed|lost|reset)|WebSocket|socket hang up|Failed to fetch|NetworkError|network error|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|ECONNRESET|ENETUNREACH|EAI_AGAIN|You're offline|RPC_CALL_FAIL|-503/i;
const SPACE = /QuotaExceeded|quota (?:has been )?exceeded|ENOSPC|No space left|not enough (?:storage|space)|disk (?:is )?full/i;
const GONE = /MESSAGE_ID_INVALID|MESSAGE_DELETE|MESSAGE_EMPTY|MSG_ID_INVALID|no longer in Telegram|isn't in Telegram|not found in (?:Telegram|the channel)/i;
const ACCESS = /CHANNEL_PRIVATE|CHAT_FORBIDDEN|CHAT_ADMIN_REQUIRED|CHAT_WRITE_FORBIDDEN|USER_BANNED_IN_CHANNEL|CHANNEL_INVALID|PEER_ID_INVALID/;
const TOO_BIG = /FILE_PARTS_INVALID|FILE_PART_TOO_BIG|FILE_TOO_BIG|FILE_PART_SIZE_INVALID|too big for Telegram/i;

/** How long Telegram asked us to wait, if that's what this is. */
export function waitSeconds(e: unknown): number | null {
  const t = matchText(e);
  const m = /FLOOD(?:_PREMIUM)?_WAIT_(\d+)|SLOWMODE_WAIT_(\d+)|wait of (\d+) seconds/i.exec(t);
  if (m) return Number(m[1] || m[2] || m[3]);
  if (/FLOOD|Too many requests/i.test(t)) return Number((e as any)?.seconds) || 0;
  return null;
}

/** Strip the "400: ... (caused by messages.GetHistory)" wrapping GramJS puts around its codes. */
function tidy(t: string): string {
  const out = t
    .replace(/^RPCError:\s*/i, "")
    .replace(/^\d{3}:\s*/, "")
    .replace(/\s*\(caused by [^)]*\)\s*$/i, "")
    .trim();
  return out || "Something went wrong.";
}

export function plainError(e: unknown): PlainError {
  const t = matchText(e);
  const wait = waitSeconds(e);
  if (wait != null) {
    return wait > 0
      ? { kind: "wait", seconds: wait, text: `Telegram asked us to slow down for ${fmtWait(wait)}. Try again after that.` }
      : { kind: "wait", seconds: 0, text: "Telegram asked us to slow down. Try again in a few minutes." };
  }
  if (AUTH_GONE.test(t)) return { kind: "signin", text: "Your Telegram sign-in has ended (it was signed out from another device, or expired). Sign in again to carry on." };
  if (SPACE.test(t)) return { kind: "space", text: "This device is out of space. Free some up (or remove offline copies), then try again." };
  if (GONE.test(t)) return { kind: "gone", text: "This file isn't in Telegram anymore. It may have been deleted there." };
  if (ACCESS.test(t)) return { kind: "access", text: "You no longer have access to that chat or channel." };
  if (TOO_BIG.test(t)) return { kind: "too-big", text: "Telegram turned down this file: it's bigger than your account can send (2 GB, or 4 GB with Premium)." };
  if (OFFLINE.test(t)) return { kind: "offline", text: "Can't reach Telegram right now. Check your internet connection and try again." };
  return { kind: "other", text: tidy(rawText(e)) };
}

/** Just the sentence. */
export const plainText = (e: unknown) => plainError(e).text;


const signInEndedListeners = new Set<() => void>();
/** The app shows "Sign in again" when background work finds the login has ended. Returns an unsubscribe. */
export function onSignInEnded(f: () => void): () => void {
  signInEndedListeners.add(f);
  return () => void signInEndedListeners.delete(f);
}
/** Background work calls this with what it caught; only a real "login ended" answer does anything. */
export function checkSignIn(e: unknown) {
  if (plainError(e).kind === "signin") for (const f of signInEndedListeners) f();
}
