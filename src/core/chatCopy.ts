/**
 * Copy everything from a chat: every file in a group, channel or topic, in batches of 100, however
 * many there are. It keeps going when the app is closed and opened again (it picks up where it
 * stopped, without copying anything twice), waits when Telegram asks it to slow down, and can be
 * paused or stopped. Topics in a group can each go into their own folder.
 */
import { plainText } from "./plainError";
import { create } from "zustand";
import { NS } from "../config";
import { addItem, useLibrary } from "./library";
import { assemble, guessMime, metaFits, normPath } from "./meta";
import type { ChatMediaKind, FileMeta, RawItem } from "./types";

type Pending = { raw: RawItem; name: string; topic?: number; text?: string };

export interface CopyJob {
  id: string;
  /** The Telegram account it belongs to. */
  account: string;
  chatId: string;
  title: string;
  kind: ChatMediaKind;
  query: string;
  /** Only this topic of a group (General is 1). */
  topic?: number;
  /** Topic names, for folders. */
  topics: Record<number, string>;
  folder: string;
  /** Each topic in its own folder inside `folder`. */
  perTopic: boolean;
  /** Only videos (also ones sent as files, like MKVs). */
  only?: "video";
  /** For the app's placer (Nimbus TV: Movies, TV Series or Anime, and the show). */
  extra?: Record<string, unknown>;
  /** Where the next page starts (older than this message). */
  cursor?: number;
  started: boolean;
  total?: number;
  copied: number;
  skipped: number;
  /** Copied, but couldn't be filed (left where copies arrive). */
  unfiled?: number;
  /** Copied in Telegram but not yet filed in the library. */
  pending: Pending[];
  /** A batch being copied right now: after a crash, its copies are looked for before copying again. */
  inflight?: { items: RawItem[]; names: string[]; texts?: (string | undefined)[]; next?: number; mark?: number };
  state: "running" | "paused" | "waiting" | "done" | "error";
  error?: string;
  /** Telegram asked to wait until then. */
  waitUntil?: number;
  createdAt: number;
}

const KEY = `${NS}-chat-copy`;
const load = (): CopyJob[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]");
  } catch {
    return [];
  }
};

export const useCopyJobs = create<{ jobs: CopyJob[] }>(() => ({ jobs: load() }));

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(useCopyJobs.getState().jobs));
  } catch {
    // Full storage: the job still runs, it just can't resume after a restart.
  }
}

const job = (id: string) => useCopyJobs.getState().jobs.find((j) => j.id === id);
function patch(id: string, p: Partial<CopyJob> | ((j: CopyJob) => Partial<CopyJob>)) {
  useCopyJobs.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...(typeof p === "function" ? p(j) : p) } : j)) }));
  save();
}

/** Where a copied file goes. Nimbus TV files films and episodes into their show's place instead. */
export type CopyPlacer = (job: CopyJob, file: { name: string; topic?: number; text?: string; raw: RawItem }) => Promise<Partial<FileMeta>> | Partial<FileMeta>;

