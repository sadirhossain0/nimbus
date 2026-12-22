import type { CopiedItem } from "./accountCopyPlan";
/** Where a file lives: the main storage (private channel or Saved Messages) or Quick Save. */
export type Src = "main" | "saved" | `chat:${string}` | `share:${string}` | `space:${string}`;
/** Which media of a Telegram chat to list (Telegram chats). */
export type ChatMediaKind = "all" | "video" | "photo" | "file" | "music";
export type Category = "photo" | "video" | "audio" | "document" | "archive" | "other";

/** Metadata stored as JSON on the last line of each Telegram caption. */
export interface FileMeta {
  v: 1;
  /** "folder" for empty-folder markers, "vault" for the private vault's key message, "links" for
   *  the list of upload links (kept pinned in the storage channel, where the upload bot reads it). */
  k?: "folder" | "vault" | "prefs" | "links" | "profiles" | "mylist" | "share" | "about";
  /** Nimbus TV: one of your shared libraries (k: "share"), kept in your storage. */
  sd?: ShareDef;
  /** In a shared library's channel: the stored message this is a copy of ("main:123"). */
  so?: string;
  /** Nimbus TV's profiles (k: "profiles"): who watches, each with their own progress. */
  pr?: Profile[];
  /** A Nimbus TV profile's My List (k: "mylist"): whose (profile id), and its titles as short hashes, oldest first. */
  pi?: string;
  ml?: string[];
  /** With the profiles: titles allowed for kids profiles whatever their rating, and titles hidden from them. */
  ka?: string[];
  kb?: string[];
  /** The upload links (k: "links"), the owner's first name as guests see it, and when it was saved (ms).
   *  A shared library's about message (k: "about") has the owner's first name and the share's name (n). */
  lk?: UploadLink[];
  o?: string;
  at?: number;
  /** Sent in through an upload link: link code, the sender's chat and message with the bot, sender's name. */
  ul?: { c: string; g: number; m: number; b?: string };
  /** A settings backup (k: "prefs"). */
  pf?: PrefsData;
  /** Folder path, e.g. "/Movies/2026". */
  p: string;
  /** Copied from a chat: where it came from (chat · topic · the message's first line), to help
   *  work out what it is when its name says nothing. */
  hn?: string;
  /** Display name (original name of a split file, or a renamed file). */
  n?: string;
  /** Split files: group id, part index (0-based), part count, total size. */
  g?: string;
  i?: number;
  c?: number;
  t?: number;
  /** SHA-256 of the whole file (hex). */
  h?: string;
  /** Favorite. */
  f?: 1;
  /** In trash since (ms). */
  x?: number;
  /** Tags (lower case, without #). */
  tg?: string[];
  /** Note. */
  nt?: string;
  /** When a photo was taken (ms, from its EXIF data). */
  ct?: number;
  /** Vault file: wrapped file key + nonce, and the encrypted details (name, folder, type…). */
  vk?: string;
  e?: string;
  /** Vault marker: password salt, PBKDF2 iterations, master key wrapped by password / recovery code. */
  s?: string;
  it?: number;
  w?: string;
  r?: string;
  /** Nimbus TV: media details (title, year, season, episode, TMDB id, stable video id). */
  md?: MediaDetails;
  /** Nimbus TV: an artwork/subtitle file made for a video (`of` = the video's md.id or file key). */
  as?: AssetInfo;
  /** Nimbus TV: watch progress [position s, duration s, updated ms], on the first part only. */
  wp?: [number, number, number];
  /** Nimbus TV: the same for profiles other than the first, by profile id. */
  wpp?: Record<string, [number, number, number]>;
  /** Version history: lineage id shared by a file and its earlier versions. */
  vl?: string;
  /** Version history: an earlier version, replaced at this time (ms); hidden from the file list. */
  vo?: number;
  /** Photo turned by 90, 180 or 270 degrees clockwise (shown turned; the stored file is unchanged). */
  ro?: 90 | 180 | 270;
  /** Where a photo was taken [latitude, longitude], from its EXIF data. */
  gp?: [number, number];
}

export interface MediaDetails {
  id?: string;
  t?: string;
  y?: number;
  s?: number;
  e?: number;
  /** Episode name. */
  en?: string;
  tm?: number;
  /** Nimbus TV: intro marked by hand [start s, end s]; it also applies to the show's other episodes. */
  ii?: [number, number];
  /** Nimbus TV: credits marked by hand, as seconds before the end (so it fits the other episodes too). */
  oc?: number;
  /** Nimbus TV: intro and credits found automatically. */
  sk?: SkipInfo;
  /** Nimbus TV: sorted automatically out of this folder (Undo moves it back). */
  of?: string;
  /** Nimbus TV: left unsorted on purpose; never sorted automatically. */
  ks?: 1;
}

