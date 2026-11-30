/** Adding videos: make previews on this device, upload the video, then its artwork and subtitles. Runs in the background. */
import { uploadSmall } from "@core/library";
import { enqueueUploads, useTransfers } from "@core/transfers";
import type { MediaDetails } from "@core/types";
import { create } from "zustand";
import { analyze, saveArt } from "./engine";
import { readMkvSubtitles, type MkvSubtitle } from "./mkv";
import { CATS, type Cat } from "./model";
import { subtitleLanguage } from "./parse";

export interface AddItem {
  file: File;
  subs: File[];
  cat: Exclude<Cat, "unsorted">;
  title: string;
  year?: number;
  season?: number;
  episode?: number;
  episodeName?: string;
}

export interface Job {
  id: string;
  name: string;
  stage: "waiting" | "previews" | "uploading" | "art" | "done" | "error";
  progress: number;
  note?: string;
  transferId?: string;
}

export const useAdder = create<{ jobs: Job[] }>(() => ({ jobs: [] }));
const patch = (id: string, p: Partial<Job>) => useAdder.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...p } : j)) }));
const rid = () => Math.random().toString(36).slice(2, 10);

let running = false;
const queue: { job: Job; item: AddItem }[] = [];

export function folderFor(item: AddItem) {
  const base = CATS.find((c) => c.key === item.cat)!.folder;
  const clean = (s: string) => s.replace(/[\\/]/g, "-").trim() || "Untitled";
  if (item.cat === "movies") return `${base}/${clean(item.title)}${item.year ? ` (${item.year})` : ""}`;
  return `${base}/${clean(item.title)}/Season ${item.season ?? 1}`;
}

export function addVideos(items: AddItem[]) {
  for (const item of items) {
    const job: Job = { id: rid(), name: item.file.name, stage: "waiting", progress: 0 };
    useAdder.setState((s) => ({ jobs: [...s.jobs, job] }));
    queue.push({ job, item });
  }
  pump();
}

async function pump() {
  if (running) return;
  running = true;
  while (queue.length) {
    const { job, item } = queue.shift()!;
    try {
      await addOne(job, item);
    } catch (e: any) {
      patch(job.id, { stage: "error", note: String(e?.message || e) });
    }
  }
  running = false;
}

async function addOne(job: Job, item: AddItem) {
  const md: MediaDetails = { id: rid() + rid(), t: item.title.trim() };
  if (item.year) md.y = item.year;
  if (item.cat !== "movies") {
    md.s = item.season ?? 1;
    if (item.episode !== undefined) md.e = item.episode;
    if (item.episodeName) md.en = item.episodeName;
  }
  const folder = folderFor(item);

  // 1. Previews from the file on this device (fast), before it's uploaded.
  patch(job.id, { stage: "previews", progress: 0 });
  let art = null;
  try {
    art = await analyze(item.file, (p) => patch(job.id, { progress: p }));
  } catch (e: any) {
    patch(job.id, { note: "No previews: this format can't be decoded here" });
  }

  // Subtitles inside MKV files: browsers can't show them, so they're stored as separate files.
  let embedded: MkvSubtitle[] = [];
  if (/\.mkv$/i.test(item.file.name)) {
    patch(job.id, { note: "Reading subtitles inside the file…" });
    embedded = await readMkvSubtitles(item.file).then((r) => r.subtitles, () => []);
    patch(job.id, { note: embedded.length ? `${embedded.length} subtitle track${embedded.length > 1 ? "s" : ""} found` : undefined });
  }

  // 2. The video itself, through the normal upload queue (split, resume, checksum).
  const [tid] = enqueueUploads([item.file], folder, "main", false, () => ({ md }));
  patch(job.id, { stage: "uploading", progress: 0, transferId: tid });

  // 3. Artwork and subtitles (small; linked to the video by md.id, so order doesn't matter).
  if (art) await saveArt(md.id!, art);
  const base = item.file.name.replace(/\.[^.]+$/, "");
  for (const [i, sub] of embedded.entries()) {
    await uploadSmall(new Blob([sub.vtt], { type: "text/vtt" }), `${base}.${sub.lang}.${i + 1}.vtt`, "text/vtt", {
      v: 1, p: folder, as: { of: md.id!, k: "sub", lang: sub.lang, label: sub.label },
    });
  }
  for (const s of item.subs) {
    const { lang, label } = subtitleLanguage(s.name);
    await uploadSmall(s, s.name, /\.vtt$/i.test(s.name) ? "text/vtt" : "text/plain", { v: 1, p: folder, as: { of: md.id!, k: "sub", lang, label } });
  }

  // Wait for the video upload to finish before calling the job done.
  await new Promise<void>((resolve, reject) => {
    const check = () => {
      const s = useTransfers.getState();
      const live = s.transfers.find((t) => t.id === tid);
      if (live) {
        patch(job.id, { stage: "uploading", progress: live.size ? live.done / live.size : 0 });
        return false;
      }
      const h = s.history.find((t) => t.id === tid);
      if (h?.status === "done") resolve();
      else reject(new Error(h?.error || (h ? `Upload ${h.status}` : "Upload stopped")));
      return true;
    };
    if (check()) return;
    const unsub = useTransfers.subscribe(() => check() && unsub());
  });
  patch(job.id, { stage: "done", progress: 1 });
}

export function clearFinished() {
  useAdder.setState((s) => ({ jobs: s.jobs.filter((j) => j.stage !== "done") }));
}
