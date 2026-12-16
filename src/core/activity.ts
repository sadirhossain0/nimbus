/**
 * Long jobs (uploads, downloads, chat copies, backups, imports) in one place: how far along they
 * are, a rough time left, and when one has finished. Pure: the apps turn their own stores into
 * `Job`s and show the result.
 */

export interface Job {
  id: string;
  /** Shown while it runs ("Uploading photo.jpg"). Never a vault file's name. */
  label: string;
  /** Shown when it's done ("photo.jpg uploaded"). */
  doneLabel: string;
  done: number;
  /** Unknown while it's still counting. */
  total?: number;
  startedAt: number;
  /** Telegram asked to wait until then (ms). */
  waitUntil?: number;
  paused?: boolean;
  /** What `done` and `total` count. */
  unit: "bytes" | "items";
  /** Jobs of one kind ("upload") finish together: announced once, when none of that kind is left. */
  batch?: string;
  /** How a finished batch is announced ("12 files uploaded"). */
  batchLabel?: (n: number) => string;
}

/** How fast a job moves, smoothed so the time left doesn't jump around. */
export class Pace {
  private last?: { at: number; done: number };
  private rate = 0;
  private samples = 0;
  private since = 0;

  /** Feed the job's progress; call it every second or so. */
  add(now: number, done: number) {
    if (!this.last || done < this.last.done) {
      this.last = { at: now, done };
      this.since = now;
      this.samples = 0;
      this.rate = 0;
      return;
    }
    const dt = now - this.last.at;
    if (dt < 500) return;
    const r = ((done - this.last.done) / dt) * 1000;
    this.rate = this.samples ? this.rate * 0.8 + r * 0.2 : r;
    this.samples++;
    this.last = { at: now, done };
  }

  /** Units per second, or 0 when it isn't known yet. */
  perSecond() {
    return this.rate;
  }

  /** Seconds left, once there's enough to go on (at least 5 seconds of samples). */
  secondsLeft(job: Pick<Job, "done" | "total">, now: number): number | null {
    if (!job.total || job.done >= job.total || this.samples < 3 || now - this.since < 5000 || this.rate <= 0) return null;
    return (job.total - job.done) / this.rate;
  }
}

/** Coarse on purpose: "about 2 min left", never a countdown that ticks every second. */
export function fmtLeft(sec: number | null): string {
  if (sec == null || !isFinite(sec)) return "";
  if (sec < 45) return "less than a minute left";
  if (sec < 90) return "about a minute left";
  const min = Math.round(sec / 60);
  if (min < 60) return `about ${min} min left`;
  const h = Math.round(sec / 360) / 10;
  return h < 24 ? `about ${h % 1 ? h.toFixed(1) : h} h left` : "more than a day left";
}

/** 0..1, or null when the total isn't known. */
export function fraction(jobs: Pick<Job, "done" | "total" | "unit">[]): number | null {
  const known = jobs.filter((j) => j.total);
  if (!known.length || known.length < jobs.length) return null;
  // Mixing bytes and items would weigh one by the other: average the fractions instead.
  const units = new Set(known.map((j) => j.unit));
  if (units.size > 1) return known.reduce((s, j) => s + Math.min(1, j.done / j.total!), 0) / known.length;
  const done = known.reduce((s, j) => s + Math.min(j.done, j.total!), 0);
  const total = known.reduce((s, j) => s + j.total!, 0);
  return total ? done / total : null;
}

export interface Summary {
  /** "Uploading photo.jpg · 40% · about 2 min left", or "3 jobs · 40%". */
  text: string;
  /** The same in two parts, for narrow places: what's running, and how far along. */
  head: string;
  detail: string;
  fraction: number | null;
  /** Every job is waiting for Telegram: seconds until the soonest can go on. */
  waitSeconds?: number;
}

/**
 * One line for everything that's running. `left` gives each job's seconds left (from its Pace).
 * Returns null when nothing is running.
 */
