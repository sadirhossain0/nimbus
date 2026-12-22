import { Box, Button, ButtonBase, LinearProgress, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { FinishWatch, Job, Pace, finishedText, summarize, worthNotifyingAll } from "../core/activity";
import { native } from "../core/android";
import { useAccountCopy } from "../core/accountCopy";
import { useBackups } from "../core/backup";
import { useCopyJobs } from "../core/chatCopy";
import { fmtWait } from "../core/plainError";
import { useTransfers } from "../core/transfers";
import { APP_NAME, NS } from "../config";
import { go, notify, useUI } from "./store";

/** When each backup round started (backups don't record it). */
const backupStarts = new Map<string, number>();

/** Everything long-running, as jobs. Vault files are never named. */
export function currentJobs(): Job[] {
  const jobs: Job[] = [];
  for (const t of useTransfers.getState().transfers) {
    if (t.status !== "running" && t.status !== "queued" && t.status !== "paused") continue;
    const name = t.vault ? "a private file" : t.name;
    const up = t.kind === "upload";
    jobs.push({
      id: `t:${t.id}`, unit: "bytes", done: t.done, total: t.size || undefined, startedAt: t.started, paused: t.status === "paused",
      label: `${up ? "Uploading" : "Downloading"} ${name}`,
      batch: up ? "upload" : "download", batchLabel: (n) => `${n} files ${up ? "uploaded" : "downloaded"}`,
      doneLabel: `${t.vault ? "Private file" : t.name} ${up ? "uploaded" : "downloaded"}`,
    });
  }
  for (const j of useCopyJobs.getState().jobs) {
    if (j.state === "done" || j.state === "error") continue;
    jobs.push({
      id: `c:${j.id}`, unit: "items", done: j.copied + j.skipped, total: j.total, startedAt: j.createdAt, paused: j.state === "paused",
      waitUntil: j.state === "waiting" ? j.waitUntil : undefined,
      label: `Copying from ${j.title}`, doneLabel: `Copy from ${j.title} finished`,
    });
  }
  const { list, status } = useBackups.getState();
  for (const b of list) {
    const s = status[b.id];
    if (!s || (s.state !== "uploading" && s.state !== "scanning")) {
      backupStarts.delete(b.id);
      continue;
    }
    if (!backupStarts.has(b.id)) backupStarts.set(b.id, Date.now());
    jobs.push({
      id: `b:${b.id}`, unit: "items", done: s.total - s.left, total: s.state === "scanning" ? undefined : s.total, startedAt: backupStarts.get(b.id)!,
      label: `Backing up ${b.name}`, doneLabel: `${b.name} backed up`,
    });
  }
  const c = useAccountCopy.getState();
  // (Not for the few new files that follow along every day.)
  if (!c.paused && (c.state === "copying" || c.state === "waiting") && c.left >= 100) jobs.push({
    id: "a:copy", unit: "items", done: c.done, total: c.done + c.left, startedAt: c.since, waitUntil: c.waitUntil || undefined,
    label: "Copying to your second account", doneLabel: "Second account's copy is up to date",
  });
  return jobs;
}

/** How a job that left the list ended. */
function ended(id: string): "done" | "failed" | "stopped" | "running" {
  const [kind, key] = [id.slice(0, 1), id.slice(2)];
  if (kind === "t") {
    const h = useTransfers.getState().history.find((t) => t.id === key);
    return h?.status === "done" ? "done" : h?.status === "error" ? "failed" : "stopped";
  }
  if (kind === "c") {
    const j = useCopyJobs.getState().jobs.find((x) => x.id === key);
    return j?.state === "done" ? "done" : j?.state === "error" ? "failed" : "stopped";
  }
  // Backups run on their own, again and again: never announce a round.
  return "stopped";
}

const paces = new Map<string, Pace>();
function leftFor(j: Job, now: number) {
  let p = paces.get(j.id);
  if (!p) paces.set(j.id, (p = new Pace()));
  p.add(now, j.done);
  return p.secondsLeft(j, now);
}

/** The running jobs and their one-line summary, refreshed every second while anything runs. */
export function useActivity() {
  const [, tick] = useState(0);
  // Re-render when any of the three change.
  useTransfers((s) => s.transfers);
  useCopyJobs((s) => s.jobs);
  useBackups((s) => s.status);
  useAccountCopy((s) => s.left);
  const jobs = currentJobs();
  const busy = jobs.length > 0;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);
  const now = Date.now();
  for (const id of paces.keys()) if (!jobs.some((j) => j.id === id)) paces.delete(id);
  const left = new Map(jobs.map((j) => [j.id, leftFor(j, now)]));
  return { jobs, summary: summarize(jobs, now, (j) => left.get(j.id) ?? null) };
}

