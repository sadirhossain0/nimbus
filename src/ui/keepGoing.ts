/** Android: tells the app shell about running jobs, so they go on in the background (KeepGoing.java). */
import { useEffect } from "react";
import { summarize } from "../core/activity";
import { native } from "../core/android";
import { useAccountCopy } from "../core/accountCopy";
import { useBackups } from "../core/backup";
import { useCopyJobs } from "../core/chatCopy";
import { steadyTimers } from "../core/steadyTimers";
import { useTransfers } from "../core/transfers";
import { currentJobs } from "./Activity";

/** After the last job: another often follows (the next backup batch), and once Android has seen the
 *  app stop working in the background it can't start again. */
const LINGER = 20_000;
let working = false;

export function useKeepGoing() {
  useEffect(() => {
    if (!native?.working) return;
    steadyTimers(() => working && document.hidden);
    let sent = 0;
    let last = "";
    let ending: number | undefined;
    const tell = (title: string, text: string, percent: number) => {
      const now = `${title}|${text}|${percent}`;
      if (now === last) return;
      last = now;
      sent = Date.now();
      native!.working!(title, text, percent);
    };
    const check = () => {
      const jobs = currentJobs().filter((j) => !j.paused);
      if (!jobs.length) {
        if (working && ending === undefined) {
          tell("Finishing up", "", -1);
          ending = window.setTimeout(() => {
            ending = undefined;
            working = false;
            tell("", "", -1);
          }, LINGER);
        }
        return;
      }
      if (ending !== undefined) {
        clearTimeout(ending);
        ending = undefined;
      }
      if (working && Date.now() - sent < 1000) return;
      working = true;
      const s = summarize(jobs, Date.now())!;
      tell(s.head, s.waitSeconds != null ? "Waiting for Telegram" : s.detail, s.fraction == null ? -1 : Math.floor(s.fraction * 100));
    };
    tell("", "", -1); // the page may have been reloaded in the middle of something
    check();
    const subs = [useTransfers.subscribe(check), useCopyJobs.subscribe(check), useBackups.subscribe(check), useAccountCopy.subscribe(check)];
    return () => subs.forEach((u) => u());
  }, []);
}
