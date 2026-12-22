/**
 * Demo storage: keeps everything in this browser (IndexedDB). Lets you try the app
 * without a Telegram account, and lets every feature be tested offline.
 */
import { createStore, del, get, keys, set } from "idb-keyval";
import { CHUNK, NS } from "../config";
import { SpaceServer, type Me, type SpaceMsg } from "./demoSpaceServer";
import { buildCaption, parseCaption } from "./meta";
import type { CopyChannel, Account, Backend, ChatMediaOpts, ChatRef, ChatTopic, FileMeta, FinishOpts, IncomingShare, MediaInfo, PartyMessage, PartyRef, RawItem, ShareRef, SpaceInfo, SpacePerson, SpaceRef, Src, UploadSession } from "./types";
import { PartyEndedError, ShareGoneError } from "./types";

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
  /** Demo chats: the forum topic it's in. */
  topic?: number;
  /** A copy from a chat: the chat file it was copied from. */
  from?: string;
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

/** Who you are in the demo (tests with two browsers make each a different person). */
const demoMe = (): Me => (globalThis as any).__NIMBUS_TEST_ME__ || { id: "demo", name: "Demo user" };
const spaceId = (src: string) => src.replace(/^space:/, "");
const spaceBlobs = new Map<string, Blob>();
function spaceRaw(src: Src | string, m: Omit<SpaceMsg, "b64" | "thumb64">): RawItem {
  return {
    src: src as Src, id: m.id, date: m.date, name: m.name, size: m.size, mime: m.mime, meta: parseCaption(m.caption),
    hasThumb: m.hasThumb, media: m.media, by: m.by, byName: m.byName,
  };
}
/** The same messages as the Telegram backend gives for these errors. */
function spaceError(t: string) {
  const msg: Record<string, string> = {
    CHANNEL_INVALID: "This space was deleted.",
    CHANNEL_PRIVATE: "You're not in this space any more.",
    INVITE_HASH_EXPIRED: "This invite link doesn't work any more. Ask for a new one.",
    CHAT_WRITE_FORBIDDEN: "Only the owner can add files to this space.",
    MESSAGE_AUTHOR_REQUIRED: "Only the person who added this can change it.",
    MESSAGE_DELETE_FORBIDDEN: "Only the person who added it, or the space's owner, can delete it.",
    CHAT_ADMIN_REQUIRED: "Only the space's owner can do that.",
  };
  if (t === "CHANNEL_INVALID" || t === "CHANNEL_PRIVATE") return Object.assign(new ShareGoneError(), { errorMessage: t });
  // Friendly ones are plain errors, as the Telegram backend throws them; the rest keep their code.
  return msg[t] ? new Error(msg[t]) : Object.assign(new Error(t), { errorMessage: t });
}
async function toB64(b: Blob) {
  const bytes = new Uint8Array(await b.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function fromB64(s: string, type: string) {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

interface DemoChannel {
  id: string;
  hash: string;
  title: string;
  /** Made in this browser (the owner's side). */
  creator: boolean;
  link?: string;
  left?: boolean;
  deleted?: boolean;
}

interface DemoParty {
  id: string;
  hash: string;
  title: string;
  link: string;
  mine: boolean;
  joined: boolean;
  date: number;
  msgs: PartyMessage[];
  left?: boolean;
  ended?: boolean;
}

export class DemoBackend implements Backend {
  kind = "demo" as const;

  constructor() {
    // Tests only: what the stand-in Bot API copies into "the channel" is stored here, like a file
    // the bot posted (an empty body of the given size).
    if ((globalThis as any).__NIMBUS_TEST_SHARES__) {
      (globalThis as any).__nimbusDemoShareExport = (id: string) => this.exportShare(id);
      (globalThis as any).__nimbusDemoShareImport = (data: any) => this.importShare(data);
    }
    // Tests only: watch parties between two browsers. The test plays Telegram's server: it takes what
    // each browser sends (__nimbusDemoPartyOut), numbers it, and hands it to every browser
    // (__nimbusDemoPartyIn). Without the switch, a party is just this browser's (it numbers its own).
    if ((globalThis as any).__NIMBUS_TEST_PARTY__) {
      this.partyServer = false;
      (globalThis as any).__nimbusDemoPartyOut = () => this.outbox.splice(0);
      (globalThis as any).__nimbusDemoPartyIn = (events: any[]) => this.partyIn(events);
      (globalThis as any).__nimbusDemoPartyExport = (id: string) => {
        const p = this.parties.get(id);
        return p && { id: p.id, hash: p.hash, title: p.title, link: p.link, date: p.date };
      };
      (globalThis as any).__nimbusDemoPartyImport = (p: any) => {
        // `joined`: as if the link was opened in Telegram (the app finds it among your chats).
        if (!this.parties.has(p.id)) this.parties.set(p.id, { ...p, mine: false, joined: !!p.joined, msgs: [] });
      };
    }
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
    const me = demoMe();
    return { id: me.id, name: me.name, username: "demo" };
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
    const r = (await this.records()).filter((x) => x.src === "main" || x.src === "saved"); // demo chats and shares aren't storage
    // Tests: a slow listing (it reflects the messages as they were when it started, like Telegram's paging).
    const slow = Number(localStorage.getItem(`${NS}-demo-list-delay`) || 0);
    if (slow) await sleep(slow);
    if (localStorage.getItem(`${NS}-demo-list-fail`)) throw new Error("Demo: listing failed (test)");
    // Tests: Telegram answering as it does once the login has ended (signed out on another device).
    if (localStorage.getItem(`${NS}-demo-signed-out`)) throw Object.assign(new Error("AUTH_KEY_UNREGISTERED"), { errorMessage: "AUTH_KEY_UNREGISTERED" });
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
    if (o.src.startsWith("space:")) {
      const m: Omit<SpaceMsg, "id" | "date" | "by" | "byName"> = {
        name: o.name, size: blob.size, mime: o.mime, caption: buildCaption(o.displayName, o.meta), hasThumb: !!o.thumb,
        media: o.video ? { w: o.video.w, h: o.video.h, dur: o.video.duration } : o.image ? { w: o.image.w, h: o.image.h } : undefined,
        b64: await toB64(blob), thumb64: o.thumb ? await toB64(o.thumb) : undefined,
      };
      const sent = await this.space("post", spaceId(o.src), m);
      for (let i = 0; i < s.totalParts; i++) await del(`chunk:${tag}:${i}`, store);
      if (s.resumeKey) await del(`resume:${s.resumeKey}`, store);
      return spaceRaw(o.src, sent);
    }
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
    const blob: Blob = await this.blobOf(item);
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
    if (item.src.startsWith("space:")) {
      const t = await this.space("file", spaceId(item.src), item.id, true);
      return t ? fromB64(t, "image/jpeg") : null;
    }
    return ((await get(`thumb:${item.src}:${item.id}`, store)) as Blob) || null;
  }

  /** A stored file's contents (a space's come from the space's stand-in server). */
  private async blobOf(item: RawItem): Promise<Blob> {
    if (!item.src.startsWith("space:")) return get(`blob:${item.src}:${item.id}`, store);
    const k = `${item.src}:${item.id}`;
    let b = spaceBlobs.get(k);
    if (!b) {
      b = fromB64(await this.space("file", spaceId(item.src), item.id), item.mime);
      spaceBlobs.set(k, b);
    }
    return b;
  }

  // ---- Nimbus shared spaces (demo: a stand-in for Telegram's side, see demoSpaceServer.ts) ------
  // In the app it lives in this browser. Tests with two browsers set __nimbusSpaceCall to reach one
  // server they share, and __NIMBUS_TEST_ME__ so each browser is a different person.

  private async space(op: string, ...args: any[]): Promise<any> {
    const me = demoMe();
    const remote = (globalThis as any).__nimbusSpaceCall;
    try {
      if (remote) {
        const r = await remote(op, me, args);
        if (r && typeof r === "object" && "__error" in r) throw Object.assign(new Error(r.__error), { errorMessage: r.__error });
        return r?.__value;
      }
      return await locked(async () => {
        const srv = new SpaceServer(await get("space-server", store));
        const out = srv.call(op, me, args);
        await set("space-server", srv.s, store);
        return out;
      });
    } catch (e: any) {
      throw spaceError(String(e?.errorMessage || e?.message || e));
    }
  }

  async createSpace(title: string): Promise<SpaceInfo & { link: string }> {
    return this.space("create", (title.trim().slice(0, 100) || "Shared space"));
  }
  async findSpaces(): Promise<SpaceInfo[]> {
    return this.space("find");
  }
  async joinSpace(link: string): Promise<SpaceInfo> {
    if (!/t\.me\/\+|joinchat/.test(link)) throw new Error("That isn't an invite link. It looks like t.me/+AbCdEf…");
    return this.space("join", link);
  }
  async spaceItems(sp: SpaceRef): Promise<RawItem[]> {
    const src = `space:${sp.id}` as Src;
    return ((await this.space("items", sp.id)) as SpaceMsg[]).map((m) => spaceRaw(src, m));
  }
  async spacePeople(sp: SpaceRef): Promise<SpacePerson[]> {
    return this.space("people", sp.id);
  }
  async spaceLink(sp: SpaceRef): Promise<string> {
    return this.space("link", sp.id);
  }
  async setSpaceOpen(sp: SpaceRef, open: boolean) {
    await this.space("setOpen", sp.id, open);
  }
  async editInSpace(item: RawItem, meta: FileMeta, name: string): Promise<RawItem> {
    const id = spaceId(item.src);
    try {
      return { ...spaceRaw(item.src, await this.space("edit", id, item.id, buildCaption(name, meta))), meta };
    } catch (e: any) {
      if (e?.errorMessage === "MESSAGE_NOT_MODIFIED") return { ...item, meta };
      if (e?.errorMessage !== "MESSAGE_EDIT_TIME_EXPIRED") throw e;
    }
    // Too late to edit (as on Telegram): post the same file again, then remove the old one.
    const sent = await this.space("repost", id, item.id, buildCaption(name, meta));
    await this.space("remove", id, [item.id]).catch(() => {});
    return { ...spaceRaw(item.src, sent), meta };
  }
  async removeFromSpace(items: RawItem[]) {
    const by = new Map<string, number[]>();
    for (const i of items) by.set(spaceId(i.src), [...(by.get(spaceId(i.src)) || []), i.id]);
    for (const [id, ids] of by) await this.space("remove", id, ids);
  }
  async copyToSpace(sp: SpaceRef, items: RawItem[], metas: { meta: FileMeta; name: string }[]) {
    const out: (RawItem | null)[] = [];
    for (const [i, it] of items.entries()) {
      if (it.src !== "main" && it.src !== "saved") throw new Error("Only your own files can be shared.");
      const blob: Blob | undefined = await get(`blob:${it.src}:${it.id}`, store);
      if (!blob) {
        out.push(null);
        continue;
      }
      const thumb: Blob | undefined = await get(`thumb:${it.src}:${it.id}`, store);
      const sent = await this.space("post", sp.id, {
        name: it.name, size: blob.size, mime: it.mime, caption: buildCaption(metas[i].name, metas[i].meta), hasThumb: !!thumb, media: it.media,
        b64: await toB64(blob), thumb64: thumb ? await toB64(thumb) : undefined,
      });
      out.push(spaceRaw(`space:${sp.id}` as Src, sent));
    }
    return out;
  }
  async leaveSpace(sp: SpaceRef) {
    await this.space("leave", sp.id);
  }
  async deleteSpace(sp: SpaceRef) {
    await this.space("remove_group", sp.id);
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

  // ---- Nimbus TV shared libraries (demo: channels kept in this browser) -------------------------
  // A friend is another account, so the demo can't really share. Tests copy a channel from one
  // browser's demo to another with __nimbusDemoShareExport / __nimbusDemoShareImport (only when
  // __NIMBUS_TEST_SHARES__ is set).

  private async channels(): Promise<DemoChannel[]> {
    return (await get("share-channels", store)) || [];
  }

  private async saveChannels(c: DemoChannel[]) {
    await set("share-channels", c, store);
  }

  private async channel(id: string): Promise<DemoChannel | undefined> {
    return (await this.channels()).find((c) => c.id === id && !c.deleted);
  }

  openShare() {
    /* nothing to set up */
  }

  async createShare(title: string, about: FileMeta) {
    const id = String(1_000_000_000 + Math.floor(Math.random() * 1_000_000_000));
    const link = `https://t.me/+demo${id}`;
    await this.saveChannels([...(await this.channels()), { id, hash: "demo", title, creator: true, link }]);
    await this.mutate(async (all) => {
      all.push({ src: `share:${id}`, id: await this.nextId(), date: Date.now(), name: "", size: 0, mime: "", caption: buildCaption("", about), hasThumb: false, folderMarker: true });
    });
    return { id, hash: "demo", link };
  }

  async deleteShare(ch: ShareRef) {
    await this.saveChannels((await this.channels()).map((c) => (c.id === ch.id ? { ...c, deleted: true } : c)));
    const gone = (await this.records()).filter((r) => r.src === `share:${ch.id}`);
    await this.remove(gone.map((r) => this.toRaw(r)));
  }

  // Album links: the demo keeps an album as a share channel and copies the files into it.
  async createAlbum(title: string) {
    const id = String(1_000_000_000 + Math.floor(Math.random() * 1_000_000_000));
    const link = `https://t.me/+demo${id}`;
    await this.saveChannels([...(await this.channels()), { id, hash: "demo", title, creator: true, link }]);
    return { id, hash: "demo", link };
  }

  async albumPhotos(ch: ShareRef, photos: { name: string; bytes: Uint8Array }[]) {
    if (!(await this.channel(ch.id))) throw new ShareGoneError();
    const src = `share:${ch.id}` as Src;
    await this.mutate(async (all) => {
      for (const p of photos) {
        const id = await this.nextId();
        const mime = /\.png$/i.test(p.name) ? "image/png" : /\.webp$/i.test(p.name) ? "image/webp" : "image/jpeg";
        await set(`blob:${src}:${id}`, new Blob([p.bytes as BlobPart], { type: mime }), store);
        all.push({ src, id, date: Date.now(), name: p.name, size: p.bytes.length, mime, caption: "", hasThumb: false });
      }
    });
  }

  async albumForward(ch: ShareRef, items: RawItem[]) {
    if (!(await this.channel(ch.id))) throw new ShareGoneError();
    const src = `share:${ch.id}` as Src;
    await this.mutate(async (all) => {
      for (const it of items) {
        const r = all.find((x) => x.src === it.src && x.id === it.id);
        if (!r || (it.src !== "main" && it.src !== "saved")) continue;
        const id = await this.nextId();
        const blob = await get(`blob:${it.src}:${it.id}`, store);
        if (blob) await set(`blob:${src}:${id}`, blob, store);
        all.push({ ...r, src, id, date: Date.now(), caption: "" });
      }
    });
  }

  async albumPublic(ch: ShareRef, on: boolean) {
    const c = await this.channel(ch.id);
    if (!c) throw new ShareGoneError();
    const name = on ? `nimbus_demo${ch.id.slice(-6)}` : undefined;
    const link = on ? `https://t.me/${name}` : `https://t.me/+demo${ch.id}x${Date.now() % 1000}`;
    await this.saveChannels((await this.channels()).map((x) => (x.id === ch.id ? { ...x, link } : x)));
    return { link, username: name };
  }

  async shareItems(ch: ShareRef): Promise<RawItem[]> {
    const c = await this.channel(ch.id);
    if (!c || (!c.creator && c.left)) throw new ShareGoneError();
    return (await this.records()).filter((r) => r.src === `share:${ch.id}`).map((r) => this.toRaw(r));
  }

  async copyToShare(ch: ShareRef, items: RawItem[], metas: { meta: FileMeta; name: string }[]) {
    if (!(await this.channel(ch.id))) throw new ShareGoneError();
    const src = `share:${ch.id}` as Src;
    return this.mutate(async (all) => {
      const out: (RawItem | null)[] = [];
      for (const [i, it] of items.entries()) {
        const r = all.find((x) => x.src === it.src && x.id === it.id);
        if (!r || (it.src !== "main" && it.src !== "saved")) {
          out.push(null);
          continue;
        }
        const id = await this.nextId();
        const blob = await get(`blob:${it.src}:${it.id}`, store);
        if (blob) await set(`blob:${src}:${id}`, blob, store);
        const thumb = await get(`thumb:${it.src}:${it.id}`, store);
        if (thumb) await set(`thumb:${src}:${id}`, thumb, store);
        const c: DemoRecord = { ...r, src, id, date: Date.now(), caption: buildCaption(metas[i].name, metas[i].meta) };
        all.push(c);
        out.push(this.toRaw(c));
      }
      return out;
    });
  }

  async editInShare(ch: ShareRef, item: RawItem, meta: FileMeta, name: string) {
    await this.updateMeta({ ...item, src: `share:${ch.id}` }, meta, name);
  }

  async removeFromShare(ch: ShareRef, items: RawItem[]) {
    await this.remove(items.map((i) => ({ ...i, src: `share:${ch.id}` as Src })));
  }

  async findShares(): Promise<IncomingShare[]> {
    return (await this.channels()).filter((c) => !c.creator && !c.left && !c.deleted).map(({ id, hash, title }) => ({ id, hash, title }));
  }

  async joinShare(link: string): Promise<IncomingShare> {
    const all = await this.channels();
    const c = all.find((x) => x.link && link.trim().replace(/^https?:\/\//, "") === x.link.replace(/^https?:\/\//, ""));
    if (!c || c.deleted) throw new Error("This invite link doesn't work any more. Ask for a new one.");
    if (c.left) await this.saveChannels(all.map((x) => (x === c ? { ...x, left: false } : x)));
    return { id: c.id, hash: c.hash, title: c.title };
  }

  // ---- watch parties (in memory: a party lasts while the app is open) --------------------------
  private parties = new Map<string, DemoParty>();
  private partyEars = new Map<string, Set<() => void>>();
  /** Without a test playing the server, this browser numbers its own messages. */
  private partyServer = true;
  private outbox: any[] = [];
  private sent = new Map<string, (id: number) => void>();

  private partyOf(p: PartyRef): DemoParty {
    const x = this.parties.get(p.id);
    if (!x || x.ended || x.left || !x.joined) throw new PartyEndedError();
    return x;
  }
  private hear(id: string) {
    for (const cb of this.partyEars.get(id) || []) setTimeout(cb, 0);
  }
  /** Tests: what the server hands out. `quiet`: no live hint (the app has to read the group to see it). */
  private partyIn(events: any[]) {
    for (const ev of events) {
      const p = this.parties.get(ev.party);
      if (!p) continue;
      if (ev.end) p.ended = true;
      else if (!p.msgs.some((m) => m.id === ev.id)) {
        p.msgs.push({ id: ev.id, text: ev.text, date: ev.date, from: ev.from });
        p.msgs.sort((a, b) => a.id - b.id);
      }
      if (ev.nonce && this.sent.has(ev.nonce)) {
        this.sent.get(ev.nonce)!(ev.id);
        this.sent.delete(ev.nonce);
      }
      if (!ev.quiet) this.hear(ev.party);
    }
  }

  async createParty(title: string, first: string) {
    const id = String(Math.floor(1e9 + Math.random() * 9e9));
    const p: DemoParty = { id, hash: "demo", title, link: `https://t.me/+party${id}`, mine: true, joined: true, date: Date.now(), msgs: [] };
    this.parties.set(id, p);
    if (!this.partyServer) this.outbox.push({ party: id, created: { id, hash: p.hash, title, link: p.link, date: p.date } });
    await this.sendParty(p, first);
    return { id, hash: p.hash, link: p.link };
  }

  async joinParty(link: string) {
    const p = [...this.parties.values()].find((x) => x.link === link.trim() && !x.ended);
    if (!p) throw new Error("This invite link doesn't work any more. Ask for a new one.");
    p.joined = true;
    p.left = false;
    return { id: p.id, hash: p.hash, title: p.title };
  }

  async findParties() {
    return [...this.parties.values()].filter((p) => p.joined && !p.left && !p.ended).map((p) => ({ id: p.id, hash: p.hash, title: p.title, mine: p.mine, date: p.date }));
  }

  async partyMessages(ref: PartyRef, after: number): Promise<PartyMessage[]> {
    // Like Telegram: the newest 100 after it (a long gap skips the oldest), oldest first.
    return this.partyOf(ref).msgs.filter((m) => m.id > after).slice(-100);
  }

  async sendParty(ref: PartyRef, text: string): Promise<number> {
    const p = this.partyOf(ref);
    if (this.partyServer) {
      const id = (p.msgs[p.msgs.length - 1]?.id || 0) + 1;
      p.msgs.push({ id, text, date: Date.now(), from: "demo" });
      this.hear(p.id);
      return id;
    }
    const nonce = Math.random().toString(36).slice(2);
    this.outbox.push({ party: p.id, nonce, text, date: Date.now(), from: "demo" });
    return new Promise<number>((res) => this.sent.set(nonce, res));
  }

  onParty(ref: PartyRef, cb: () => void) {
    if (!this.partyEars.has(ref.id)) this.partyEars.set(ref.id, new Set());
    this.partyEars.get(ref.id)!.add(cb);
    return () => this.partyEars.get(ref.id)?.delete(cb);
  }

  async leaveParty(ref: PartyRef) {
    const p = this.parties.get(ref.id);
    if (p) p.left = true;
  }

  async endParty(ref: PartyRef) {
    const p = this.parties.get(ref.id);
    if (p) p.ended = true;
    if (!this.partyServer) this.outbox.push({ party: ref.id, end: true });
  }

  async leaveShare(ch: ShareRef) {
    await this.saveChannels((await this.channels()).map((c) => (c.id === ch.id ? { ...c, left: true } : c)));
  }

  /** Tests: everything in one of this browser's share channels, files included. */
  async exportShare(id: string) {
    const channel = (await this.channels()).find((c) => c.id === id);
    const records = (await this.records()).filter((r) => r.src === `share:${id}`);
    const blobs: Record<string, { type: string; b64: string }> = {};
    for (const r of records) {
      for (const k of [`blob:${r.src}:${r.id}`, `thumb:${r.src}:${r.id}`]) {
        const b: Blob | undefined = await get(k, store);
        if (!b) continue;
        const bytes = new Uint8Array(await b.arrayBuffer());
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        blobs[k] = { type: b.type, b64: btoa(bin) };
      }
    }
    return { channel, records, blobs };
  }

  /** Tests: put another browser's share channel here, as one this account joined (or mark it deleted). */
  async importShare(data: { channel?: DemoChannel; records: DemoRecord[]; blobs: Record<string, { type: string; b64: string }> }) {
    if (!data.channel) return;
    const ch = { ...data.channel, creator: false };
    const others = (await this.channels()).filter((c) => c.id !== ch.id);
    const was = (await this.channels()).find((c) => c.id === ch.id);
    await this.saveChannels([...others, { ...ch, left: was ? was.left : !!data.channel.left }]);
    const src = `share:${ch.id}`;
    await this.mutate(async (all) => {
      const keep = all.filter((r) => r.src !== src);
      all.splice(0, all.length, ...keep, ...(ch.deleted ? [] : data.records));
    });
    for (const [k, v] of Object.entries(data.blobs)) {
      const bin = atob(v.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      await set(k, new Blob([bytes], { type: v.type }), store);
    }
  }

  // ---- Telegram chats (demo: a few sample chats with pictures and documents) -------------------

  async browseChats(): Promise<ChatRef[]> {
    await this.seeded();
    return DEMO_CHATS;
  }

  // Once per run, even when several pages are asked for at once (they'd each seed it otherwise).
  private seeding: Promise<void> | null = null;
  private seeded() {
    return (this.seeding ||= (async () => {
      await this.seedChats();
      await this.seedForum();
    })().catch((e) => {
      this.seeding = null;
      throw e;
    }));
  }

  // A big group with topics (anime releases), to show copying everything and topics. Its own seed
  // key, so demo libraries made before it get it too.
  private async seedForum() {
    if (await get("chats-seeded-forum", store)) return;
    await set("chats-seeded-forum", true, store);
    const files: { name: string; topic: number; caption: string }[] = [];
    for (let e = 1; e <= 28; e++) files.push({ name: `[SubsPlease] Sousou no Frieren - ${String(e).padStart(2, "0")} (1080p).mkv`, topic: 10, caption: `Frieren episode ${e}` });
    for (let e = 1; e <= 24; e++) files.push({ name: `[Erai-raws] Dungeon Meshi - ${String(e).padStart(2, "0")} [1080p].mkv`, topic: 20, caption: "" });
    for (let i = 1; i <= 100; i++) files.push({ name: `N-${4294968900 + i}.mp4`, topic: 1, caption: i % 3 ? `Clip ${i}` : "" });
    await this.mutate(async (all) => {
      for (const [i, f] of files.entries()) {
        const id = await this.nextId();
        const blob = new Blob([`demo video ${f.name}\n`.repeat(40)], { type: "video/mp4" });
        await set(`blob:chat:demo-anime:${id}`, blob, store);
        all.push({ src: "chat:demo-anime" as Src, id, date: Date.now() - (files.length - i) * 600_000, name: f.name, size: blob.size, mime: "video/mp4", caption: f.caption, hasThumb: false, media: { w: 1920, h: 1080, dur: 1420 }, topic: f.topic });
      }
    });
  }

  async chatTopics(chatId: string): Promise<ChatTopic[]> {
    return chatId === "demo-anime" ? DEMO_TOPICS : [];
  }

  async copyMark(): Promise<number> {
    return Math.max(0, ...(await this.records()).filter((r) => r.src === "main").map((r) => r.id));
  }

  async findCopies(items: RawItem[], afterId: number): Promise<(RawItem | null)[]> {
    const main = (await this.records()).filter((r) => r.src === "main" && r.from && r.id > afterId).sort((a, b) => a.id - b.id);
    const used = new Set<number>();
    return items.map((it) => {
      const r = main.find((m) => m.from === it.doc && !used.has(m.id));
      if (!r) return null;
      used.add(r.id);
      return this.toRaw(r);
    });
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

  async chatMedia(chatId: string, o: ChatMediaOpts) {
    await this.seeded();
    const q = (o.query || "").trim().toLowerCase();
    const limit = Math.max(1, Math.min(100, o.limit || 60));
    const kindOk = (m: string) =>
      o.kind === "all" || (o.kind === "video" ? m.startsWith("video/") : o.kind === "photo" ? m.startsWith("image/") : o.kind === "music" ? m.startsWith("audio/") : !m.startsWith("image/"));
    const list = (await this.records())
      .filter((r) => r.src === `chat:${chatId}` && (!o.topic || (r.topic || 1) === o.topic) && kindOk(r.mime) && (!q || `${r.name} ${r.caption}`.toLowerCase().includes(q)))
      .sort((a, b) => b.id - a.id);
    const older = list.filter((r) => !o.before || r.id < o.before);
    const page = older.slice(0, limit);
    const forum = chatId === "demo-anime";
    const items = page.map((r) => ({
      ...this.toRaw(r), meta: null, text: parseCaption(r.caption) ? undefined : r.caption || undefined,
      doc: `${r.src}:${r.id}`, ...(forum ? { topic: r.topic || 1 } : {}),
    }));
    return { items, next: older.length > limit ? page[page.length - 1].id : undefined, count: list.length };
  }

  // ---- Copy on a second Telegram account (here: a second list in this browser) ----
  async copyChannels() {
    return { own: [], posting: [] };
  }
  async copyInto(to: CopyChannel, items: RawItem[]): Promise<(number | null)[]> {
    const delay = demoDelay();
    if (delay) await sleep(delay);
    const flood = Number((globalThis as any).__NIMBUS_TEST_FLOOD__) || 0;
    if (flood > 0) {
      (globalThis as any).__NIMBUS_TEST_FLOOD__ = 0;
      throw Object.assign(new Error(`A wait of ${flood} seconds is required (caused by FLOOD_WAIT_${flood})`), { seconds: flood });
    }
    return this.mutate(async (all) => {
      const out: (number | null)[] = [];
      for (const i of items) {
        const r = all.find((x) => x.src === i.src && x.id === i.id);
        if (!r) {
          out.push(null);
          continue;
        }
        const id = await this.nextId();
        all.push({ ...r, src: `copy:${to.id}` as Src, id, from: `${i.src}:${i.id}` });
        out.push(id);
      }
      return out;
    });
  }
  private async copied(to: CopyChannel) {
    return (await this.records()).filter((r) => (r.src as string) === `copy:${to.id}`);
  }
  async copyDetails(to: CopyChannel, id: number, meta: FileMeta, displayName: string) {
    return this.mutate(async (all) => {
      const r = all.find((x) => (x.src as string) === `copy:${to.id}` && x.id === id);
      if (r) r.caption = buildCaption(displayName, meta);
      return !!r;
    });
  }
  async copyNewest(to: CopyChannel) {
    return Math.max(0, ...(await this.copied(to)).map((r) => r.id));
  }
  async copyList(to: CopyChannel) {
    return (await this.copied(to)).map((r) => ({ id: r.id, doc: r.folderMarker ? "" : r.from!, item: { meta: parseCaption(r.caption), folderMarker: r.folderMarker } }));
  }
  async fileIds(items: RawItem[]) {
    return items.map((i) => (i.folderMarker ? "" : `${i.src}:${i.id}`));
  }

  async copyFromChat(items: RawItem[]): Promise<(RawItem | null)[]> {
    // Tests: Telegram asking to slow down (once).
    const flood = Number((globalThis as any).__NIMBUS_TEST_FLOOD__) || 0;
    if (flood > 0) {
      (globalThis as any).__NIMBUS_TEST_FLOOD__ = 0;
      throw Object.assign(new Error(`A wait of ${flood} seconds is required (caused by FLOOD_WAIT_${flood})`), { seconds: flood });
    }
    const out: (RawItem | null)[] = [];
    for (const it of items) {
      const blob: Blob | undefined = await this.blobOf(it).catch(() => undefined);
      if (!blob) {
        out.push(null);
        continue;
      }
      const rec = await this.mutate(async (all) => {
        const id = await this.nextId();
        await set(`blob:main:${id}`, blob, store);
        const r: DemoRecord = { src: "main", id, date: Date.now(), name: it.name, size: blob.size, mime: it.mime, caption: "", hasThumb: false, media: it.media, from: it.doc || `${it.src}:${it.id}` };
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
  { id: "demo-anime", title: "Anime releases (demo)", kind: "group", forum: true },
  { id: "demo-club", title: "Movie club", kind: "group" },
  { id: "demo-photos", title: "Photo drops", kind: "channel" },
  { id: "demo-friend", title: "Alex (demo)", kind: "user" },
];

const DEMO_TOPICS: ChatTopic[] = [
  { id: 1, title: "General" },
  { id: 10, title: "Frieren" },
  { id: 20, title: "Dungeon Meshi" },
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
