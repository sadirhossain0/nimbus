/**
 * Stores files in the user's own Telegram account (private channel or Saved Messages).
 *
 * Uploads are done chunk by chunk (512 KB) instead of with GramJS's uploadFile, which
 * reads the whole file into memory in the browser. Reading chunk by chunk keeps memory
 * low for multi-GB files and lets an interrupted upload resume where it stopped.
 */
import bigInt from "big-integer";
import { Buffer } from "buffer";
import { createStore, del, get, set } from "idb-keyval";
import { Api, TelegramClient } from "telegram";
import { CustomFile } from "telegram/client/uploads";
import { generateRandomBytes, generateRandomLong, readBigIntFromBuffer } from "telegram/Helpers";
import { Raw } from "telegram/events";
import { StringSession } from "telegram/sessions";
import { getFileInfo } from "telegram/Utils";
import { APP_NAME, CHANNEL_TITLE, CHUNK, META_TAG, NS } from "../config";
import { buildCaption, COPY_TITLE, guessMime, parseCaption, PARTY_SUFFIX, SHARE_SUFFIX, SPACE_SUFFIX } from "./meta";
import type { CopiedItem } from "./accountCopyPlan";
import type { Account, Backend, ChatRef, CopyChannel, FileMeta, FinishOpts, IncomingShare, PartyMessage, PartyRef, RawItem, ShareRef, SpaceInfo, SpacePerson, SpaceRef, Src, UploadSession, ChatMediaKind, ChatMediaOpts, ChatTopic } from "./types";
import { MissingChunkError, PartyEndedError, ShareGoneError } from "./types";

const resumeStore = createStore(`${NS}-tg-resume`, "uploads");
/** Telegram keeps uploaded-but-unsent parts for a limited time; don't resume older uploads. */
const RESUME_MAX_AGE = 20 * 60 * 60 * 1000;
const BIG_FILE = 10 * 1024 * 1024;

export interface ChannelRef {
  id: string;
  hash: string;
  title: string;
}

export function makeClient(apiId: number, apiHash: string, session = "") {
  // Tests only: a stand-in Telegram server under the real client (set before the app loads).
  const fake = (globalThis as any).__NIMBUS_TEST_TELEGRAM__;
  if (typeof fake === "function") return fake({ TelegramClient, StringSession, Api }, apiId, apiHash, session) as TelegramClient;
  return new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 5,
    useWSS: true,
    deviceModel: `${APP_NAME} Web`,
    appVersion: "1.0",
    systemVersion: navigator.userAgent.includes("Android") ? "Android" : "Web",
  });
}

/** Find this app's private channel, or create it. Every chat is checked first (not just the most
 *  recent few hundred), so someone with many chats doesn't get a second, empty storage channel. */
export async function findOrCreateChannel(client: TelegramClient): Promise<ChannelRef> {
  for await (const d of client.iterDialogs({})) {
    const e: any = d.entity;
    if (e instanceof Api.Channel && e.title === CHANNEL_TITLE && e.creator && e.broadcast) {
      return { id: e.id.toString(), hash: e.accessHash!.toString(), title: e.title };
    }
  }
  const res: any = await client.invoke(
    new Api.channels.CreateChannel({
      title: CHANNEL_TITLE,
      about: `Private storage for ${APP_NAME}. Files here are managed by the app.`,
      broadcast: true,
    }),
  );
  const ch = res.chats[0] as Api.Channel;
  return { id: ch.id.toString(), hash: ch.accessHash!.toString(), title: ch.title };
}

/**
 * On a second account (`other`, signed in only for this): a private channel it owns, where `mine` may
 * post and change (or delete) its own posts, and nothing else.
 */
export async function makeCopyChannel(mine: TelegramClient, other: TelegramClient): Promise<CopyChannel> {
  const me: any = await mine.getMe();
  const them: any = await other.getMe();
  if (me.id.toString() === them.id.toString()) throw new Error("That's the account you're using now. Sign in with your other phone number.");
  const name = [me.firstName, me.lastName].filter(Boolean).join(" ") || me.username || "library";
  const res: any = await other.invoke(
    new Api.channels.CreateChannel({ title: `${COPY_TITLE}${name}`.slice(0, 128), about: `A copy of a ${APP_NAME} library. Don't delete it; to use it, sign in to ${APP_NAME} with this account.`, broadcast: true }),
  );
  const c = res.chats?.find((x: any) => x instanceof Api.Channel) as Api.Channel | undefined;
  if (!c) throw new Error("Telegram didn't create the channel. Try again.");
  const there = { id: c.id.toString(), hash: c.accessHash!.toString() };
  try {
    const inv: any = await other.invoke(new Api.messages.ExportChatInvite({ peer: sharePeer(there), title: APP_NAME, usageLimit: 1 }));
    const hash = inviteHash(String(inv?.link || ""));
    if (!hash) throw new Error("Telegram didn't make an invite link. Try again.");
    const joined: any = await mine.invoke(new Api.messages.ImportChatInvite({ hash }));
    const seen = joined.chats?.find((x: any) => x instanceof Api.Channel && x.id.toString() === there.id) as Api.Channel | undefined;
    if (!seen) throw new Error("Your main account couldn't join the new channel. Try again.");
    const people: any = await other.invoke(new Api.channels.GetParticipants({ channel: inputChannel(there), filter: new Api.ChannelParticipantsRecent(), offset: 0, limit: 10, hash: bigInt.zero }));
    const user = people.users?.find((u: any) => u instanceof Api.User && u.id.toString() === me.id.toString()) as Api.User | undefined;
    if (!user) throw new Error("Your main account couldn't join the new channel. Try again.");
    await other.invoke(
      new Api.channels.EditAdmin({
        channel: inputChannel(there), userId: new Api.InputUser({ userId: user.id, accessHash: user.accessHash! }),
        adminRights: new Api.ChatAdminRights({ postMessages: true }), rank: APP_NAME,
      }),
    );
    await other.invoke(new Api.messages.EditExportedChatInvite({ peer: sharePeer(there), link: String(inv.link), revoked: true })).catch(() => {});
    return { id: there.id, hash: seen.accessHash!.toString(), title: c.title };
  } catch (e) {
    // Don't leave a half-made channel behind.
    await other.invoke(new Api.channels.DeleteChannel({ channel: inputChannel(there) })).catch(() => {});
    throw e;
  }
}

/** Captions and markers are sent as plain text: GramJS would otherwise read **, __, ~~, ` and
 *  [text](link) in names, notes or the details line as Markdown and remove them. */
const PLAIN = false as any;

function errText(e: any) {
  return String(e?.errorMessage || e?.message || e);
}

export class TelegramBackend implements Backend {
  kind = "telegram" as const;
  private cache = new Map<string, Api.Message>();

  constructor(
    public client: TelegramClient,
    private dest: "channel" | "saved",
    private channel?: ChannelRef,
  ) {}

  private peer(src: Src): any {
    if (src.startsWith("chat:")) {
      const p = this.chats.get(src.slice(5));
      if (!p) throw new Error("Open the chat again to load its files.");
      return p;
    }
    if (src.startsWith("share:")) {
      const ch = this.shares.get(src.slice(6));
      if (!ch) throw new Error("This shared library isn't available any more.");
      return sharePeer(ch);
    }
    if (src.startsWith("space:")) return sharePeer(this.spaceOf(src));
    if (src !== "main" && src !== "saved") throw new Error(`Unknown storage: ${src}`);
    if (src === "saved" || this.dest === "saved" || !this.channel) return new Api.InputPeerSelf();
    return new Api.InputPeerChannel({
      channelId: bigInt(this.channel.id),
      accessHash: bigInt(this.channel.hash),
    });
  }

  async account(): Promise<Account> {
    const me: any = await this.client.getMe();
    const name = [me.firstName, me.lastName].filter(Boolean).join(" ") || me.username || "Telegram user";
    return { id: me.id.toString(), name, username: me.username || undefined, phone: me.phone || undefined };
  }

  destinationLabel() {
    return this.dest === "saved" ? "Saved Messages" : this.channel?.title || "Private channel";
  }

  storageId() {
    return this.dest === "saved" || !this.channel ? "saved" : `channel-${this.channel.id}`;
  }