/**
 * Intro and credits found automatically: from the file's chapters ("ch"), by comparing the picture
 * with the show's other episodes ("ep", the way Plex finds intros), or by spotting credits on a
 * dark screen ("look"). `n` is how many other episodes were compared.
 */
export interface SkipInfo {
  v: number;
  i?: [number, number];
  ib?: "ch" | "ep";
  c?: [number, number];
  cb?: "ch" | "ep" | "look";
  n?: number;
}

export interface AssetInfo {
  of: string;
  k: "thumb" | "backdrop" | "trick" | "sub" | "fp";
  /** trick: sheet index, interval (s), tile size, columns, rows, total tiles. */
  i?: number;
  iv?: number;
  tw?: number;
  th?: number;
  cols?: number;
  rows?: number;
  n?: number;
  /** sub: language code and label. */
  lang?: string;
  label?: string;
}

/** One stored message (one file, one part of a split file, or a folder marker). */
export interface MediaInfo {
  w?: number;
  h?: number;
  /** Video length in seconds. */
  dur?: number;
}

export interface RawItem {
  src: Src;
  id: number;
  date: number;
  name: string;
  size: number;
  mime: string;
  meta: FileMeta | null;
  hasThumb: boolean;
  /** Picture size and video length, when Telegram knows them. */
  media?: MediaInfo;
  folderMarker?: boolean;
  /** Vault files: the stored message as it is in Telegram (this item shows the decrypted view). */
  raw?: RawItem;
  /** Telegram chats: the message's own text (its caption), shown with the file. */
  text?: string;
  /** Shared spaces: who added it (Telegram user id and first name). */
  by?: string;
  byName?: string;
  /** Telegram chats: the forum topic it was posted in (1: General). */
  topic?: number;
  /** Telegram chats: the file's own Telegram id, the same in every copy (finds a copy made earlier). */
  doc?: string;
}

/** A logical file as the user sees it (split parts joined together). */
export interface CloudFile {
  key: string;
  src: Src;
  name: string;
  size: number;
  mime: string;
  category: Category;
  folder: string;
  date: number;
  hash?: string;
  fav: boolean;
  trashed?: number;
  tags: string[];
  note?: string;
  /** When a photo was taken, if known. */
  taken?: number;
  /** Picture size and video length, if known. */
  media?: MediaInfo;
  /** Version history: lineage id, and when this one was replaced (earlier versions only). */
  lineage?: string;
  old?: number;
  /** Turned by this many degrees clockwise when shown. */
  rot?: 90 | 180 | 270;
  /** Where a photo was taken. */
  geo?: [number, number];
  parts: RawItem[];
  /** Duplicate copies of parts (left by an interrupted upload); never read, but moved/deleted with the file. */
  extraParts?: RawItem[];
  /** Stored encrypted in the private vault. */
  vault?: boolean;
  /** Who sent it in through an upload link. */
  from?: string;
  partCount: number;
  /** Indexes of parts that are expected but missing in Telegram. */
  missing: number[];
}

export interface Account {
  id: string;
  name: string;
  username?: string;
  phone?: string;
}

export interface UploadSession {
  size: number;
  totalParts: number;
  /** Chunks already on the server (resume). */
  done: Set<number>;
  resumeKey?: string;
  data?: any;
}

export interface FinishOpts {
  src: Src;
  name: string;
  mime: string;
  meta: FileMeta;
  displayName: string;
  thumb?: Blob | null;
  video?: { duration: number; w: number; h: number } | null;
  /** Photo size, stored with the file so layouts know its shape before loading it. */
  image?: { w: number; h: number } | null;
}

/** Reading a shared library failed because its channel is gone (deleted, or you were removed). */
export class ShareGoneError extends Error {
  constructor() {
    super("This shared library was stopped.");
  }
}

/** A watch party's group is gone (ended by whoever made it, or you were removed). */
export class PartyEndedError extends Error {
  constructor() {
    super("The watch party ended.");
  }
}

/** Thrown by finishUpload when Telegram reports a chunk it never received. */
export class MissingChunkError extends Error {
  constructor(public index: number) {
    super(`Chunk ${index} missing`);
  }
}

