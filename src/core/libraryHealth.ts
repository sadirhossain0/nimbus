/**
 * Library health, in a few lines: is Telegram reachable, are the backups going, are the files whole.
 * Plain functions of the app's state, so they're tested without a screen.
 */
import { ago, needsAttention, type Verdict } from "./backupHealth";

export type Tone = "ok" | "busy" | "warn" | "bad";
export interface Line {
  tone: Tone;
  title: string;
  detail: string;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function telegramLine(s: { demo: boolean; offline: boolean; syncing: boolean; error: string; lastSync: number }, now = Date.now()): Line {
  if (s.demo) return { tone: "ok", title: "Demo library", detail: "Nothing here is stored in Telegram." };
  if (s.offline) return { tone: "warn", title: "Offline", detail: "Showing the saved list. Only files kept on this device open until you're back online." };
  if (s.error) return { tone: "bad", title: "Can't reach Telegram", detail: s.error.replace(/^Sync failed:\s*/, "") };
  if (s.syncing) return { tone: "busy", title: "Checking Telegram…", detail: s.lastSync ? `Last checked ${ago(s.lastSync, now)}.` : "Getting your file list." };
  if (s.lastSync) return { tone: "ok", title: "Connected to Telegram", detail: `File list checked ${ago(s.lastSync, now)}.` };
  return { tone: "busy", title: "Connecting to Telegram…", detail: "" };
}

/** The worst backup first; null when there are none. */
export function backupsLine(list: { name: string; v: Verdict }[]): Line | null {
  if (!list.length) return null;
  const more = (n: number) => (n > 1 ? ` (and ${plural(n - 1, "other")})` : "");
  const bad = list.filter((x) => needsAttention(x.v));
  if (bad.length) return { tone: "bad", title: `${bad[0].name}: ${bad[0].v.title}${more(bad.length)}`, detail: bad[0].v.fix || bad[0].v.detail };
  const behind = list.filter((x) => x.v.level === "behind" || x.v.level === "paused");
  if (behind.length) return { tone: "warn", title: `${behind[0].name}: ${behind[0].v.title}${more(behind.length)}`, detail: behind[0].v.fix || behind[0].v.detail };
  const busy = list.find((x) => x.v.level === "busy" || x.v.level === "waiting");
  if (busy) return { tone: "busy", title: `${busy.name}: ${busy.v.title}`, detail: busy.v.detail };
  return { tone: "ok", title: list.length === 1 ? `${list[0].name} is up to date` : `All ${list.length} backups are up to date`, detail: list.length === 1 ? list[0].v.detail : "" };
}

export function filesLine(s: { missing: number; dupCount: number; dupSize: string }): Line {
  if (s.missing) {
    return { tone: "bad", title: `${plural(s.missing, "file")} ${s.missing === 1 ? "is" : "are"} missing parts`, detail: "Re-upload the originals to repair them." + (s.dupCount ? ` Also ${plural(s.dupCount, "duplicate")} (${s.dupSize}).` : "") };
  }
  if (s.dupCount) return { tone: "warn", title: `${plural(s.dupCount, "duplicate")} using ${s.dupSize}`, detail: "Every file is complete. Review the copies and delete the ones you don't need." };
  return { tone: "ok", title: "Every file is complete", detail: "No missing parts and no duplicates." };
}