/** Whether the system can show "finished" notifications, and a way to ask. */
const ASKED = `${NS}-asked-notify`;
function notifyState(): "on" | "ask" | "off" {
  if (native) {
    if (native.notifyAllowed?.()) return "on";
    // Android only shows its question once or twice; after a "no", stop offering the button.
    let asked = false;
    try {
      asked = !!localStorage.getItem(ASKED);
    } catch {}
    return native.askNotify && !asked ? "ask" : "off";
  }
  if (typeof Notification === "undefined") return "off";
  return Notification.permission === "granted" ? "on" : Notification.permission === "default" ? "ask" : "off";
}
function askToNotify() {
  try {
    localStorage.setItem(ASKED, "1");
  } catch {}
  if (native) native.askNotify?.();
  else if (typeof Notification !== "undefined") void Notification.requestPermission();
}
function systemNotify(text: string) {
  if (native?.notifyDone) return native.notifyDone(APP_NAME, text);
  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    const n = new Notification(APP_NAME, { body: text, tag: "nimbus-finished" });
    n.onclick = () => {
      window.focus();
      go("transfers");
      n.close();
    };
  }
}

/** Says when long jobs finish: a system notification when the app is in the background, otherwise a message in the app. */
export function useFinishNotices() {
  const watch = useRef(new FinishWatch());
  useEffect(() => {
    const check = () => {
      const done = watch.current.update(currentJobs(), ended);
      if (!worthNotifyingAll(done, Date.now(), document.hidden)) return;
      const text = finishedText(done);
      if (document.hidden) systemNotify(text);
      else notify(text);
    };
    check();
    const subs = [useTransfers.subscribe(check), useCopyJobs.subscribe(check), useBackups.subscribe(check)];
    return () => subs.forEach((u) => u());
  }, []);
}

/** The one line that shows what's running, on every screen. Opens Transfers. */
export function ActivityLine({ variant }: { variant: "bar" | "sidebar" }) {
  const { jobs, summary } = useActivity();
  const tab = useUI((s) => s.tab);
  const [, setAsked] = useState(0);
  const show = !!summary && !(variant === "bar" && tab === "transfers");
  // The phone's floating buttons sit above this line: tell them how tall it is.
  useEffect(() => {
    if (variant !== "bar") return;
    document.documentElement.style.setProperty("--activity-h", show ? "40px" : "0px");
    return () => document.documentElement.style.setProperty("--activity-h", "0px");
  }, [show, variant]);
  if (!show || !summary) return null;
  const longest = Math.max(...jobs.map((j) => Date.now() - j.startedAt));
  const ask = notifyState() === "ask" && longest > 10_000;
  return (
    <Box data-testid="activity-line" sx={variant === "bar" ? { borderBottom: 1, borderColor: "divider" } : { mb: 1, borderRadius: 2, bgcolor: "action.hover", overflow: "hidden" }}>
      <Box sx={{ display: "flex", alignItems: "center", maxWidth: 720, mx: "auto" }}>
        <ButtonBase onClick={() => go("transfers")} aria-label={`${summary.text}. Open Transfers`} sx={{ flex: 1, minWidth: 0, justifyContent: "flex-start", px: 2, height: variant === "bar" ? 37 : 52 }}>
          {variant === "bar" ? (
            <Typography variant="body2" noWrap sx={{ fontWeight: 600, color: "text.secondary" }}>
              {summary.text}
              {summary.waitSeconds != null && <WaitFor seconds={summary.waitSeconds} />}
            </Typography>
          ) : (
            <Box sx={{ minWidth: 0, textAlign: "left" }}>
              <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>{summary.head}</Typography>
              <Typography variant="caption" noWrap component="div" sx={{ color: "text.secondary" }}>
                {summary.waitSeconds != null ? <>Telegram asked to wait {fmtWait(summary.waitSeconds)}</> : summary.detail || "Starting…"}
              </Typography>
            </Box>
          )}
        </ButtonBase>
        {ask && (
          <Button size="small" sx={{ mr: 1, flexShrink: 0, textTransform: "none" }} data-testid="activity-ask-notify"
            onClick={() => { askToNotify(); setAsked((n) => n + 1); }}>
            Tell me when done
          </Button>
        )}
      </Box>
      <LinearProgress variant={summary.fraction == null ? "indeterminate" : "determinate"} value={(summary.fraction ?? 0) * 100} sx={{ height: 3 }}
        aria-label="Progress of everything running" />
    </Box>
  );
}

function WaitFor({ seconds }: { seconds: number }) {
  return <> · Telegram asked to wait {fmtWait(seconds)}</>;
}