export function summarize(jobs: Job[], now: number, left: (j: Job) => number | null = () => null): Summary | null {
  if (!jobs.length) return null;
  const moving = jobs.filter((j) => !j.paused && !(j.waitUntil && j.waitUntil > now));
  const waits = jobs.filter((j) => j.waitUntil && j.waitUntil > now && !j.paused).map((j) => j.waitUntil!);
  const f = fraction(jobs);
  const pct = f == null ? "" : `${Math.floor(f * 100)}%`;
  if (!moving.length && waits.length) {
    const s = Math.ceil((Math.min(...waits) - now) / 1000);
    const head = jobs.length === 1 ? jobs[0].label : `${jobs.length} jobs`;
    return { text: head, head, detail: pct, fraction: f, waitSeconds: s };
  }
  if (!moving.length) {
    const head = jobs.length === 1 ? jobs[0].label : `${jobs.length} jobs`;
    const detail = [pct, "paused"].filter(Boolean).join(" · ");
    return { text: `${head} · ${detail}`, head, detail, fraction: f };
  }
  // Time left for the whole lot is the slowest job's; any job without an estimate means "not yet".
  const lefts = moving.map(left);
  const eta = lefts.some((l) => l == null) ? "" : fmtLeft(Math.max(...(lefts as number[])));
  const head = jobs.length === 1 ? jobs[0].label : `${jobs.length} jobs`;
  const detail = [pct, eta].filter(Boolean).join(" · ");
  return { text: [head, detail].filter(Boolean).join(" · "), head, detail, fraction: f };
}

/** Tell the user a job has finished: when the app isn't on screen, or the job took a while. */
export const NOTIFY_AFTER_MS = 30_000;
export function worthNotifying(job: Pick<Job, "startedAt">, finishedAt: number, hidden: boolean): boolean {
  return hidden || finishedAt - job.startedAt >= NOTIFY_AFTER_MS;
}

/**
 * Notices jobs that have left the running list. `ended(id)` says how each one ended (the apps
 * look it up in their own store): only "done" ones are reported. Jobs of a batch are held until
 * no job of that batch is still running, then reported together.
 */
export class FinishWatch {
  private running = new Map<string, Job>();
  private held = new Map<string, Job[]>();

  /** Call with the running jobs each time they change; returns the jobs that just finished. */
  update(jobs: Job[], ended: (id: string) => "done" | "failed" | "stopped" | "running"): Job[] {
    const now = new Map(jobs.map((j) => [j.id, j]));
    const finished: Job[] = [];
    for (const [id, j] of this.running) {
      if (now.has(id) || ended(id) !== "done") continue;
      if (j.batch) this.held.set(j.batch, [...(this.held.get(j.batch) || []), j]);
      else finished.push(j);
    }
    for (const [batch, list] of this.held) {
      if (jobs.some((j) => j.batch === batch)) continue;
      this.held.delete(batch);
      finished.push(...list);
    }
    this.running = now;
    return finished;
  }
}

/** "photo.jpg uploaded", "12 files uploaded", or "3 jobs finished". */
export function finishedText(jobs: Pick<Job, "doneLabel" | "batch" | "batchLabel">[]): string {
  if (jobs.length === 1) return jobs[0].doneLabel;
  const b = jobs[0].batch;
  if (b && jobs[0].batchLabel && jobs.every((j) => j.batch === b)) return jobs[0].batchLabel(jobs.length);
  return `${jobs.length} jobs finished`;
}

/** Whether a set of jobs that just finished is worth telling the user about (see worthNotifying). */
export function worthNotifyingAll(jobs: Pick<Job, "startedAt">[], finishedAt: number, hidden: boolean): boolean {
  return jobs.length > 0 && worthNotifying({ startedAt: Math.min(...jobs.map((j) => j.startedAt)) }, finishedAt, hidden);
}
