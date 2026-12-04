/**
 * Demo storage: keeps everything in this browser (IndexedDB). Lets you try the app
 * without a Telegram account, and lets every feature be tested offline.
 */
import { createStore, del, get, keys, set } from "idb-keyval";
import { CHUNK, NS } from "../config";
import { buildCaption, parseCaption } from "./meta";
import type { Account, Backend, ChatMediaKind, ChatRef, FileMeta, FinishOpts, MediaInfo, RawItem, Src, UploadSession } from "./types";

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

const testBots = () => !!(globalThis as any).__NIMBUS_TEST_BOTS__;

export class DemoBackend implements Backend {
  kind = "demo" as const;

  constructor() {
    // Tests only: what the stand-in Bot API copies into "the channel" is stored here, like a file
    // the bot posted (an empty body of the given size).
    if (testBots()) {
      (globalThis as any).__nimbusBotCopy = (o: { caption: string; name: string; mime: string; size: number }) =>
        this.mutate(async (all) => {
          const id = await this.nextId();
          await set(`blob:main:${id}`, new Blob([new Uint8Array(o.size)], { type: o.mime }), store);
          all.push({ src: "main", id, date: Date.now(), name: o.name, size: o.size, mime: o.mime, caption: o.caption, hasThumb: false });
          return id;
        });
    }
  }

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
    const r = (await this.records()).filter((x) => !x.src.startsWith("chat:")); // demo chats aren't storage
    // Tests: a slow listing (it reflects the messages as they were when it started, like Telegram's paging).
    const slow = Number(localStorage.getItem(`${NS}-demo-list-delay`) || 0);
    if (slow) await sleep(slow);
    if (localStorage.getItem(`${NS}-demo-list-fail`)) throw new Error("Demo: listing failed (test)");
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

  // Tests only: with __NIMBUS_TEST_BOTS__ set, the demo acts like channel storage for the bots
  // (upload links), so the flow can run against a stand-in Bot API.
  channelId() {
    return testBots() ? "-1001234567890" : null;
  }

  async addBotAdmin(username: string, rank?: string): Promise<string> {
    if (!testBots()) throw new Error("Bots work with your Telegram account, not the demo.");
    ((globalThis as any).__nimbusBotAdmins ||= []).push({ username, rank });
    return username.replace(/^@/, "");
  }

  async pin(item: RawItem) {
    const rec = (await this.records()).find((r) => r.src === item.src && r.id === item.id);
    // Kept across reloads, like a real pin; the stand-in Bot API reads it from here.
    if (rec && testBots()) localStorage.setItem(`${NS}-test-pinned`, rec.caption);
  }

  async note(tag: string): Promise<string | null> {
    return ((await get(`note:${tag}`, store)) as string | undefined) ?? null;
  }

