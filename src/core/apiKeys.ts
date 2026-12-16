/**
 * The Telegram API ID and hash a person makes at my.telegram.org, which the app signs in with.
 * Checks their shape before Telegram sees them, and finds them in whatever was pasted: just the
 * value, or a whole block copied from the my.telegram.org page ("App api_id: 1234567",
 * "App api_hash: 0123…"), in either field.
 */

export const TELEGRAM_APPS_URL = "https://my.telegram.org/apps";

/** An API ID: a whole number of up to 10 digits (Telegram itself says whether it's real). */
export const validApiId = (s: string) => /^\d{1,10}$/.test(s.trim());
/** An API hash: 32 hexadecimal characters. */
export const validApiHash = (s: string) => /^[0-9a-f]{32}$/i.test(s.trim());

/** Why a value isn't right yet, in plain words, or "" when it's fine (or still empty). */
export function apiIdProblem(s: string): string {
  const t = s.trim();
  if (!t || validApiId(t)) return "";
  if (/\D/.test(t)) return "The API ID is only digits, like 1234567.";
  return "That's too long for an API ID. Copy the number next to “App api_id”.";
}
export function apiHashProblem(s: string): string {
  const t = s.trim();
  if (!t || validApiHash(t)) return "";
  if (/[^0-9a-f]/i.test(t)) return "The API hash is 32 letters a–f and digits. Copy it from “App api_hash”.";
  return `The API hash is 32 characters; this has ${t.length}.`;
}

/**
 * Finds an API ID and/or hash in pasted text. Labelled values ("api_id", "api_hash") win; otherwise
 * a lone 32-character hex string is the hash and a lone 4–10 digit number is the ID.
 */
export function findApiKeys(text: string): { apiId?: string; apiHash?: string } {
  const out: { apiId?: string; apiHash?: string } = {};
  // No word boundary after the value: a one-line box can run "1234567" into the next line's "App".
  const id = /api[_\s-]?id\b\W{0,5}(\d{1,10})(?!\d)/i.exec(text);
  const hash = /api[_\s-]?hash\b\W{0,5}([0-9a-f]{32})/i.exec(text);
  if (id) out.apiId = id[1];
  if (hash) out.apiHash = hash[1].toLowerCase();
  if (!out.apiHash) {
    const all = text.match(/\b[0-9a-f]{32}\b/gi) || [];
    if (all.length === 1) out.apiHash = all[0].toLowerCase();
  }
  if (!out.apiId) {
    const rest = out.apiHash ? text.replace(new RegExp(out.apiHash, "ig"), " ") : text;
    // Numbers standing alone: not part of a phone number, an address or a port (no lookbehind:
    // older TV and Safari engines can't parse it).
    const nums = [...rest.matchAll(/(^|[^\w.:+-])(\d{4,10})(?![\w.:])/g)].map((m) => m[2]);
    if (nums.length === 1) out.apiId = nums[0];
  }
  return out;
}

/**
 * The API ID and hash built into this copy of the app (the release builds get them from the
 * repository's TELEGRAM_API_ID / TELEGRAM_API_HASH secrets), so signing in needs only a phone
 * number. Null in builds without them; then people make their own, as before.
 */
export function builtInKeys(): { apiId: number; apiHash: string } | null {
  const env = ((import.meta as any).env || {}) as Record<string, string | undefined>;
  const id = String(env.VITE_TG_API_ID || "").trim();
  const hash = String(env.VITE_TG_API_HASH || "").trim().toLowerCase();
  return validApiId(id) && validApiHash(hash) ? { apiId: Number(id), apiHash: hash } : null;
}