  private toRaw(msg: Api.Message, src: Src): RawItem | null {
    const meta = parseCaption(msg.message);
    const media: any = msg.media;
    const base = { src, id: msg.id, date: msg.date * 1000, meta };
    if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) {
      const doc = media.document;
      const fn = doc.attributes.find((a) => a instanceof Api.DocumentAttributeFilename) as any;
      const mime = doc.mimeType || "application/octet-stream";
      const name = fn?.fileName || `file_${msg.id}${mimeExt(mime)}`;
      const hasThumb = !!doc.thumbs?.some((t) => t instanceof Api.PhotoSize || t instanceof Api.PhotoSizeProgressive);
      const vid = doc.attributes.find((a) => a instanceof Api.DocumentAttributeVideo) as Api.DocumentAttributeVideo | undefined;
      const img = doc.attributes.find((a) => a instanceof Api.DocumentAttributeImageSize) as Api.DocumentAttributeImageSize | undefined;
      const info = vid ? { w: vid.w, h: vid.h, dur: Math.round(Number(vid.duration) || 0) } : img ? { w: img.w, h: img.h } : undefined;
      return { ...base, name, size: Number(doc.size), mime, hasThumb, media: info };
    }
    if (media instanceof Api.MessageMediaPhoto && media.photo instanceof Api.Photo) {
      const size = Math.max(
        0,
        ...media.photo.sizes.map((s: any) => (s.sizes ? Math.max(...s.sizes) : s.size || 0)),
      );
      const big = media.photo.sizes.filter((s: any) => s.w && s.h).sort((a: any, b: any) => b.w * b.h - a.w * a.h)[0] as any;
      return { ...base, name: `photo_${msg.id}.jpg`, size, mime: "image/jpeg", hasThumb: true, media: big ? { w: big.w, h: big.h } : undefined };
    }
    if (!media && (meta?.k === "folder" || meta?.k === "vault" || meta?.k === "prefs" || meta?.k === "links" || meta?.k === "profiles" || meta?.k === "mylist" || meta?.k === "share" || meta?.k === "about")) {
      return { ...base, name: "", size: 0, mime: "", hasThumb: false, folderMarker: true };
    }
    return null;
  }

  async list(onProgress?: (n: number) => void): Promise<RawItem[]> {
    const out: RawItem[] = [];
    let n = 0;
    const take = async (src: Src, params: any) => {
      for await (const msg of this.client.iterMessages(this.peer(src), params)) {
        const m = msg as Api.Message;
        if (!(m instanceof Api.Message)) continue;
        const raw = this.toRaw(m, src);
        if (raw) {
          this.cache.set(`${src}:${m.id}`, m);
          out.push(raw);
        }
        if (++n % 100 === 0) onProgress?.(n);
      }
    };
    await take("main", { limit: undefined });
    // When storage is a channel, also pick up files quick-saved to Saved Messages by the app.
    if (this.dest === "channel") await take("saved", { limit: undefined, search: META_TAG });
    onProgress?.(n);
    return out;
  }

  private async message(item: RawItem, refresh = false): Promise<Api.Message> {
    const k = `${item.src}:${item.id}`;
    if (!refresh && this.cache.has(k)) return this.cache.get(k)!;
    const [m] = (await this.client.getMessages(this.peer(item.src), { ids: [item.id] })) as any[];
    if (!m) throw new Error("This file no longer exists in Telegram.");
    this.cache.set(k, m);
    return m;
  }

  // ---- upload ------------------------------------------------------------

  async beginUpload(size: number, name: string, resumeKey?: string): Promise<UploadSession> {
    const totalParts = Math.max(1, Math.ceil(size / CHUNK));
    let fileId = readBigIntFromBuffer(generateRandomBytes(8), true, true).toString();
    let done: number[] = [];
    if (resumeKey) {
      const prev = await get(resumeKey, resumeStore);
      if (prev && prev.size === size && Date.now() - prev.started < RESUME_MAX_AGE) {
        fileId = prev.fileId;
        done = prev.done;
      } else {
        await set(resumeKey, { size, fileId, done: [], started: Date.now() }, resumeStore);
      }
    }
    return { size, totalParts, done: new Set(done), resumeKey, data: { fileId, name, saving: null } };
  }

  async uploadChunk(s: UploadSession, index: number, bytes: Uint8Array) {
    const fileId = bigInt(s.data.fileId);
    const req =
      s.size > BIG_FILE
        ? new Api.upload.SaveBigFilePart({ fileId, filePart: index, fileTotalParts: s.totalParts, bytes: Buffer.from(bytes) })
        : new Api.upload.SaveFilePart({ fileId, filePart: index, bytes: Buffer.from(bytes) });
    for (let attempt = 0; ; attempt++) {
      try {
        const ok = await this.client.invoke(req);
        if (!ok) throw new Error("Telegram rejected a file part");
        break;
      } catch (e: any) {
        if (attempt >= 4 || /FILE_PARTS_INVALID|FILE_PART_.*INVALID|AUTH_KEY/.test(errText(e))) throw e;
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
    s.done.add(index);
    if (s.resumeKey) this.saveResume(s);
  }

  private saveResume(s: UploadSession) {
    // Coalesce writes; parts finish in parallel.
    if (s.data.saving) return;
    s.data.saving = setTimeout(async () => {
      s.data.saving = null;
      const prev = (await get(s.resumeKey!, resumeStore)) || { started: Date.now() };
      await set(s.resumeKey!, { ...prev, size: s.size, fileId: s.data.fileId, done: [...s.done] }, resumeStore);
    }, 500);
  }

  async finishUpload(s: UploadSession, o: FinishOpts): Promise<RawItem> {
    const id = bigInt(s.data.fileId);
    const file =
      s.size > BIG_FILE
        ? new Api.InputFileBig({ id, parts: s.totalParts, name: o.name })
        : new Api.InputFile({ id, parts: s.totalParts, name: o.name, md5Checksum: "" });
    let thumb: any;
    if (o.thumb) {
      const buf = Buffer.from(await o.thumb.arrayBuffer());
      thumb = await this.client.uploadFile({ file: new CustomFile("thumb.jpg", buf.length, "", buf), workers: 1 });
    }
    const attributes: any[] = [new Api.DocumentAttributeFilename({ fileName: o.name })];
    if (o.image) attributes.push(new Api.DocumentAttributeImageSize({ w: o.image.w, h: o.image.h }));
    if (o.video) {
      attributes.push(
        new Api.DocumentAttributeVideo({
          duration: o.video.duration,
          w: o.video.w,
          h: o.video.h,
          supportsStreaming: true,
        }),
      );
    }
    const peer = this.peer(o.src);
    let result: any;
    try {
      result = await this.client.invoke(
        new Api.messages.SendMedia({
          peer,
          media: new Api.InputMediaUploadedDocument({
            file,
            mimeType: o.mime || "application/octet-stream",
            attributes,
            thumb,
            forceFile: true, // keep the original file, no re-compression
          }),
          message: buildCaption(o.displayName, o.meta),
          randomId: generateRandomLong(),
          silent: o.src.startsWith("space:"), // a shared space doesn't buzz everyone for each file
        }),
      );
    } catch (e: any) {
      const m = /FILE_PART_(\d+)_MISSING/.exec(errText(e));
      if (m) {
        s.done.delete(Number(m[1]));
        throw new MissingChunkError(Number(m[1]));
      }
      throw e;
    }
    if (s.data.saving) clearTimeout(s.data.saving);
    if (s.resumeKey) await del(s.resumeKey, resumeStore);
    const msg = findSentMessage(result) || ((await this.client.getMessages(peer, { limit: 1 })) as any[])[0];
    const raw = this.toRaw(msg, o.src);
    if (!raw) throw new Error("Upload finished but the message could not be read back.");
    this.cache.set(`${o.src}:${msg.id}`, msg);
    return raw;
  }

  // ---- download ----------------------------------------------------------

  async readChunks(item: RawItem, first: number, count: number): Promise<Uint8Array[]> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const msg = await this.message(item, attempt > 0);
        const info: any = getFileInfo(msg.media as any);
        const out: Uint8Array[] = [];
        for await (const chunk of this.client.iterDownload({
          file: info.location,
          dcId: info.dcId,
          offset: bigInt(first).multiply(CHUNK),
          requestSize: CHUNK,
          limit: count,
          fileSize: bigInt(item.size),
        })) {
          out.push(new Uint8Array(chunk as any));
        }
        return out;
      } catch (e: any) {
        // File references expire after a while; fetch the message again and retry once.
        if (attempt === 0 && /FILE_REFERENCE/.test(errText(e))) continue;
        throw e;
      }
    }
    return [];
  }

  async thumbnail(item: RawItem): Promise<Blob | null> {
    const msg = await this.message(item);
    const media: any = msg.media;
    let thumb: any;
    if (media?.document?.thumbs) {
      const sized = media.document.thumbs.filter(
        (t: any) => t instanceof Api.PhotoSize || t instanceof Api.PhotoSizeProgressive,
      );
      thumb = sized.sort((a: any, b: any) => (a.w || 0) - (b.w || 0)).pop();
    } else if (media?.photo?.sizes) {
      const sized = media.photo.sizes.filter((t: any) => t instanceof Api.PhotoSize || t instanceof Api.PhotoSizeProgressive);
      thumb = sized.find((t: any) => t.type === "m") || sized[0];
    }
    if (!thumb) return null;
    const buf = (await this.client.downloadMedia(msg, { thumb })) as Buffer;
    return buf?.length ? new Blob([new Uint8Array(buf)], { type: "image/jpeg" }) : null;
  }

  // ---- edit / delete -----------------------------------------------------

  async updateMeta(item: RawItem, meta: FileMeta, displayName: string) {
    try {
      await this.client.editMessage(this.peer(item.src), { message: item.id, text: buildCaption(displayName, meta), parseMode: PLAIN });
    } catch (e: any) {
      const t = errText(e);
      if (t.includes("MESSAGE_NOT_MODIFIED")) return;
      if (t.includes("EDIT_TIME_EXPIRED")) {
        throw new Error("Telegram no longer allows editing this message, so it can't be moved or renamed.");
      }
      throw e;
    }
    this.cache.delete(`${item.src}:${item.id}`);
  }

  async copy(item: RawItem, meta: FileMeta, displayName: string): Promise<RawItem> {
    const peer = this.peer(item.src);
    const [msg] = (await this.client.forwardMessages(peer, { messages: [item.id], fromPeer: peer, dropAuthor: true } as any)) as any[];
    if (!msg) throw new Error("Copy failed");
    await this.client.editMessage(peer, { message: msg.id, text: buildCaption(displayName, meta), parseMode: PLAIN });
    const fresh = await this.message({ ...item, id: msg.id }, true);
    return this.toRaw(fresh, item.src)!;
  }

  async remove(items: RawItem[]) {
    for (const src of ["main", "saved"] as Src[]) {
      const ids = items.filter((i) => i.src === src).map((i) => i.id);
      for (let i = 0; i < ids.length; i += 100) {
        await this.client.deleteMessages(this.peer(src), ids.slice(i, i + 100), { revoke: true });
      }
      ids.forEach((id) => this.cache.delete(`${src}:${id}`));
    }
  }

  async addFolder(path: string): Promise<RawItem> {
    return this.addMarker({ v: 1, k: "folder", p: path });
  }

  private chats = new Map<string, any>();
  /** Chats that are groups with topics. */
  private forums = new Set<string>();

  async listChats(): Promise<ChatRef[]> {
    const out: ChatRef[] = [{ id: "self", title: "Saved Messages", kind: "saved" }];
    this.chats.set("self", new Api.InputPeerSelf());
    const dialogs = await this.client.getDialogs({ limit: 80 });
    for (const d of dialogs as any[]) {
      const e: any = d.entity;
      if (!e) continue;
      let kind: ChatRef["kind"];
      if (e instanceof Api.User) {
        if (e.self || e.deleted) continue;
        kind = e.bot ? "bot" : "user";
      } else if (e instanceof Api.Chat) {
        if (e.deactivated || e.left) continue;
        kind = "group";
      } else if (e instanceof Api.Channel) {
        if (this.channel && e.id.toString() === this.channel.id) continue; // the storage channel itself
        if (e.left) continue;
        if (!e.megagroup && !e.creator && !e.adminRights?.postMessages) continue; // can't post there
        kind = e.megagroup ? "group" : "channel";
      } else continue;
      const id = String(d.id);
      this.chats.set(id, d.inputEntity);
      const forum = e instanceof Api.Channel && !!e.forum;
      if (forum) this.forums.add(id);
      out.push({ id, title: d.title || d.name || "Chat", kind, ...(forum ? { forum } : {}) });
    }
    return out;
  }

  // ---- Telegram chats: read any group, channel or chat ---------------------------------------

  async browseChats(): Promise<ChatRef[]> {
    const out: ChatRef[] = [];
    const dialogs = await this.client.getDialogs({ limit: 500 });
    for (const d of dialogs as any[]) {
      const e: any = d.entity;
      if (!e) continue;
      let kind: ChatRef["kind"];
      if (e instanceof Api.User) {
        if (e.self || e.deleted) continue;
        kind = e.bot ? "bot" : "user";
      } else if (e instanceof Api.Chat) {
        if (e.deactivated || e.left) continue;
        kind = "group";
      } else if (e instanceof Api.Channel) {
        if (this.channel && e.id.toString() === this.channel.id) continue; // the storage channel itself
        if (e.left) continue;
        kind = e.megagroup ? "group" : "channel";
      } else continue;
      const id = String(d.id);
      this.chats.set(id, d.inputEntity);
      out.push({ id, title: d.title || d.name || "Chat", kind });
    }
    return out;
  }

  async chatMedia(chatId: string, o: ChatMediaOpts) {
    if (!this.chats.has(chatId)) await this.browseChats();
    const peer = this.chats.get(chatId);
    if (!peer) throw new Error("That chat isn't available any more.");
    const filters: Record<string, any> = {
      video: Api.InputMessagesFilterVideo, photo: Api.InputMessagesFilterPhotos,
      file: Api.InputMessagesFilterDocument, music: Api.InputMessagesFilterMusic,
    };
    const limit = Math.max(1, Math.min(100, o.limit || 60));
    const q = o.query?.trim() || "";
    const Filter = filters[o.kind];
    const forum = this.forums.has(chatId);
    let msgs: any[];
    let count: number | undefined;
    if (o.topic && o.topic !== 1) {
      // One topic, filtered by Telegram (not page by page here).
      const res: any = Filter || q
        ? await this.client.invoke(new Api.messages.Search({
            peer, q, filter: Filter ? new Filter() : new Api.InputMessagesFilterEmpty(), topMsgId: o.topic,
            minDate: 0, maxDate: 0, offsetId: o.before || 0, addOffset: 0, limit, maxId: 0, minId: 0, hash: bigInt.zero,
          }))
        : await this.client.invoke(new Api.messages.GetReplies({
            peer, msgId: o.topic, offsetId: o.before || 0, offsetDate: 0, addOffset: 0, limit, maxId: 0, minId: 0, hash: bigInt.zero,
          }));
      msgs = res?.messages || [];
      count = typeof res?.count === "number" ? res.count : msgs.length;
    } else {
      const params: any = { limit };
      if (o.before) params.offsetId = o.before;
      if (Filter) params.filter = new Filter();
      if (q) params.search = q;
      msgs = (await this.client.getMessages(peer, params)) as any[];
      count = (msgs as any).total;
    }
    const src = `chat:${chatId}` as Src;
    const items: RawItem[] = [];
    for (const m of msgs) {
      if (!(m instanceof Api.Message)) continue;
      // General (topic 1) is what isn't posted in any other topic.
      const topic = forum ? (m.replyTo instanceof Api.MessageReplyHeader && m.replyTo.forumTopic ? m.replyTo.replyToTopId || m.replyTo.replyToMsgId || 1 : 1) : undefined;
      if (o.topic === 1 && topic !== 1) continue;
      const raw = this.toRaw(m, src);
      if (!raw || raw.folderMarker) continue;
      // Other people's captions aren't Nimbus details: keep a Nimbus name if it has one, show the rest as text.
      if (raw.meta?.n && !raw.meta.vk) raw.name = raw.meta.n;
      raw.meta = null;
      if (m.message) raw.text = String(m.message).slice(0, 400);
      if (topic !== undefined) raw.topic = topic;
      const doc = docId(m);
      if (doc) raw.doc = doc;
      this.cache.set(`${src}:${m.id}`, m);
      items.push(raw);
    }
    return { items, next: msgs.length === limit ? msgs[msgs.length - 1]?.id : undefined, count };
  }

  async chatTopics(chatId: string): Promise<ChatTopic[]> {
    if (!this.chats.has(chatId)) await this.browseChats();
    const peer = this.chats.get(chatId);
    if (!peer || !this.forums.has(chatId)) return [];
    const out: ChatTopic[] = [];
    let offsetDate = 0, offsetId = 0, offsetTopic = 0;
    for (let page = 0; page < 20; page++) {
      const res: any = await this.client.invoke(new Api.channels.GetForumTopics({ channel: peer, offsetDate, offsetId, offsetTopic, limit: 100 }));
      const topics = (res?.topics || []).filter((t: any) => t instanceof Api.ForumTopic);
      for (const t of topics) if (!out.some((x) => x.id === t.id)) out.push({ id: t.id, title: t.id === 1 ? "General" : String(t.title || "Topic") });
      if (topics.length < 100) break;
      const last = topics[topics.length - 1];
      offsetTopic = last.id;
      offsetId = last.topMessage || 0;
      offsetDate = (res.messages || []).find((m: any) => m.id === offsetId)?.date || 0;
    }
    if (!out.some((t) => t.id === 1)) out.unshift({ id: 1, title: "General" });
    return out.sort((a, b) => (a.id === 1 ? -1 : b.id === 1 ? 1 : 0));
  }

  async copyMark(): Promise<number> {
    const [m] = (await this.client.getMessages(this.peer("main"), { limit: 1 })) as any[];
    return m?.id || 0;
  }

  async findCopies(items: RawItem[], afterId: number): Promise<(RawItem | null)[]> {
    // A copy is the same Telegram file in storage, newer than the mark taken before forwarding
    // (so a copy made earlier, by hand, isn't mistaken for it). Each copy matches one item.
    const want = new Map<string, number[]>();
    items.forEach((it, i) => want.set(it.doc || "", [...(want.get(it.doc || "") || []), i]));
    const out: (RawItem | null)[] = items.map(() => null);
    const msgs = (await this.client.getMessages(this.peer("main"), { limit: Math.min(400, items.length * 2 + 50), minId: afterId })) as any[];
    // Oldest first, like the order they were forwarded in.
    for (const m of msgs.reverse()) {
      if (!(m instanceof Api.Message) || m.id <= afterId) continue;
      const i = want.get(docId(m) || "")?.shift();
      if (i === undefined) continue;
      const raw = this.toRaw(m, "main");
      if (raw) {
        this.cache.set(`main:${m.id}`, m);
        out[i] = raw;
      }
    }
    return out;
  }

  async copyFromChat(items: RawItem[]): Promise<(RawItem | null)[]> {
    const out: (RawItem | null)[] = items.map(() => null);
    const bySrc = new Map<string, number[]>();
    items.forEach((it, i) => bySrc.set(it.src, [...(bySrc.get(it.src) || []), i]));
    for (const [src, idx] of bySrc) {
      for (let k = 0; k < idx.length; k += 100) {
        const batch = idx.slice(k, k + 100);
        const randomId = batch.map(() => generateRandomLong());
        let res: any;
        try {
          res = await this.client.invoke(
            new Api.messages.ForwardMessages({
              fromPeer: this.peer(src as Src),
              toPeer: this.peer("main"),
              id: batch.map((i) => items[i].id),
              randomId,
              dropAuthor: true,
              dropMediaCaptions: true, // the details line is written next
            }),
          );
        } catch (e) {
          if (/FORWARDS_RESTRICTED|NOFORWARDS/i.test(errText(e))) {
            throw new Error("This chat doesn't allow forwarding, so its files can't be copied. You can still open and download them.");
          }
          throw e;
        }
        const newId = new Map<string, number>();
        const msgs = new Map<number, Api.Message>();
        for (const u of res?.updates || []) {
          if (u instanceof Api.UpdateMessageID) newId.set(u.randomId.toString(), u.id);
          else if ((u instanceof Api.UpdateNewChannelMessage || u instanceof Api.UpdateNewMessage) && u.message instanceof Api.Message) msgs.set(u.message.id, u.message);
        }
        batch.forEach((i, j) => {
          const id = newId.get(randomId[j].toString());
          const m = id === undefined ? undefined : msgs.get(id);
          const raw = m ? this.toRaw(m, "main") : null;
          if (m && raw) {
            this.cache.set(`main:${m.id}`, m);
            out[i] = raw;
          }
        });
      }
    }
    return out;
  }

  // ---- Copy on a second Telegram account -------------------------------------------------------

  async copyChannels() {
    const own: CopyChannel[] = [];
    const posting: CopyChannel[] = [];
    for await (const d of this.client.iterDialogs({})) {
      const e: any = d.entity;
      if (!(e instanceof Api.Channel) || !e.broadcast || e.left || !String(e.title || "").startsWith(COPY_TITLE)) continue;
      const ref = { id: e.id.toString(), hash: e.accessHash!.toString(), title: e.title };
      if (e.creator) own.push(ref);
      else if (e.adminRights?.postMessages) posting.push(ref);
    }
    return { own, posting };
  }

  async copyInto(to: CopyChannel, items: RawItem[]): Promise<(number | null)[]> {
    const out: (number | null)[] = items.map(() => null);
    const bySrc = new Map<Src, number[]>();
    items.forEach((it, i) => bySrc.set(it.src, [...(bySrc.get(it.src) || []), i]));
    for (const [src, idx] of bySrc) {
      for (let k = 0; k < idx.length; k += 100) {
        const batch = idx.slice(k, k + 100);
        const randomId = batch.map(() => generateRandomLong());
        const res: any = await this.client.invoke(
          new Api.messages.ForwardMessages({ fromPeer: this.peer(src), toPeer: sharePeer(to), id: batch.map((i) => items[i].id), randomId, dropAuthor: true, silent: true }),
        );
        const newId = new Map<string, number>();
        for (const u of res?.updates || []) if (u instanceof Api.UpdateMessageID) newId.set(u.randomId.toString(), u.id);
        batch.forEach((i, j) => (out[i] = newId.get(randomId[j].toString()) ?? null));
      }
    }
    return out;
  }

  async copyDetails(to: CopyChannel, id: number, meta: FileMeta, displayName: string) {
    try {
      await this.client.editMessage(sharePeer(to), { message: id, text: buildCaption(displayName, meta), parseMode: PLAIN });
    } catch (e) {
      const t = errText(e);
      if (t.includes("MESSAGE_ID_INVALID")) return false;
      if (!t.includes("MESSAGE_NOT_MODIFIED")) throw e;
    }
    return true;
  }

  async copyNewest(to: CopyChannel) {
    const [m] = (await this.client.getMessages(sharePeer(to), { limit: 1 })) as any[];
    return m?.id || 0;
  }

  async copyList(to: CopyChannel): Promise<CopiedItem[]> {
    const out: CopiedItem[] = [];
    for await (const m of this.client.iterMessages(sharePeer(to), { limit: undefined })) {
      if (!(m instanceof Api.Message)) continue;
      const item = this.toRaw(m, "main");
      if (item) out.push({ id: m.id, doc: docId(m) || "", item: { meta: item.meta, folderMarker: item.folderMarker } });
    }
    return out;
  }

  async fileIds(items: RawItem[]): Promise<string[]> {
    const lost = items.filter((i) => !i.folderMarker && !this.cache.has(`${i.src}:${i.id}`));
    for (const src of ["main", "saved"] as Src[]) {
      const ids = lost.filter((i) => i.src === src).map((i) => i.id);
      for (let i = 0; i < ids.length; i += 100) {
        for (const m of (await this.client.getMessages(this.peer(src), { ids: ids.slice(i, i + 100) })) as any[]) if (m instanceof Api.Message) this.cache.set(`${src}:${m.id}`, m);
      }
    }
    return items.map((i) => (i.folderMarker ? "" : docId(this.cache.get(`${i.src}:${i.id}`)) || ""));
  }

  async sendToChat(items: RawItem[], chatId: string) {
    const toPeer = this.chats.get(chatId);
    if (!toPeer) throw new Error("That chat isn't available any more. Open the list again.");
    const bySrc = new Map<string, RawItem[]>();
    for (const it of items) bySrc.set(it.src, [...(bySrc.get(it.src) || []), it]);
    for (const [src, list] of bySrc) {
      for (let i = 0; i < list.length; i += 100) {
        const batch = list.slice(i, i + 100);
        await this.client.invoke(
          new Api.messages.ForwardMessages({
            fromPeer: this.peer(src as Src),
            toPeer,
            id: batch.map((x) => x.id),
            randomId: batch.map(() => generateRandomLong()),
            dropAuthor: true, // arrives as your message, not "forwarded from Nimbus Cloud"
            dropMediaCaptions: true, // without Nimbus's metadata line
          }),
        );
      }
    }
  }

  channelId() {
    return this.dest === "channel" && this.channel ? `-100${this.channel.id}` : null;
  }

  async addBotAdmin(username: string, rank = "Downloader"): Promise<string> {
    if (!this.channelId()) throw new Error("The bot posts into your private channel. Switch Storage destination to the private channel first.");
    const name = username.trim().replace(/^(https?:\/\/)?t\.me\//i, "").replace(/^@/, "").split(/[/?]/)[0];
    if (!/^[a-z0-9_]{4,32}$/i.test(name)) throw new Error("Enter the bot's username, like @my_downloader_bot.");
    let res: any;
    try {
      res = await this.client.invoke(new Api.contacts.ResolveUsername({ username: name }));
    } catch {
      throw new Error(`No Telegram account is called @${name}.`);
    }
    const user = (res.users || []).find((u: any) => u instanceof Api.User && u.username?.toLowerCase() === name.toLowerCase()) as Api.User | undefined;
    if (!user) throw new Error(`No Telegram account is called @${name}.`);
    if (!user.bot) throw new Error(`@${name} isn't a bot.`);
    await this.client.invoke(
      new Api.channels.EditAdmin({
        channel: new Api.InputChannel({ channelId: bigInt(this.channel!.id), accessHash: bigInt(this.channel!.hash) }),
        userId: new Api.InputUser({ userId: user.id, accessHash: user.accessHash! }),
        adminRights: new Api.ChatAdminRights({ postMessages: true }),
        rank,
      }),
    );
    return user.firstName || `@${name}`;
  }

  async pin(item: RawItem) {
    await this.client.invoke(new Api.messages.UpdatePinnedMessage({ peer: this.peer(item.src), id: item.id, silent: true }));
  }

  /** Notes live in Saved Messages, which only your own apps can read (bots never see it). */
  /** Notes the app keeps in Saved Messages (newest first): found by searching for their tag, or,
   * if search misses (it works on words), among the latest messages. */
  private async noteMessages(tag: string): Promise<Api.Message[]> {
    const mine = (msgs: any[]) => msgs.filter((m) => m instanceof Api.Message && !m.media && typeof m.message === "string" && m.message.includes(tag)) as Api.Message[];
    const found = mine((await this.client.getMessages(new Api.InputPeerSelf(), { search: tag, limit: 10 })) as any[]);
    if (found.length) return found;
    return mine((await this.client.getMessages(new Api.InputPeerSelf(), { limit: 100 })) as any[]);
  }

  async note(tag: string): Promise<string | null> {
    const [m] = await this.noteMessages(tag);
    if (!m) return null;
    const text = m.message;
    return text.slice(text.lastIndexOf(tag) + tag.length).trim();
  }

  async setNote(tag: string, text: string | null) {
    const old = await this.noteMessages(tag);
    if (text !== null) await this.client.sendMessage(new Api.InputPeerSelf(), { message: text, parseMode: PLAIN, silent: true } as any);
    if (old.length) await this.client.deleteMessages(new Api.InputPeerSelf(), old.map((m) => m.id), { revoke: true });
  }

  async addMarker(meta: FileMeta): Promise<RawItem> {
    const msg = (await this.client.sendMessage(this.peer("main"), { message: buildCaption("", meta), parseMode: PLAIN })) as Api.Message;
    const raw = this.toRaw(msg, "main");
    if (!raw) throw new Error("Telegram didn't keep the message as sent. Try again.");
    return raw;
  }

  // ---- Nimbus TV shared libraries --------------------------------------------------------------

  private shares = new Map<string, ShareRef>();

  openShare(ch: ShareRef) {
    this.shares.set(ch.id, { id: ch.id, hash: ch.hash });
  }

  async createShare(title: string, about: FileMeta): Promise<ShareRef & { link: string }> {
    const res: any = await this.client.invoke(
      new Api.channels.CreateChannel({
        title: title.slice(0, 128),
        about: `Shared with ${APP_NAME}. Open it in ${APP_NAME} with this Telegram account.`,
        broadcast: true,
      }),
    );
    const c = res.chats?.find((x: any) => x instanceof Api.Channel) as Api.Channel | undefined;
    if (!c) throw new Error("Telegram didn't create the channel. Try again.");
    const ch: ShareRef = { id: c.id.toString(), hash: c.accessHash!.toString() };
    this.openShare(ch);
    try {
      // The about message comes first (friends who open the channel in Telegram read it), pinned.
      const msg = (await this.client.sendMessage(sharePeer(ch), { message: buildCaption("", about), parseMode: PLAIN, silent: true } as any)) as Api.Message;
      await this.client.invoke(new Api.messages.UpdatePinnedMessage({ peer: sharePeer(ch), id: msg.id, silent: true })).catch(() => {});
      const inv: any = await this.client.invoke(new Api.messages.ExportChatInvite({ peer: sharePeer(ch), title: "Nimbus TV" }));
      if (!inv?.link) throw new Error("Telegram didn't make an invite link. Try again.");
      return { ...ch, link: String(inv.link) };
    } catch (e) {
      // Don't leave a half-made channel behind.
      await this.deleteShare(ch).catch(() => {});
      throw e;
    }
  }

  async deleteShare(ch: ShareRef) {
    try {
      await this.client.invoke(new Api.channels.DeleteChannel({ channel: inputChannel(ch) }));
    } catch (e) {
      if (!/CHANNEL_INVALID|CHANNEL_PRIVATE/.test(errText(e))) throw e; // already gone
    }
    this.shares.delete(ch.id);
  }

  async shareItems(ch: ShareRef): Promise<RawItem[]> {
    this.openShare(ch);
    const src = `share:${ch.id}` as Src;
    const out: RawItem[] = [];
    try {
      for await (const msg of this.client.iterMessages(sharePeer(ch), { limit: undefined })) {
        const m = msg as Api.Message;
        if (!(m instanceof Api.Message)) continue;
        const raw = this.toRaw(m, src);
        if (!raw) continue;
        this.cache.set(`${src}:${m.id}`, m);
        out.push(raw);
      }
    } catch (e) {
      if (/CHANNEL_INVALID|CHANNEL_PRIVATE|CHAT_FORBIDDEN|USER_BANNED_IN_CHANNEL/.test(errText(e))) throw new ShareGoneError();
      throw e;
    }
    return out;
  }

  async copyToShare(ch: ShareRef, items: RawItem[], metas: { meta: FileMeta; name: string }[]): Promise<(RawItem | null)[]> {
    this.openShare(ch);
    return this.forwardInto(sharePeer(ch), `share:${ch.id}` as Src, items, metas);
  }

  /** Forward your own stored files into a share or space without your captions, then write theirs. */
  private async forwardInto(toPeer: any, to: Src, items: RawItem[], metas: { meta: FileMeta; name: string }[]): Promise<(RawItem | null)[]> {
    const out: (RawItem | null)[] = items.map(() => null);
    const bySrc = new Map<string, number[]>();
    items.forEach((it, i) => bySrc.set(it.src, [...(bySrc.get(it.src) || []), i]));
    for (const [src, idx] of bySrc) {
      if (src !== "main" && src !== "saved") throw new Error("Only your own files can be shared.");
      for (let k = 0; k < idx.length; k += 100) {
        const batch = idx.slice(k, k + 100);
        const randomId = batch.map(() => generateRandomLong());
        const res: any = await this.client.invoke(
          new Api.messages.ForwardMessages({
            fromPeer: this.peer(src as Src),
            toPeer,
            id: batch.map((i) => items[i].id),
            randomId,
            dropAuthor: true, // no "forwarded from" your storage
            dropMediaCaptions: true, // your captions (watch progress, notes) stay behind; the share's are written next
            silent: true,
          }),
        );
        const newId = new Map<string, number>();
        const msgs = new Map<number, Api.Message>();
        for (const u of res?.updates || []) {
          if (u instanceof Api.UpdateMessageID) newId.set(u.randomId.toString(), u.id);
          else if ((u instanceof Api.UpdateNewChannelMessage || u instanceof Api.UpdateNewMessage) && u.message instanceof Api.Message) msgs.set(u.message.id, u.message);
        }
        for (const [j, i] of batch.entries()) {
          const id = newId.get(randomId[j].toString());
          const m = id === undefined ? undefined : msgs.get(id);
          if (!m) continue;
          // A copy whose caption fails stays without one; it's removed the next time the share is checked.
          try {
            const edited = (await this.client.editMessage(toPeer, { message: m.id, text: buildCaption(metas[i].name, metas[i].meta), parseMode: PLAIN })) as Api.Message;
            const raw = this.toRaw(edited instanceof Api.Message ? edited : m, to);
            if (raw) {
              if (!(edited instanceof Api.Message)) raw.meta = metas[i].meta;
              this.cache.set(`${to}:${m.id}`, edited instanceof Api.Message ? edited : m);
              out[i] = raw;
            }
          } catch (e) {
            if (/FLOOD/.test(errText(e))) throw e;
          }
        }
      }
    }
    return out;
  }

  async editInShare(ch: ShareRef, item: RawItem, meta: FileMeta, name: string) {
    this.openShare(ch);
    try {
      await this.client.editMessage(sharePeer(ch), { message: item.id, text: buildCaption(name, meta), parseMode: PLAIN });
    } catch (e) {
      if (!errText(e).includes("MESSAGE_NOT_MODIFIED")) throw e;
    }
    this.cache.delete(`share:${ch.id}:${item.id}`);
  }

  async removeFromShare(ch: ShareRef, items: RawItem[]) {
    this.openShare(ch);
    const ids = items.map((i) => i.id);
    for (let i = 0; i < ids.length; i += 100) {
      await this.client.deleteMessages(sharePeer(ch), ids.slice(i, i + 100), { revoke: true });
    }
    ids.forEach((id) => this.cache.delete(`share:${ch.id}:${id}`));
  }

  async findShares(): Promise<IncomingShare[]> {
    const out: IncomingShare[] = [];
    const dialogs = await this.client.getDialogs({ limit: 500 });
    for (const d of dialogs as any[]) {
      const e: any = d.entity;
      if (!(e instanceof Api.Channel) || !e.broadcast || e.creator || e.left) continue;
      if (!String(e.title || "").endsWith(SHARE_SUFFIX)) continue;
      out.push({ id: e.id.toString(), hash: e.accessHash!.toString(), title: e.title });
    }
    return out;
  }

  async joinShare(link: string): Promise<IncomingShare> {
    const c = await this.joinByLink(link, SHARE_SUFFIX, "broadcast", `That link isn't for a ${APP_NAME} shared library.`);
    const ch: IncomingShare = { id: c.id.toString(), hash: c.accessHash!.toString(), title: c.title };
    this.openShare(ch);
    return ch;
  }

  /**
   * Join a channel (`broadcast`) or group (`megagroup`) by its invite link, only if it's named with
   * `suffix`: the invite is looked at before joining, so a link to some other chat isn't joined by mistake.
   */
  private async joinByLink(link: string, suffix: string, kind: "broadcast" | "megagroup", notOurs: string): Promise<Api.Channel> {
    const hash = inviteHash(link);
    if (!hash) throw new Error("That isn't an invite link. It looks like t.me/+AbCdEf…");
    const expired = (t: string) => /INVITE_HASH_EXPIRED|INVITE_HASH_INVALID|INVITE_HASH_EMPTY/.test(t);
    let info: any;
    try {
      info = await this.client.invoke(new Api.messages.CheckChatInvite({ hash }));
    } catch (e) {
      if (expired(errText(e))) throw new Error("This invite link doesn't work any more. Ask for a new one.");
      throw e;
    }
    // Already in it, a preview of it (not joined yet), or its name.
    const title = info instanceof Api.ChatInviteAlready || info instanceof Api.ChatInvitePeek ? (info.chat as any)?.title : info instanceof Api.ChatInvite && info[kind] ? info.title : "";
    if (!String(title || "").endsWith(suffix)) throw new Error(notOurs);
    let chats: any[] = info instanceof Api.ChatInviteAlready ? [info.chat] : [];
    if (!chats.length) {
      try {
        const res: any = await this.client.invoke(new Api.messages.ImportChatInvite({ hash }));
        chats = res?.chats || [];
      } catch (e) {
        const t = errText(e);
        if (t.includes("USER_ALREADY_PARTICIPANT")) {
          const r: any = await this.client.invoke(new Api.messages.CheckChatInvite({ hash }));
          chats = r?.chat ? [r.chat] : [];
        } else if (expired(t)) {
          throw new Error("This invite link doesn't work any more. Ask for a new one.");
        } else if (t.includes("INVITE_REQUEST_SENT")) {
          throw new Error("Your request to join was sent. Try again once it's accepted.");
        } else if (t.includes("CHANNELS_TOO_MUCH")) {
          throw new Error("You're in too many Telegram channels and groups. Leave one, then try again.");
        } else throw e;
      }
    }
    const c = chats.find((x) => x instanceof Api.Channel) as Api.Channel | undefined;
    if (!c || !c[kind] || !String(c.title || "").endsWith(suffix)) throw new Error(notOurs);
    return c;
  }

  async leaveShare(ch: ShareRef) {
    try {
      await this.client.invoke(new Api.channels.LeaveChannel({ channel: inputChannel(ch) }));
    } catch (e) {
      if (!/CHANNEL_INVALID|CHANNEL_PRIVATE|USER_NOT_PARTICIPANT/.test(errText(e))) throw e;
    }
    this.shares.delete(ch.id);
  }

  // ---- Nimbus album links --------------------------------------------------------------------------

  async createAlbum(title: string): Promise<ShareRef & { link: string }> {
    const res: any = await this.client.invoke(
      new Api.channels.CreateChannel({
        title: title.trim().slice(0, 128) || "Album",
        about: `Photos shared from ${APP_NAME}.`,
        broadcast: true,
      }),
    );
    const c = res.chats?.find((x: any) => x instanceof Api.Channel) as Api.Channel | undefined;
    if (!c) throw new Error("Telegram didn't create the album's channel. Try again.");
    const ch: ShareRef = { id: c.id.toString(), hash: c.accessHash!.toString() };
    try {
      const inv: any = await this.client.invoke(new Api.messages.ExportChatInvite({ peer: sharePeer(ch), title: APP_NAME }));
      if (!inv?.link) throw new Error("Telegram didn't make an invite link. Try again.");
      return { ...ch, link: String(inv.link) };
    } catch (e) {
      await this.deleteShare(ch).catch(() => {});
      throw e;
    }
  }

  async albumPhotos(ch: ShareRef, photos: { name: string; bytes: Uint8Array }[]) {
    // Sent as pictures (Telegram makes its own copy for viewing): a gallery in Telegram and on the web page.
    const files = photos.map((p) => new CustomFile(p.name, p.bytes.length, "", Buffer.from(p.bytes)));
    await this.client.sendFile(sharePeer(ch), { file: files.length === 1 ? files[0] : files, forceDocument: false, silent: true, workers: 4 } as any);
  }

  async albumForward(ch: ShareRef, items: RawItem[]) {
    for (const src of new Set(items.map((i) => i.src))) {
      if (src !== "main" && src !== "saved") throw new Error("Only your own files can go in an album link.");
      const ids = items.filter((i) => i.src === src).map((i) => i.id);
      for (let k = 0; k < ids.length; k += 100) {
        const batch = ids.slice(k, k + 100);
        await this.client.invoke(
          new Api.messages.ForwardMessages({
            fromPeer: this.peer(src as Src),
            toPeer: sharePeer(ch),
            id: batch,
            randomId: batch.map(() => generateRandomLong()),
            dropAuthor: true, // no "forwarded from" your storage
            dropMediaCaptions: true, // your notes and tags stay behind
            silent: true,
          }),
        );
      }
    }
  }

  async albumPublic(ch: ShareRef, on: boolean): Promise<{ link: string; username?: string }> {
    const channel = inputChannel(ch);
    if (!on) {
      await this.client.invoke(new Api.channels.UpdateUsername({ channel, username: "" })).catch((e) => {
        if (!/USERNAME_NOT_MODIFIED/.test(errText(e))) throw e;
      });
      const inv: any = await this.client.invoke(new Api.messages.ExportChatInvite({ peer: sharePeer(ch), title: APP_NAME }));
      return { link: String(inv.link) };
    }
    // A long random name: public, but not something anyone would guess or stumble on.
    const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (let tries = 0; tries < 5; tries++) {
      const bytes = generateRandomBytes(14);
      const username = "nimbus_" + [...bytes].map((b) => abc[b % abc.length]).join("");
      try {
        const free = await this.client.invoke(new Api.channels.CheckUsername({ channel, username }));
        if (!free) continue;
        await this.client.invoke(new Api.channels.UpdateUsername({ channel, username }));
        return { link: `https://t.me/${username}`, username };
      } catch (e) {
        const t = errText(e);
        if (/CHANNELS_ADMIN_PUBLIC_TOO_MUCH/.test(t)) throw new Error("Telegram allows only a few public channels per account. Make one of your public album links private first, or keep this one private.");
        if (/USERNAME_OCCUPIED|USERNAME_INVALID/.test(t)) continue;
        throw e;
      }
    }
    throw new Error("Telegram didn't accept a public name for the album. Try again.");
  }

  // ---- Nimbus shared spaces ----------------------------------------------------------------------

  private spaces = new Map<string, SpaceRef>();

  private spaceOf(src: Src | string): SpaceRef {
    const ch = this.spaces.get(String(src).replace(/^space:/, ""));
    if (!ch) throw new Error("Open the space again to load its files.");
    return ch;
  }

  private spaceInfo(c: any): SpaceInfo {
    const ref = { id: c.id.toString(), hash: c.accessHash!.toString() };
    this.spaces.set(ref.id, ref);
    return { ...ref, title: String(c.title || "").slice(0, -SPACE_SUFFIX.length) || "Space", mine: !!c.creator, open: !c.defaultBannedRights?.sendMedia };
  }

  async createSpace(title: string): Promise<SpaceInfo & { link: string }> {
    const res: any = await this.client.invoke(
      new Api.channels.CreateChannel({
        title: (title.trim().slice(0, 100) || "Shared space") + SPACE_SUFFIX,
        about: `A shared space in ${APP_NAME}: files everyone here keeps together. Open it in ${APP_NAME} to see them in folders.`,
        megagroup: true,
      }),
    );
    const c = res.chats?.find((x: any) => x instanceof Api.Channel) as Api.Channel | undefined;
    if (!c) throw new Error("Telegram didn't make the space's group. Try again.");
    const info = this.spaceInfo(c);
    try {
      // People who join later see everything that's already there.
      await this.client.invoke(new Api.channels.TogglePreHistoryHidden({ channel: inputChannel(info), enabled: false })).catch(() => {});
      return { ...info, link: await this.spaceLink(info) };
    } catch (e) {
      await this.deleteSpace(info).catch(() => {});
      throw e;
    }
  }

  async spaceLink(sp: SpaceRef) {
    const inv: any = await this.client.invoke(new Api.messages.ExportChatInvite({ peer: sharePeer(sp), title: APP_NAME }));
    if (!inv?.link) throw new Error("Telegram didn't make an invite link. Try again.");
    return String(inv.link);
  }

  async findSpaces(): Promise<SpaceInfo[]> {
    const out: SpaceInfo[] = [];
    for (const d of (await this.client.getDialogs({ limit: 500 })) as any[]) {
      const e: any = d.entity;
      if (!(e instanceof Api.Channel) || !e.megagroup || e.left || !String(e.title || "").endsWith(SPACE_SUFFIX)) continue;
      out.push(this.spaceInfo(e));
    }
    return out;
  }

  async joinSpace(link: string): Promise<SpaceInfo> {
    const c = await this.joinByLink(link, SPACE_SUFFIX, "megagroup", `That link isn't for a ${APP_NAME} shared space.`);
    // The invite's copy of the group may not say who can post: read it again.
    const full: any = await this.client.invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: c.id, accessHash: c.accessHash! })] })).catch(() => null);
    return this.spaceInfo(full?.chats?.find((x: any) => x instanceof Api.Channel) || c);
  }

  async spaceItems(sp: SpaceRef): Promise<RawItem[]> {
    this.spaces.set(sp.id, { id: sp.id, hash: sp.hash });
    const src = `space:${sp.id}` as Src;
    const out: RawItem[] = [];
    try {
      for await (const msg of this.client.iterMessages(sharePeer(sp), { limit: undefined })) {
        const m = msg as Api.Message;
        if (!(m instanceof Api.Message)) continue;
        const raw = this.toRaw(m, src);
        if (!raw) continue;
        const who: any = (m as any).sender;
        raw.by = m.senderId?.toString() || "";
        raw.byName = who?.firstName || who?.title || "Someone";
        this.cache.set(`${src}:${m.id}`, m);
        out.push(raw);
      }
    } catch (e) {
      if (/CHANNEL_INVALID|CHANNEL_PRIVATE|CHAT_FORBIDDEN|USER_BANNED_IN_CHANNEL/.test(errText(e))) throw new ShareGoneError();
      throw e;
    }
    return out;
  }

  async spacePeople(sp: SpaceRef): Promise<SpacePerson[]> {
    const res: any = await this.client.invoke(
      new Api.channels.GetParticipants({ channel: inputChannel(sp), filter: new Api.ChannelParticipantsRecent(), offset: 0, limit: 200, hash: bigInt(0) }),
    );
    const users = new Map<string, any>((res?.users || []).map((u: any) => [u.id.toString(), u]));
    return (res?.participants || []).map((p: any) => {
      const id = p.userId.toString();
      const u = users.get(id);
      return { id, name: [u?.firstName, u?.lastName].filter(Boolean).join(" ") || u?.username || "Someone", owner: p instanceof Api.ChannelParticipantCreator };
    });
  }

  async setSpaceOpen(sp: SpaceRef, open: boolean) {
    const no = !open;
    await this.client.invoke(
      new Api.messages.EditChatDefaultBannedRights({
        peer: sharePeer(sp),
        bannedRights: new Api.ChatBannedRights({
          untilDate: 0, sendMessages: no, sendMedia: no, sendPhotos: no, sendVideos: no, sendDocs: no, sendAudios: no, sendVoices: no,
          sendRoundvideos: no, sendPlain: no, sendStickers: no, sendGifs: no, sendGames: no, sendInline: no, sendPolls: no,
          changeInfo: true, pinMessages: true,
        }),
      }),
    ).catch((e) => {
      if (!errText(e).includes("CHAT_NOT_MODIFIED")) throw e;
    });
  }

  async editInSpace(item: RawItem, meta: FileMeta, name: string): Promise<RawItem> {
    const sp = this.spaceOf(item.src);
    const keep = (m: Api.Message) => ({ ...(this.toRaw(m, item.src) || item), meta, by: item.by, byName: item.byName });
    try {
      const m = (await this.client.editMessage(sharePeer(sp), { message: item.id, text: buildCaption(name, meta), parseMode: PLAIN })) as Api.Message;
      this.cache.delete(`${item.src}:${item.id}`);
      return m instanceof Api.Message ? keep(m) : { ...item, meta };
    } catch (e) {
      const t = errText(e);
      if (t.includes("MESSAGE_NOT_MODIFIED")) return { ...item, meta };
      if (/MESSAGE_AUTHOR_REQUIRED|CHAT_ADMIN_REQUIRED|MESSAGE_ID_INVALID/.test(t)) throw new Error("Only the person who added this can change it.");
      if (!t.includes("MESSAGE_EDIT_TIME_EXPIRED")) throw e;
    }
    // Too late to edit: post the same file again (nothing is uploaded) with the new details, then remove the old one.
    const old = await this.message(item);
    const md: any = old.media;
    let media: any;
    if (md instanceof Api.MessageMediaDocument && md.document instanceof Api.Document) {
      media = new Api.InputMediaDocument({ id: new Api.InputDocument({ id: md.document.id, accessHash: md.document.accessHash, fileReference: md.document.fileReference }) });
    } else if (md instanceof Api.MessageMediaPhoto && md.photo instanceof Api.Photo) {
      media = new Api.InputMediaPhoto({ id: new Api.InputPhoto({ id: md.photo.id, accessHash: md.photo.accessHash, fileReference: md.photo.fileReference }) });
    } else throw new Error("This can't be changed any more.");
    const randomId = generateRandomLong();
    const res: any = await this.client.invoke(new Api.messages.SendMedia({ peer: sharePeer(sp), media, message: buildCaption(name, meta), randomId, silent: true }));
    const sent = (res?.updates || []).find((u: any) => (u instanceof Api.UpdateNewChannelMessage || u instanceof Api.UpdateNewMessage) && u.message instanceof Api.Message)?.message as Api.Message | undefined;
    if (!sent) throw new Error("Telegram didn't keep the change. Try again.");
    await this.client.deleteMessages(sharePeer(sp), [item.id], { revoke: true }).catch(() => {});
    this.cache.delete(`${item.src}:${item.id}`);
    this.cache.set(`${item.src}:${sent.id}`, sent);
    return keep(sent);
  }

  async removeFromSpace(items: RawItem[]) {
    const bySrc = new Map<string, number[]>();
    for (const i of items) bySrc.set(i.src, [...(bySrc.get(i.src) || []), i.id]);
    for (const [src, ids] of bySrc) {
      const sp = this.spaceOf(src);
      for (let i = 0; i < ids.length; i += 100) {
        try {
          await this.client.deleteMessages(sharePeer(sp), ids.slice(i, i + 100), { revoke: true });
        } catch (e) {
          if (/MESSAGE_DELETE_FORBIDDEN|CHAT_ADMIN_REQUIRED/.test(errText(e))) throw new Error("Only the person who added it, or the space's owner, can delete it.");
          throw e;
        }
      }
      ids.forEach((id) => this.cache.delete(`${src}:${id}`));
    }
  }

  async copyToSpace(sp: SpaceRef, items: RawItem[], metas: { meta: FileMeta; name: string }[]) {
    this.spaces.set(sp.id, { id: sp.id, hash: sp.hash });
    return this.forwardInto(sharePeer(sp), `space:${sp.id}` as Src, items, metas);
  }

  async leaveSpace(sp: SpaceRef) {
    await this.leaveShare(sp);
    this.spaces.delete(sp.id);
  }

  async deleteSpace(sp: SpaceRef) {
    await this.deleteShare(sp);
    this.spaces.delete(sp.id);
  }

  // ---- Nimbus TV watch parties ------------------------------------------------------------------

  async createParty(title: string, first: string): Promise<PartyRef & { link: string }> {
    const res: any = await this.client.invoke(
      new Api.channels.CreateChannel({
        title: title.slice(0, 128),
        about: `A ${APP_NAME} watch party. ${APP_NAME} keeps everyone's video in step; it ends when the one who started it ends it.`,
        megagroup: true,
      }),
    );
    const c = res.chats?.find((x: any) => x instanceof Api.Channel) as Api.Channel | undefined;
    if (!c) throw new Error("Telegram didn't make the party's group. Try again.");
    const p: PartyRef = { id: c.id.toString(), hash: c.accessHash!.toString() };
    try {
      // New members see what came before (the app doesn't rely on it, but it helps).
      await this.client.invoke(new Api.channels.TogglePreHistoryHidden({ channel: inputChannel(p), enabled: false })).catch(() => {});
      const id = await this.sendParty(p, first);
      await this.client.invoke(new Api.messages.UpdatePinnedMessage({ peer: sharePeer(p), id, silent: true })).catch(() => {});
      const inv: any = await this.client.invoke(new Api.messages.ExportChatInvite({ peer: sharePeer(p), title: APP_NAME }));
      if (!inv?.link) throw new Error("Telegram didn't make an invite link. Try again.");
      return { ...p, link: String(inv.link) };
    } catch (e) {
      await this.endParty(p).catch(() => {});
      throw e;
    }
  }

  async joinParty(link: string): Promise<PartyRef & { title: string }> {
    const c = await this.joinByLink(link, PARTY_SUFFIX, "megagroup", `That link isn't for a ${APP_NAME} watch party.`);
    return { id: c.id.toString(), hash: c.accessHash!.toString(), title: c.title };
  }

  async findParties() {
    const out: (PartyRef & { title: string; mine: boolean; date: number })[] = [];
    const dialogs = await this.client.getDialogs({ limit: 200 });
    for (const d of dialogs as any[]) {
      const e: any = d.entity;
      if (!(e instanceof Api.Channel) || !e.megagroup || e.left) continue;
      if (!String(e.title || "").endsWith(PARTY_SUFFIX)) continue;
      out.push({ id: e.id.toString(), hash: e.accessHash!.toString(), title: e.title, mine: !!e.creator, date: (e.date || 0) * 1000 });
    }
    return out;
  }

  async partyMessages(p: PartyRef, after: number): Promise<PartyMessage[]> {
    let msgs: any[];
    try {
      msgs = (await this.client.getMessages(sharePeer(p), { minId: after, limit: 100 })) as any[];
    } catch (e) {
      if (/CHANNEL_INVALID|CHANNEL_PRIVATE|CHAT_FORBIDDEN|USER_BANNED_IN_CHANNEL/.test(errText(e))) throw new PartyEndedError();
      throw e;
    }
    return msgs
      .filter((m) => m instanceof Api.Message && m.id > after && typeof m.message === "string")
      .map((m: Api.Message) => ({ id: m.id, text: m.message, date: m.date * 1000, from: (m.fromId as any)?.userId?.toString() }))
      .sort((a, b) => a.id - b.id);
  }

  async sendParty(p: PartyRef, text: string): Promise<number> {
    try {
      const m = (await this.client.sendMessage(sharePeer(p), { message: text, parseMode: PLAIN, silent: true } as any)) as Api.Message;
      return m.id;
    } catch (e) {
      if (/CHANNEL_INVALID|CHANNEL_PRIVATE|CHAT_FORBIDDEN|USER_BANNED_IN_CHANNEL|CHAT_WRITE_FORBIDDEN/.test(errText(e))) throw new PartyEndedError();
      throw e;
    }
  }

  onParty(p: PartyRef, cb: () => void): () => void {
    // A hint only: the app also reads the group every few seconds, in case updates don't come.
    const handler = (u: any) => {
      const peer = u?.message?.peerId;
      if ((u instanceof Api.UpdateNewChannelMessage || u instanceof Api.UpdateEditChannelMessage) && peer?.channelId?.toString() === p.id) cb();
      else if (u instanceof Api.UpdateChannel && u.channelId?.toString() === p.id) cb();
    };
    const event = new Raw({});
    this.client.addEventHandler(handler, event);
    return () => this.client.removeEventHandler(handler, event);
  }

  async leaveParty(p: PartyRef) {
    try {
      await this.client.invoke(new Api.channels.LeaveChannel({ channel: inputChannel(p) }));
    } catch (e) {
      if (!/CHANNEL_INVALID|CHANNEL_PRIVATE|USER_NOT_PARTICIPANT/.test(errText(e))) throw e;
    }
  }

  async endParty(p: PartyRef) {
    try {
      await this.client.invoke(new Api.channels.DeleteChannel({ channel: inputChannel(p) }));
    } catch (e) {
      if (!/CHANNEL_INVALID|CHANNEL_PRIVATE/.test(errText(e))) throw e;
    }
  }

  async logout() {
    try {
      await this.client.invoke(new Api.auth.LogOut());
    } finally {
      await this.client.disconnect();
    }
  }
}