/** Everything the app needs from a storage backend. Telegram and Demo implement it. */
/** A chat files can be sent to. */
export interface ChatRef {
  id: string;
  title: string;
  kind: "saved" | "user" | "bot" | "group" | "channel";
  /** A group with topics. */
  forum?: boolean;
}

/** A topic in a group with topics (id 1 is "General"). */
export interface ChatTopic {
  id: number;
  title: string;
}

export interface ChatMediaOpts {
  kind: ChatMediaKind;
  query?: string;
  /** Older than this message (the page after one that ended there). */
  before?: number;
  /** Only this topic of a group with topics. */
  topic?: number;
  /** Page size (default 60; at most 100). */
  limit?: number;
}

export interface Backend {
  kind: "telegram" | "demo";
  account(): Promise<Account>;
  destinationLabel(): string;
  /** Identifies where "main" files live (e.g. the channel id), so caches never mix storages. */
  storageId(): string;
  list(onProgress?: (count: number) => void): Promise<RawItem[]>;
  beginUpload(size: number, name: string, resumeKey?: string): Promise<UploadSession>;
  uploadChunk(s: UploadSession, index: number, bytes: Uint8Array): Promise<void>;
  finishUpload(s: UploadSession, opts: FinishOpts): Promise<RawItem>;
  /** Read `count` consecutive CHUNK-sized chunks starting at chunk `first`. */
  readChunks(item: RawItem, first: number, count: number): Promise<Uint8Array[]>;
  thumbnail(item: RawItem): Promise<Blob | null>;
  updateMeta(item: RawItem, meta: FileMeta, displayName: string): Promise<void>;
  copy(item: RawItem, meta: FileMeta, displayName: string): Promise<RawItem>;
  remove(items: RawItem[]): Promise<void>;
  addFolder(path: string): Promise<RawItem>;
  /** A text-only message holding metadata (the vault marker). */
  addMarker(meta: FileMeta): Promise<RawItem>;
  /** Recent chats you can send files to. */
  listChats(): Promise<ChatRef[]>;
  /** Telegram chats: the groups, channels and chats you can read (not only post in). */
  browseChats?(): Promise<ChatRef[]>;
  /** Media and files in a chat, newest first, one page at a time (pass `next` back as `before`). */
  chatMedia?(chatId: string, opts: ChatMediaOpts): Promise<{ items: RawItem[]; next?: number; count?: number }>;
  /** A group's topics, General first. */
  chatTopics?(chatId: string): Promise<ChatTopic[]>;
  /** Copies already made of these chat items (by their Telegram file), among the latest in storage. */
  findCopies?(items: RawItem[], afterId: number): Promise<(RawItem | null)[]>;
  /** The newest message in storage now: copies made after it are newer. */
  copyMark?(): Promise<number>;
  /** Copy messages from a chat into storage. Telegram forwards them, so nothing is uploaded again.
   *  Returns the stored copies in the same order (null where one didn't arrive). */
  copyFromChat?(items: RawItem[]): Promise<(RawItem | null)[]>;
  // ---- Copy on a second Telegram account (accountCopy.ts) ----
  /** The channels that hold such a copy: ones this account owns, and ones on another account it posts to. */
  copyChannels?(): Promise<{ own: CopyChannel[]; posting: CopyChannel[] }>;
  /** Forward messages there as they are, details included. Returns their numbers there (null where one didn't arrive). */
  copyInto?(to: CopyChannel, items: RawItem[]): Promise<(number | null)[]>;
  /** Write a copy's details. False when it isn't there any more. */
  copyDetails?(to: CopyChannel, id: number, meta: FileMeta, displayName: string): Promise<boolean>;
  /** The newest message there. */
  copyNewest?(to: CopyChannel): Promise<number>;
  /** Everything that's there. */
  copyList?(to: CopyChannel): Promise<CopiedItem[]>;
  /** The Telegram file each stored message holds ("" for text messages). */
  fileIds?(items: RawItem[]): Promise<string[]>;
  /** Send stored files to a chat as your own messages (no "forwarded from", no Nimbus captions). */
  sendToChat(items: RawItem[], chatId: string): Promise<void>;
  /** Make a bot an admin of the storage channel so it can post into it (downloader and upload bots). */
  addBotAdmin(username: string, rank?: string): Promise<string>;
  /** Pin a message of the storage channel without a notification (the upload link list). */
  pin?(item: RawItem): Promise<void>;
  /** A private note in Saved Messages, found by its tag (shared by both apps and every device). */
  note?(tag: string): Promise<string | null>;
  /** Replace that note, or remove it (null). */
  setNote?(tag: string, text: string | null): Promise<void>;
  /** The storage channel's ID as bots and tools write it (-100…), or null for Saved Messages. */
  channelId(): string | null;
  // ---- Nimbus TV shared libraries ----
  /** A new private channel for a shared library, with an about message (pinned) and an invite link. */
  createShare?(title: string, about: FileMeta): Promise<ShareRef & { link: string }>;
  /** Delete a share's channel: everyone in it loses it. */
  deleteShare?(ch: ShareRef): Promise<void>;
  /** Read a share's channel (items of source `share:<id>`). Sets it up for reading too, as openShare does. */
  shareItems?(ch: ShareRef): Promise<RawItem[]>;
  /** Let this storage read a share's files (streaming, pictures) without listing it first. */
  openShare?(ch: ShareRef): void;
  /** Copy stored items into a share's channel, each with its own caption (Telegram forwards them:
   *  nothing is uploaded again). Returns the copies in the same order (null where one didn't arrive). */
  copyToShare?(ch: ShareRef, items: RawItem[], metas: { meta: FileMeta; name: string }[]): Promise<(RawItem | null)[]>;
  /** Rewrite a copy's caption. */
  editInShare?(ch: ShareRef, item: RawItem, meta: FileMeta, name: string): Promise<void>;
  /** Delete copies from a share's channel. */
  removeFromShare?(ch: ShareRef, items: RawItem[]): Promise<void>;
  /** Channels shared with you, among your chats (by their name; check their about message). */
  findShares?(): Promise<IncomingShare[]>;
  // ---- Nimbus album links (a channel per album; deleteShare removes it) ----
  /** A new, empty channel for an album link, with a private invite link. */
  createAlbum?(title: string): Promise<ShareRef & { link: string }>;
  /** Photos sent as pictures (a gallery in Telegram and on the public web page), up to 10 per post. */
  albumPhotos?(ch: ShareRef, photos: { name: string; bytes: Uint8Array }[]): Promise<void>;
  /** Other files (videos, very large or unusual photos) copied over as stored, without your captions. */
  albumForward?(ch: ShareRef, items: RawItem[]): Promise<void>;
  /** Public at t.me/<a random name>, or private again (a new invite link). Returns the link to pass on. */
  albumPublic?(ch: ShareRef, on: boolean): Promise<{ link: string; username?: string }>;
  // ---- Nimbus shared spaces (items have source `space:<id>`; uploads go there with finishUpload) ----
  /** A new space (a supergroup with history visible to people who join later) and its invite link. */
  createSpace?(title: string): Promise<SpaceInfo & { link: string }>;
  /** Spaces you made or joined, among your chats. */
  findSpaces?(): Promise<SpaceInfo[]>;
  /** Join a space with its invite link (only links to a space are joined). */
  joinSpace?(link: string): Promise<SpaceInfo>;
  /** Everything in a space: files and folder markers, each with who added it. Throws ShareGoneError when it's gone. */
  spaceItems?(s: SpaceRef): Promise<RawItem[]>;
  spacePeople?(s: SpaceRef): Promise<SpacePerson[]>;
  /** A new invite link (owner). */
  spaceLink?(s: SpaceRef): Promise<string>;
  /** Owner: whether everyone can add files, or only the owner. */
  setSpaceOpen?(s: SpaceRef, open: boolean): Promise<void>;
  /** Change the details of a file you added. Telegram only allows editing for a while: after that the
   *  file is posted again with the new details and the old message removed, so the result may be a new item. */
  editInSpace?(item: RawItem, meta: FileMeta, name: string): Promise<RawItem>;
  /** Your own items, or anyone's if you're the owner. */
  removeFromSpace?(items: RawItem[]): Promise<void>;
  /** Copy your own stored files into a space (forwarded: nothing is uploaded again; your captions stay behind). */
  copyToSpace?(s: SpaceRef, items: RawItem[], metas: { meta: FileMeta; name: string }[]): Promise<(RawItem | null)[]>;
  leaveSpace?(s: SpaceRef): Promise<void>;
  /** Owner: delete the space for everyone. */
  deleteSpace?(s: SpaceRef): Promise<void>;
  /** Join a shared library with its invite link. */
  joinShare?(link: string): Promise<IncomingShare>;
  /** Leave one. */
  leaveShare?(ch: ShareRef): Promise<void>;

