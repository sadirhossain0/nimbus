/**
 * Demo storage: keeps everything in this browser (IndexedDB). Lets you try the app
 * without a Telegram account, and lets every feature be tested offline.
 */
import { createStore, del, get, keys, set } from "idb-keyval";
import { CHUNK, NS } from "../config";
import { buildCaption, parseCaption } from "./meta";
import type { Account, Backend, ChatRef, FileMeta, FinishOpts, MediaInfo, RawItem, Src, UploadSession } from "./types";

const store = createStore(`${NS}-demo`, "data");

interface DemoRecord {
  src: Src;
  id: number;
  date: number;
  name: string;
  size: number;
  mime: string;
  caption: string;
  hasThumb: boolean;
  media?: MediaInfo;
  folderMarker?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Serialise read-modify-write of the record list (parallel uploads finish at the same time). */
let queue: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}
/** Artificial network delay per chunk (ms), for testing progress, cancel and resume. */
const demoDelay = () => Number(localStorage.getItem(`${NS}-demo-delay`) || 0);

export class DemoBackend implements Backend {
  kind = "demo" as const;

  async account(): Promise<Account> {
    return { id: "demo", name: "Demo user", username: "demo" };
  }

  destinationLabel() {
    return "Demo storage";
  }

  storageId() {
    return "demo";
  }

  private async records(): Promise<DemoRecord[]> {
    return (await get("records", store)) || [];
  }

  private async saveRecords(r: DemoRecord[]) {
    await set("records", r, store);
  }

  /** Call only inside locked(). */
  private async nextId(): Promise<number> {
    const n = ((await get("seq", store)) || 0) + 1;
    await set("seq", n, store);
    return n;
  }

  private mutate<T>(fn: (all: DemoRecord[]) => Promise<T>): Promise<T> {
    return locked(async () => {
      const all = await this.records();
      const out = await fn(all);
      await this.saveRecords(all);
      return out;
    });
  }

  private toRaw(r: DemoRecord): RawItem {
    return {
      src: r.src,
      id: r.id,
      date: r.date,
      name: r.name,
      size: r.size,
      mime: r.mime,
      meta: parseCaption(r.caption),
      hasThumb: r.hasThumb,
      media: r.media,
      folderMarker: r.folderMarker,
    };
  }

  async list(onProgress?: (n: number) => void) {
    const r = await this.records();
    onProgress?.(r.length);
    return r.map((x) => this.toRaw(x));
  }

  async beginUpload(size: number, name: string, resumeKey?: string): Promise<UploadSession> {
    const totalParts = Math.max(1, Math.ceil(size / CHUNK));
    const done = new Set<number>();
    if (resumeKey) {
      const prev = await get(`resume:${resumeKey}`, store);
      if (prev && prev.size === size) for (const i of prev.done) done.add(i);
    }
    return { size, totalParts, done, resumeKey, data: { name } };
  }

  async uploadChunk(s: UploadSession, index: number, bytes: Uint8Array) {
    const delay = demoDelay();
    if (delay) await sleep(delay);
    const tag = s.resumeKey || (s.data.tmp ||= `tmp-${Math.random()}`);
    await set(`chunk:${tag}:${index}`, bytes, store);
    s.done.add(index);
    if (s.resumeKey) await set(`resume:${s.resumeKey}`, { size: s.size, done: [...s.done] }, store);
  }