const sharePeer = (ch: ShareRef) => new Api.InputPeerChannel({ channelId: bigInt(ch.id), accessHash: bigInt(ch.hash) });
const inputChannel = (ch: ShareRef) => new Api.InputChannel({ channelId: bigInt(ch.id), accessHash: bigInt(ch.hash) });

/** The part of an invite link Telegram needs: t.me/+HASH, t.me/joinchat/HASH, tg://join?invite=HASH, or the hash itself. */
export function inviteHash(link: string): string | null {
  const s = link.trim();
  const m = s.match(/(?:t\.me|telegram\.me|telegram\.dog)\/(?:\+|joinchat\/)([A-Za-z0-9_-]{8,})/i) || s.match(/[?&]invite=([A-Za-z0-9_-]{8,})/i) || s.match(/^\+?([A-Za-z0-9_-]{16,})$/);
  return m ? m[1] : null;
}

function findSentMessage(result: any): Api.Message | null {
  const updates = result?.updates || [];
  for (const u of updates) {
    if ((u instanceof Api.UpdateNewChannelMessage || u instanceof Api.UpdateNewMessage) && u.message instanceof Api.Message) {
      return u.message;
    }
  }
  return null;
}

function mimeExt(mime: string) {
  const sub = mime.split("/")[1] || "";
  const known: Record<string, string> = { jpeg: ".jpg", mpeg: ".mp3", mp4: ".mp4", pdf: ".pdf", zip: ".zip", png: ".png" };
  return known[sub] || "";
}

export { guessMime };

/** The Telegram file in a message (the same in every forward of it), as text. */
function docId(m: any): string | undefined {
  const media = m?.media;
  if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) return `d${media.document.id.toString()}`;
  if (media instanceof Api.MessageMediaPhoto && media.photo instanceof Api.Photo) return `p${media.photo.id.toString()}`;
  return undefined;
}