  async setNote(tag: string, text: string | null) {
    if (text === null) await del(`note:${tag}`, store);
    else await set(`note:${tag}`, text.slice(text.lastIndexOf(tag) + tag.length).trim(), store);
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

  // ---- Telegram chats (demo: a few sample chats with pictures and documents) -------------------

  async browseChats(): Promise<ChatRef[]> {
    await this.seedChats();
    return DEMO_CHATS;
  }

  private async seedChats() {
    if (await get("chats-seeded", store)) return;
    await set("chats-seeded", true, store);
    const add = async (chat: string, name: string, mime: string, blob: Blob, caption = "", media?: MediaInfo) =>
      this.mutate(async (all) => {
        const id = await this.nextId();
        await set(`blob:chat:${chat}:${id}`, blob, store);
        const pic = mime.startsWith("image/");
        if (pic) await set(`thumb:chat:${chat}:${id}`, blob, store); // like Telegram's own thumbnails
        all.push({ src: `chat:${chat}` as Src, id, date: Date.now() - (100 - id) * 3600_000, name, size: blob.size, mime, caption, hasThumb: pic, media });
      });
    const photos = ["Harbour at dawn", "Night market", "Mountain road", "Old cinema", "Rain on glass", "City lights"];
    for (const [i, t] of photos.entries()) {
      const b = await demoPicture(t, i);
      if (b) await add("demo-photos", `${t}.jpg`, "image/jpeg", b, `${t} · shot on film`, { w: 960, h: 640 });
    }
    await add("demo-club", "Watch list.txt", "text/plain", new Blob(["Lantern Road\nGlass Harbor\nNight Shift S1\n"], { type: "text/plain" }), "This month's picks");
    await add("demo-club", "Club rules.txt", "text/plain", new Blob(["Be kind. No spoilers before Sunday.\n"], { type: "text/plain" }));
    const poster = await demoPicture("Movie night", 7);
    if (poster) await add("demo-club", "Movie night poster.jpg", "image/jpeg", poster, "Friday 8 pm", { w: 960, h: 640 });
  }

  async chatMedia(chatId: string, o: { kind: ChatMediaKind; query?: string; before?: number }) {
    await this.seedChats();
    const q = (o.query || "").trim().toLowerCase();
    const kindOk = (m: string) =>
      o.kind === "all" || (o.kind === "video" ? m.startsWith("video/") : o.kind === "photo" ? m.startsWith("image/") : o.kind === "music" ? m.startsWith("audio/") : !m.startsWith("image/"));
    const list = (await this.records())
      .filter((r) => r.src === `chat:${chatId}` && (!o.before || r.id < o.before) && kindOk(r.mime) && (!q || `${r.name} ${r.caption}`.toLowerCase().includes(q)))
      .sort((a, b) => b.id - a.id);
    const page = list.slice(0, 60);
    const items = page.map((r) => ({ ...this.toRaw(r), meta: null, text: parseCaption(r.caption) ? undefined : r.caption || undefined }));
    return { items, next: list.length > 60 ? page[page.length - 1].id : undefined };
  }

  async copyFromChat(items: RawItem[]): Promise<(RawItem | null)[]> {
    const out: (RawItem | null)[] = [];
    for (const it of items) {
      const blob: Blob | undefined = await get(`blob:${it.src}:${it.id}`, store);
      if (!blob) {
        out.push(null);
        continue;
      }
      const rec = await this.mutate(async (all) => {
        const id = await this.nextId();
        await set(`blob:main:${id}`, blob, store);
        const r: DemoRecord = { src: "main", id, date: Date.now(), name: it.name, size: blob.size, mime: it.mime, caption: "", hasThumb: false, media: it.media };
        all.push(r);
        return r;
      });
      out.push(this.toRaw(rec));
    }
    return out;
  }

  static async clearAll() {
    for (const k of await keys(store)) await del(k, store);
  }
}

const DEMO_CHATS: ChatRef[] = [
  { id: "demo-club", title: "Movie club", kind: "group" },
  { id: "demo-photos", title: "Photo drops", kind: "channel" },
  { id: "demo-friend", title: "Alex (demo)", kind: "user" },
];

/** A sample picture for the demo chats (null where there's no canvas, e.g. tests in Node). */
async function demoPicture(title: string, i: number): Promise<Blob | null> {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 960;
  c.height = 640;
  const g = c.getContext("2d");
  if (!g) return null;
  const hues = [18, 200, 140, 280, 220, 330, 45, 260];
  const h = hues[i % hues.length];
  const grad = g.createLinearGradient(0, 0, 0, 640);
  grad.addColorStop(0, `hsl(${h} 70% 62%)`);
  grad.addColorStop(1, `hsl(${(h + 40) % 360} 55% 18%)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 960, 640);
  g.fillStyle = `hsl(${(h + 180) % 360} 80% 80%)`;
  g.beginPath();
  g.arc(300 + i * 70, 250, 90, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "rgba(255,255,255,0.92)";
  g.font = "bold 56px sans-serif";
  g.fillText(title, 48, 580);
  return new Promise((res) => c.toBlob((b) => res(b), "image/jpeg", 0.85));
}
