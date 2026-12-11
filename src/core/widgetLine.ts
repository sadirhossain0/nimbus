/**
 * The one line Nimbus's Android home-screen widget shows. The widget is only redrawn while the app
 * runs, so times are written as clock times ("today 14:05"), never "2 hours ago", which would go stale.
 */
import { needsAttention, type Verdict } from "./backupHealth";

export interface WidgetBackup {
  name: string;
  camera: boolean;
  v: Verdict;
  lastOk?: number;
}

function when(t: number, now: number) {
  const d = new Date(t), n = new Date(now);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === n.toDateString()) return `today ${time}`;
  const y = new Date(now - 86_400_000);
  if (d.toDateString() === y.toDateString()) return `yesterday ${time}`;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function widgetLine(backups: WidgetBackup[], files: number, now = Date.now()): string {
  const label = (b: WidgetBackup) => (b.camera ? "Camera backup" : b.name);
  const bad = backups.find((b) => needsAttention(b.v));
  if (bad) return `${label(bad)}: ${bad.v.title}`;
  const busy = backups.find((b) => b.v.level === "busy");
  if (busy) return `${label(busy)}: ${busy.v.title}`;
  const behind = backups.find((b) => b.v.level === "behind");
  if (behind) return `${label(behind)}: ${behind.v.title}`;
  const last = Math.max(0, ...backups.map((b) => b.lastOk || 0));
  if (last) return `Backed up ${when(last, now)}`;
  if (backups.length) return "Backup hasn't finished yet";
  if (files > 0) return `${files.toLocaleString()} file${files === 1 ? "" : "s"} on Telegram`;
  return "";
}