  // ---- Nimbus TV watch parties: a small Telegram group each; the app writes and reads its own lines.
  /** Make a party's group (named `title`, which ends in PARTY_SUFFIX), post `first` in it (pinned), and make its invite link. */
  createParty?(title: string, first: string): Promise<PartyRef & { link: string }>;
  /** Join a party with its invite link (only a group named like a party). */
  joinParty?(link: string): Promise<PartyRef & { title: string }>;
  /** Party groups you're in, among your chats (by their name). `mine`: you made it. `date`: when it was made or joined (ms). */
  findParties?(): Promise<(PartyRef & { title: string; mine: boolean; date: number })[]>;
  /**
   * Messages after `after` (a message id), oldest first: the newest 100 of them when there are more
   * (older ones are skipped). Throws PartyEndedError when the group is gone.
   */
  partyMessages?(p: PartyRef, after: number): Promise<PartyMessage[]>;
  /** Post a line (silently). Returns its message id. */
  sendParty?(p: PartyRef, text: string): Promise<number>;
  /** Be told (as soon as Telegram says) that something new is there; read it with partyMessages. Returns a stop function. */
  onParty?(p: PartyRef, cb: () => void): () => void;
  /** Leave a party's group. */
  leaveParty?(p: PartyRef): Promise<void>;
  /** Delete a party's group (the one who made it). */
  endParty?(p: PartyRef): Promise<void>;
  logout(): Promise<void>;
}