/** Where a copy came from, in a few words: "Anime releases · Frieren · Frieren episode 5". */
export function copyHint(job: CopyJob, f: { topic?: number; text?: string }) {
  const line = (f.text || "").split("\n").map((l) => l.trim()).find((l) => l && !/^(https?:|@|#)/i.test(l)) || "";
  const topic = f.topic && f.topic !== 1 ? job.topics[f.topic] || "" : "";
  return [job.title, topic, line].filter(Boolean).join(" · ").slice(0, 160);
}
let placer: CopyPlacer = (j, f) => ({ p: folderFor(j, f.topic) });
export function registerCopyPlacer(p: CopyPlacer) {
  placer = p;
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Topic";
export function folderFor(j: CopyJob, topic?: number) {
  const base = normPath(j.folder);
  if (!j.perTopic || !topic) return base;
  const name = safe(j.topics[topic] || (topic === 1 ? "General" : `Topic ${topic}`));
  return normPath(`${base === "/" ? "" : base}/${name}`);
}

export interface StartCopy {
  chatId: string;
  title: string;
  kind: ChatMediaKind;
  query?: string;
  topic?: number;
  topics?: { id: number; title: string }[];
  folder: string;
  perTopic?: boolean;
  only?: "video";
  extra?: Record<string, unknown>;
}

/** Start copying everything that matches. Returns the job's id. */
export function startCopyAll(o: StartCopy): string {
  const account = useLibrary.getState().account?.id || "";
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const j: CopyJob = {
    id, account, chatId: o.chatId, title: o.title, kind: o.kind, query: o.query || "", topic: o.topic,
    topics: Object.fromEntries((o.topics || []).map((t) => [t.id, t.title])), folder: normPath(o.folder), perTopic: !!o.perTopic, only: o.only, extra: o.extra,
    started: false, copied: 0, skipped: 0, pending: [], state: "running", createdAt: Date.now(),
  };
  useCopyJobs.setState((s) => ({ jobs: [...s.jobs.filter((x) => x.state !== "done" || Date.now() - x.createdAt < 86400_000), j] }));
  save();
  work(id);
  return id;
}

export function pauseCopy(id: string) {
  patch(id, { state: "paused", waitUntil: undefined });
}
export function resumeCopy(id: string) {
  patch(id, { state: "running", error: undefined, waitUntil: undefined });
  work(id);
}
/** Stop and forget it (what was copied stays). */
export function stopCopy(id: string) {
  useCopyJobs.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }));
  save();
}
/** Hide a finished one. */
export const dismissCopy = stopCopy;

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const errText = (e: any) => String(e?.errorMessage || e?.message || e);
/** Telegram's "wait N seconds" (FLOOD_WAIT), if that's what this is. */
export function floodSeconds(e: any): number {
  if (typeof e?.seconds === "number" && /flood|wait/i.test(errText(e) + (e?.constructor?.name || ""))) return e.seconds;
  const m = /FLOOD_WAIT_(\d+)|wait of (\d+) seconds/i.exec(errText(e));
  return m ? Number(m[1] || m[2]) : 0;
}

/** Pause between pages, so a big chat doesn't trip Telegram's limits. */
export let PAGE_GAP = 1200;
export function setPageGap(ms: number) {
  PAGE_GAP = ms;
}

const running = new Set<string>();

async function work(id: string) {
  if (running.has(id)) return;
  running.add(id);
  let tries = 0;
  try {
    for (;;) {
      const j = job(id);
      if (!j || j.state !== "running") return;
      const { backend: b, account, offline } = useLibrary.getState();
      // Another account, or not connected yet: picked up again when it is (see below).
      if (!b?.chatMedia || !b.copyFromChat || (account && j.account && account.id !== j.account)) return;
      if (offline) {
        await sleep(5000);
        continue;
      }
      try {
        await step(j);
        tries = 0;
      } catch (e) {
        const wait = floodSeconds(e);
        if (wait) {
          patch(id, { state: "waiting", waitUntil: Date.now() + wait * 1000 });
          await sleep(wait * 1000 + 500);
          const now = job(id)?.state;
          if (!now || now === "paused" || now === "error") return;
          if (now === "waiting") patch(id, { state: "running", waitUntil: undefined });
          continue;
        }
        if (/forward/i.test(errText(e)) || ++tries > 4) {
          patch(id, { state: "error", error: plainText(e) });
          return;
        }
        await sleep(2000 * 2 ** tries);
      }
    }
  } finally {
    running.delete(id);
  }
}