  async finishUpload(s: UploadSession, o: FinishOpts): Promise<RawItem> {
    const tag = s.resumeKey || s.data.tmp;
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < s.totalParts; i++) {
      const c = s.size === 0 ? new Uint8Array() : await get(`chunk:${tag}:${i}`, store);
      if (!c) throw new Error(`Demo upload is missing chunk ${i}`);
      chunks.push(c);
    }
    const blob = new Blob(chunks, { type: o.mime });
    const rec = await this.mutate(async (all) => {
      const id = await this.nextId();
      await set(`blob:${o.src}:${id}`, blob, store);
      if (o.thumb) await set(`thumb:${o.src}:${id}`, o.thumb, store);
      const r: DemoRecord = {
        src: o.src, id, date: Date.now(), name: o.name, size: blob.size, mime: o.mime,
        caption: buildCaption(o.displayName, o.meta), hasThumb: !!o.thumb,
        media: o.video ? { w: o.video.w, h: o.video.h, dur: o.video.duration } : o.image ? { w: o.image.w, h: o.image.h } : undefined,
      };
      all.push(r);
      return r;
    });
    for (let i = 0; i < s.totalParts; i++) await del(`chunk:${tag}:${i}`, store);
    if (s.resumeKey) await del(`resume:${s.resumeKey}`, store);
    return this.toRaw(rec);
  }

  async readChunks(item: RawItem, first: number, count: number) {
    const delay = demoDelay();
    if (delay) await sleep(delay);
    const blob: Blob = await get(`blob:${item.src}:${item.id}`, store);
    if (!blob) throw new Error("File not found in demo storage");
    const out: Uint8Array[] = [];
    for (let i = first; i < first + count; i++) {
      const start = i * CHUNK;
      if (start >= blob.size) break;
      out.push(new Uint8Array(await blob.slice(start, start + CHUNK).arrayBuffer()));
    }
    return out;
  }

  async thumbnail(item: RawItem) {
    return ((await get(`thumb:${item.src}:${item.id}`, store)) as Blob) || null;
  }

  async updateMeta(item: RawItem, meta: FileMeta, displayName: string) {
    await this.mutate(async (all) => {
      const r = all.find((x) => x.src === item.src && x.id === item.id);
      if (!r) throw new Error("Item not found");
      r.caption = buildCaption(displayName, meta);
    });
  }

  async copy(item: RawItem, meta: FileMeta, displayName: string) {
    const copy = await this.mutate(async (all) => {
      const r = all.find((x) => x.src === item.src && x.id === item.id);
      if (!r) throw new Error("Item not found");
      const id = await this.nextId();
      const blob = await get(`blob:${item.src}:${item.id}`, store);
      await set(`blob:${item.src}:${id}`, blob, store);
      const thumb = await get(`thumb:${item.src}:${item.id}`, store);
      if (thumb) await set(`thumb:${item.src}:${id}`, thumb, store);
      const c = { ...r, id, date: Date.now(), caption: buildCaption(displayName, meta) };
      all.push(c);
      return c;
    });
    return this.toRaw(copy);
  }

  async remove(items: RawItem[]) {
    const drop = new Set(items.map((i) => `${i.src}:${i.id}`));
    await this.mutate(async (all) => {
      const keep = all.filter((r) => !drop.has(`${r.src}:${r.id}`));
      all.splice(0, all.length, ...keep);
    });
    for (const k of drop) {
      await del(`blob:${k}`, store);
      await del(`thumb:${k}`, store);
    }
  }

  async addFolder(path: string) {
    return this.addMarker({ v: 1, k: "folder", p: path });
  }

  async listChats(): Promise<ChatRef[]> {
    return [
      { id: "self", title: "Saved Messages", kind: "saved" },
      { id: "demo-alex", title: "Alex Morgan", kind: "user" },
      { id: "demo-family", title: "Family", kind: "group" },
      { id: "demo-work", title: "Work notes", kind: "channel" },
    ];
  }

  /** The demo keeps a log of what was "sent", so the flow can be tried and tested. */
  async sendToChat(items: RawItem[], chatId: string) {
    const log: any[] = (await get("sent", store)) || [];
    log.push({ chatId, items: items.map((i) => ({ src: i.src, id: i.id, name: i.name })), at: Date.now() });
    await set("sent", log, store);
  }

  channelId() {
    return null;
  }

  async addBotAdmin(): Promise<string> {
    throw new Error("The downloader bot works with your Telegram account, not the demo.");
  }

  async addMarker(meta: FileMeta) {
    const rec = await this.mutate(async (all) => {
      const r: DemoRecord = {
        src: "main", id: await this.nextId(), date: Date.now(), name: "", size: 0, mime: "",
        caption: buildCaption("", meta), hasThumb: false, folderMarker: true,
      };
      all.push(r);
      return r;
    });
    return this.toRaw(rec);
  }

  async logout() {
    /* demo data stays until "Clear demo data" */
  }

  static async clearAll() {
    for (const k of await keys(store)) await del(k, store);
  }
}