/** A Nimbus TV profile. The first one ("main") keeps the progress that was there before profiles. */
export interface Profile {
  /** "main", or a random id (never reused, so a deleted profile's leftovers stay unread). */
  id: string;
  /** Name. */
  n: string;
  /** Picture: an index into the app's avatar list. */
  a: number;
  /** Kids profile. */
  kid?: 1;
  /** PIN lock: a hash of the profile id and its PIN (a gate on this shared list, not a secret). */
  pin?: string;
}

/** A shared library's Telegram channel. The access hash is per account: each side keeps its own. */
/** The channel on a second Telegram account that a copy of the library goes to. */
export interface CopyChannel {
  id: string;
  hash: string;
  title: string;
}

export interface ShareRef {
  id: string;
  hash: string;
}

/** A watch party's Telegram group. */
export type PartyRef = ShareRef;

/** A message in a party's group. */
export interface PartyMessage {
  id: number;
  text: string;
  /** Sent at (ms, Telegram's clock). */
  date: number;
  /** Sender's Telegram user id. */
  from?: string;
}

/** Nimbus shared space: a Telegram group (supergroup) where everyone in it keeps files together. */
export type SpaceRef = ShareRef;
export interface SpaceInfo extends SpaceRef {
  /** The name people gave it (the group's title without the suffix). */
  title: string;
  /** You made it (you're its owner). */
  mine: boolean;
  /** Everyone in it can add files (else only the owner). */
  open: boolean;
}
export interface SpacePerson {
  id: string;
  name: string;
  owner: boolean;
}

/** A channel shared with you: one you joined and didn't create, that looks like a shared library. */
export interface IncomingShare extends ShareRef {
  title: string;
}

/**
 * Nimbus TV: a library you share. Its titles are copied (forwarded, not uploaded again) into a
 * channel of its own, without your watch history; friends join that channel with its invite link.
 */
export interface ShareDef {
  /** Random id. */
  id: string;
  /** Name (friends see it). */
  n: string;
  /** The channel. */
  ch: string;
  ah: string;
  /** Invite link. */
  lk?: string;
  /** Whole sections shared ("movies", "series", "anime"): what's added to them later is shared too. */
  cs?: string[];
  /** Single titles, as short hashes (as My List keeps them). */
  ti?: string[];
  /** Created (ms). */
  t: number;
}

/** An upload link: people who open it can send files into one folder through the upload bot. */
export interface UploadLink {
  /** Code in the link (t.me/<bot>?start=<code>): which app and channel, plus a random part. */
  c: string;
  /** Folder the files go into. */
  p: string;
  /** Name guests see; the folder's name if not set. */
  n?: string;
  /** Created and expiry times (ms); no expiry when not set. */
  t: number;
  x?: number;
  /** Turned off (kept so it can be turned on again). */
  off?: 1;
}

/** A backup of an app's settings and preferences (see prefsBackup.ts). */
export interface PrefsData {
  /** The app that made it: "nimbus" or "tv". */
  app: string;
  /** App version that made it. */
  ver: string;
  /** When (ms). */
  at: number;
  /** Which kind of device, e.g. "Windows app". */
  dev: string;
  /** Settings. */
  s: Record<string, unknown>;
  /** Other preferences kept on the device. */
  l: Record<string, string>;
}