/** One step: file what's copied, else recover a batch cut short, else copy the next batch. */
async function step(j: CopyJob) {
  const b = useLibrary.getState().backend!;
  const id = j.id;

  if (j.pending.length) {
    const p = j.pending[0];
    const meta: FileMeta = { v: 1, p: "/", ...(await placer(j, p)) } as FileMeta;
    meta.p = normPath(meta.p || "/");
    if (p.raw.name !== p.name) meta.n = p.name;
    if (meta.hn && !metaFits(meta)) delete meta.hn;
    try {
      const g = globalThis as any; // tests: a file whose details can't be written
      if (g.__NIMBUS_TEST_FILE_FAIL__ > 0 && g.__NIMBUS_TEST_FILE_FAIL__--) throw new Error("MEDIA_CAPTION_TOO_LONG");
      await b.updateMeta(p.raw, meta, p.name);
      addItem({ ...p.raw, meta });
      patch(id, (x) => ({ pending: x.pending.slice(1), copied: x.copied + 1 }));
    } catch (e) {
      // Something about this one file (its caption, say): it stays where copies arrive, unfiled, and
      // the rest go on. Anything else (connection, slow down) is tried again.
      if (!/caption|MESSAGE_(ID_INVALID|EDIT_TIME_EXPIRED|AUTHOR_REQUIRED|NOT_MODIFIED)|too long/i.test(errText(e))) throw e;
      if (/MESSAGE_NOT_MODIFIED/.test(errText(e))) addItem({ ...p.raw, meta });
      else addItem(p.raw);
      patch(id, (x) => ({ pending: x.pending.slice(1), ...(/MESSAGE_NOT_MODIFIED/.test(errText(e)) ? { copied: x.copied + 1 } : { unfiled: (x.unfiled || 0) + 1 }) }));
    }
    return;
  }

  if (j.inflight) {
    // The app stopped mid-batch: whatever was already copied is found (by its file), the rest copied.
    const { items, names, texts, next, mark } = j.inflight;
    const found = b.findCopies && mark !== undefined ? await b.findCopies(items, mark) : items.map(() => null);
    const missing = items.filter((_, i) => !found[i]);
    const copies = missing.length ? await b.copyFromChat!(missing) : [];
    let k = 0;
    const out = items.map((_, i) => found[i] || copies[k++] || null);
    finishBatch(id, items, names, out, next, texts);
    return;
  }

  if (j.started && j.cursor === undefined) {
    patch(id, { state: "done" });
    return;
  }

  const page = await b.chatMedia!(j.chatId, { kind: j.kind, query: j.query, before: j.cursor, topic: j.topic, limit: 100 });
  // (Only videos: the chat's count includes everything else, so no total.)
  if (page.count !== undefined && !j.started && !j.only) patch(id, { total: page.count });
  // Several messages can make one file (split uploads from Nimbus): copy them together.
  const isVideo = (it: RawItem) => it.mime.startsWith("video/") || guessMime(it.name).startsWith("video/");
  const files = assemble(j.only === "video" ? page.items.filter(isVideo) : page.items).files;
  const items: RawItem[] = [];
  const names: string[] = [];
  const texts: (string | undefined)[] = [];
  for (const f of files) for (const part of f.parts) {
    items.push(part);
    names.push(f.name);
    texts.push(part.text?.slice(0, 300));
  }
  if (!items.length) {
    patch(id, { started: true, cursor: page.next });
    return;
  }
  const mark = b.copyMark ? await b.copyMark() : undefined;
  patch(id, { inflight: { items, names, texts, next: page.next, mark } });
  const copies = await b.copyFromChat!(items);
  // Tests: the app stopping right after Telegram forwarded the batch.
  if ((globalThis as any).__NIMBUS_TEST_STALL_AFTER_COPY__) {
    (globalThis as any).__NIMBUS_TEST_STALL_AFTER_COPY__ = 0;
    await new Promise(() => {});
  }
  finishBatch(id, items, names, copies, page.next, texts);
  if (PAGE_GAP) await sleep(PAGE_GAP);
}

function finishBatch(id: string, items: RawItem[], names: string[], copies: (RawItem | null)[], next?: number, texts?: (string | undefined)[]) {
  const pending: Pending[] = [];
  let skipped = 0;
  copies.forEach((c, i) => {
    if (c) pending.push({ raw: c, name: names[i], topic: items[i].topic, text: texts?.[i] });
    else skipped++;
  });
  // One write: the batch is either still in flight or fully handed over to filing.
  patch(id, (x) => ({ inflight: undefined, pending: [...x.pending, ...pending], skipped: x.skipped + skipped, cursor: next, started: true }));
}

/** Carry on with unfinished copies once connected (after a restart, or a sign-in). */
let watching = false;
export function resumeCopies() {
  if (watching) return;
  watching = true;
  const kick = () => {
    const { backend, account } = useLibrary.getState();
    if (!backend) return;
    for (const j of useCopyJobs.getState().jobs) {
      if (account && j.account && j.account !== account.id) continue;
      if (j.state === "waiting") patch(j.id, { state: "running", waitUntil: undefined });
      if (job(j.id)?.state === "running") work(j.id);
    }
  };
  useLibrary.subscribe((s, prev) => {
    if (s.backend !== prev.backend || s.offline !== prev.offline) kick();
  });
  kick();
}

/** How far along: 0..1, or null when the total isn't known. */
export function copyProgress(j: CopyJob): number | null {
  if (j.state === "done") return 1;
  if (!j.total) return null;
  return Math.min(1, (j.copied + j.skipped) / j.total);
}
