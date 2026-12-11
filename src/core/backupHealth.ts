/**
 * Backup health: for each folder backup (computer) and camera backup (phone), when it last finished,
 * what happened in the last few runs, and a plain verdict with what to do about it.
 *
 * Kept on this device (each device backs up its own folders). On Android the camera backup's last
 * success is also handed to the app, which shows a notification when backup has stopped for days
 * (BackupCheck.java), since a stopped backup is easy to miss when Nimbus isn't opened.
 */
import { create } from "zustand";
import { NS } from "../config";
import type { Backup, BackupStatus } from "./backup";

export interface Run {
  at: number;
  /** Files uploaded and files that failed. */
  up: number;
  failed: number;
  error?: string;
  /** Stopped to wait, e.g. for Wi-Fi. */
  hold?: string;
}
export interface Health {
  /** When it was first seen on this device (stands in for "last finished" until it has finished once). */
  since: number;
  /** Last time a run finished with everything uploaded. */
  lastOk?: number;
  runs: Run[];
}

const KEY = `${NS}-backup-health`;
const KEEP = 12;
const DAY = 86_400_000;
/** No finished backup for this long: it has stopped. */
export const STOPPED_AFTER = 3 * DAY;

function read(): Record<string, Health> {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}");
  } catch {
    return {};
  }
}

export const useHealth = create<{ byId: Record<string, Health> }>(() => ({ byId: read() }));

function write(byId: Record<string, Health>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(byId));
  } catch {
    /* private mode */
  }
  useHealth.setState({ byId });
}

/** A backup was added (or seen for the first time): start its clock. */
export function seen(id: string, now = Date.now()) {
  const byId = useHealth.getState().byId;
  if (!byId[id]) write({ ...byId, [id]: { since: now, runs: [] } });
}

export function forget(id: string) {
  const byId = { ...useHealth.getState().byId };
  delete byId[id];
  write(byId);
}

/** Record the end of a run. A run with nothing to do only moves "last finished" on. */
export function recordRun(id: string, run: Run, now = Date.now()) {
  const byId = useHealth.getState().byId;
  const h: Health = byId[id] || { since: now, runs: [] };
  const ok = !run.error && !run.hold && run.failed === 0;
  const nothing = run.up === 0 && run.failed === 0;
  // Only runs that did something, or a new problem, go in the list (waiting for Wi-Fi is checked every minute).
  const quiet = nothing && (ok || !!run.hold || (!!run.error && h.runs[0]?.error === run.error));
  const runs = quiet ? h.runs : [run, ...h.runs].slice(0, KEEP);
  write({ ...byId, [id]: { ...h, lastOk: ok ? run.at : h.lastOk, runs } });
}

export type Level = "ok" | "busy" | "waiting" | "paused" | "behind" | "stopped" | "problem";
export interface Verdict {
  level: Level;
  title: string;
  detail: string;
  /** What to do about it, if anything. */
  fix?: string;
}

export function ago(t: number, now = Date.now()) {
  const m = Math.round((now - t) / 60_000);
  if (m < 2) return "just now";
  if (m < 60) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** How a backup is doing, in words. `camera` changes the advice (a phone app can be put to sleep). */
export function verdict(b: Backup, s: BackupStatus | undefined, h: Health | undefined, camera: boolean, now = Date.now()): Verdict {
  const last = h?.lastOk;
  const finished = last ? `Last finished ${ago(last, now)}.` : "Hasn't finished yet.";
  const age = now - (last ?? h?.since ?? now);
  const sleepFix = camera
    ? "Open Nimbus now and then. If backup keeps stopping, let Nimbus run in the background: Android settings → Apps → Nimbus → Battery → Unrestricted."
    : "Backup runs while Nimbus is open on this computer. Open it now and then, or leave it running.";
  if (b.paused) return { level: "paused", title: "Paused", detail: `Nothing is backed up until you resume. ${finished}`, fix: "Tap Resume to carry on." };
  if (s?.state === "error") {
    return { level: "problem", title: "Backup can't run", detail: `${s.error || "Something went wrong."} ${finished}`, fix: s.error?.includes("allowed to see your photos") ? "Allow Nimbus to see your photos in Android's settings." : "Tap Back up now to try again." };
  }
  if (s?.state === "scanning" || s?.state === "uploading") {
    return { level: "busy", title: s.state === "scanning" ? "Looking for new files" : `Uploading ${plural(s.left, "file")}`, detail: finished };
  }
  const lastRun = h?.runs[0];
  if (lastRun?.failed && (!last || lastRun.at > last)) {
    return { level: "problem", title: `${plural(lastRun.failed, "file")} didn't upload`, detail: `${finished} They'll be tried again on the next backup.`, fix: "If it keeps happening, check Transfers for the reason." };
  }
  if (age > STOPPED_AFTER) {
    const why = s?.state === "waiting" && s.hold ? ` ${s.hold}, with ${plural(s.left, "file")} to upload.` : "";
    const fix = s?.hold === "Waiting for Wi-Fi" ? "Connect to Wi-Fi, or turn off Only on Wi-Fi to use mobile data." : sleepFix;
    return { level: "stopped", title: "Backup has stopped", detail: `${finished}${why}`, fix };
  }
  if (s?.state === "waiting") {
    return { level: age > DAY ? "behind" : "waiting", title: s.hold || "Waiting", detail: `${plural(s.left, "file")} to upload. ${finished}`, fix: s.hold === "Waiting for Wi-Fi" ? "It carries on by itself on Wi-Fi." : undefined };
  }
  if (!last && h) return { level: "waiting", title: "Starting", detail: "The first backup hasn't finished yet." };
  return { level: "ok", title: "Up to date", detail: s?.total ? `${plural(s.total, "file")} backed up. ${finished}` : finished };
}

/** Worth telling someone about without being asked. */
export const needsAttention = (v: Verdict) => v.level === "stopped" || v.level === "problem";
