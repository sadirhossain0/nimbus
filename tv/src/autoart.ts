/**
 * Background artwork: videos that reached the library without previews (downloader bot, Nimbus,
 * another device) get a thumbnail, backdrop and seek previews, one at a time, streamed from
 * Telegram. It pauses while something plays or is being added, and gives up on formats this
 * device can't decode (another device may manage later).
 */
import { NS } from "@config";
import { useLibrary } from "@core/library";
import { useEffect, useRef } from "react";
import { useAdder } from "./adder";
import { analyze, saveArt } from "./engine";
import type { Title } from "./model";
import { useNav } from "./nav";

const TRIED = `${NS}-art-tried`;
const RETRY_AFTER = 7 * 24 * 3600 * 1000;

function tried(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(TRIED) || "{}");
  } catch {
    return {};
  }
}

function markTried(key: string) {
  const t = { ...tried(), [key]: Date.now() };
  localStorage.setItem(TRIED, JSON.stringify(t));
}

let busy = false;
let abort: AbortController | null = null;

const quiet = () =>
  document.visibilityState === "visible" &&
  !useLibrary.getState().offline &&
  !useLibrary.getState().syncing &&
  !useNav.getState().stack.some((r) => r.name === "player") &&
  !useAdder.getState().jobs.some((j) => j.stage !== "done" && j.stage !== "error");

async function work(titles: Title[]) {
  if (busy || !quiet()) return;
  const t0 = tried();
  const todo = titles.flatMap((t) => t.videos).find((v) => !v.art.thumb && !(t0[v.file.key] && Date.now() - t0[v.file.key] < RETRY_AFTER) && !v.file.missing.length);
  if (!todo) return;
  busy = true;
  abort = new AbortController();
  try {
    const r = await analyze(todo.file, undefined, abort.signal);
    await saveArt(todo.ref, r);
  } catch (e) {
    console.warn("[artwork] no previews for", todo.file.name, e);
    if (!abort.signal.aborted) markTried(todo.file.key);
  } finally {
    busy = false;
    abort = null;
  }
}

/** Runs while the app is open; checks every few seconds for the next video without artwork. */
export function useAutoArt(titles: Title[], enabled: boolean) {
  // One steady timer reading the latest library (the library updates often; restarting the timer
  // on every update would keep it from ever firing).
  const latest = useRef(titles);
  latest.current = titles;
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => {
      if (busy && !quiet()) abort?.abort(); // something started playing: stop and retry later
      else work(latest.current);
    }, 4000);
    return () => clearInterval(id);
  }, [enabled]);
}
