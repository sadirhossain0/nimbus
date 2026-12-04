/**
 * The upload bot: your own Telegram bot (made in BotFather) collects files for upload links.
 * Someone opens t.me/<bot>?start=<code> and sends files to the bot; the bot copies each one into
 * your storage channel with the folder in its caption, so it shows up in that folder. Telegram
 * copies the file itself: nothing is downloaded or uploaded again, whatever its size.
 *
 * There's no server. Whichever of your apps is open (Nimbus or Nimbus TV, on any device) answers
 * the bot. Telegram keeps what people send for 24 hours, so files sent while every app is closed
 * arrive when one opens within a day. Each saved file gets a 👍 so the sender knows.
 *
 * The bot's key (token) is kept on the device, never in settings backups, and in a note in your
 * Saved Messages so your other devices and the other app find it. Bots can't read Saved Messages.
 * It's part of every Bot API address, so addresses and raw network errors are never shown or logged.
 */
import { create } from "zustand";
import { META_TAG, NS } from "../config";
import { sync, useLibrary } from "./library";
import { buildCaption, metaFits, parseCaption } from "./meta";
import type { FileMeta, UploadLink } from "./types";
import { linkLabel, linkList, linkState, linkUrl, parseCode, saveLinks } from "./uploadLinks";

export interface BotInfo {
  token: string;
  id: number;
  username: string;
  name: string;
}

export type BotStatus = "off" | "starting" | "running" | "elsewhere" | "retrying" | "rejected";

interface BotState {
  info: BotInfo | null;
  status: BotStatus;
  /** Files saved by this device since the app opened. */
  saved: number;
}

const KEY = `${NS}-upload-bot`;
/** Tag of the note in Saved Messages; the same for both apps, so one bot serves both. A hashtag,
 * because Telegram's search finds a hashtag exactly. */
export const NOTE_TAG = "#nimbusuploadbot";
const API = "https://api.telegram.org";

function loadLocal(): BotInfo | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null");
    return v && typeof v.token === "string" && v.username ? v : null;
  } catch {
    return null;
  }
}

function saveLocal(info: BotInfo | null) {
  try {
    if (info) localStorage.setItem(KEY, JSON.stringify(info));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: kept for this session */
  }
}

export const useUploadBot = create<BotState>(() => ({ info: loadLocal(), status: "off", saved: 0 }));
const S = () => useUploadBot.getState();

// ---- Bot API ------------------------------------------------------------------------------------

export class BotApiError extends Error {
  constructor(public code: number, message: string, public retryAfter?: number) {
    super(message);
  }
}

/**
 * One Bot API call. Sent as a form (not JSON) so the browser makes a "simple" request: Telegram's
 * server answers the CORS preflight that JSON would need with an error.
 */
export async function botApi<T = any>(token: string, method: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    body.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  let res: Response;
  try {
    res = await fetch(`${API}/bot${token}/${method}`, { method: "POST", body, signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new BotApiError(0, "Can't reach Telegram's bot server. Check your internet connection.");
  }
  let j: any = null;
  try {
    j = await res.json();
  } catch {
    /* not JSON */
  }
  if (!j) throw new BotApiError(res.status, `Telegram's bot server answered with error ${res.status}.`);
  if (!j.ok) throw new BotApiError(j.error_code || res.status, String(j.description || "Telegram refused the request."), j.parameters?.retry_after);
  return j.result as T;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });

/** Couldn't finish because the network or Telegram is down: handle this update again later. */
class TryLater extends Error {}

/** Wait out flood limits (a 30-photo album hits Telegram's ~20 messages a minute per channel). */
async function withRetry<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let i = 0; ; i++) {
    if (signal.aborted) throw new TryLater();
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof BotApiError)) throw e;
      if (e.code === 429) {
        await sleep((e.retryAfter || 5) * 1000 + 300, signal);
        continue;
      }
      if (e.code === 0 || e.code >= 500) {
        if (i < 4) {
          await sleep(1500 * 2 ** i, signal);
          continue;
        }
        throw new TryLater();
      }
      throw e;
    }
  }
}

// ---- Setup ---------------------------------------------------------------------------------------

const TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/;

function noteText(info: BotInfo) {
  return `🤖 Upload bot for Nimbus and Nimbus TV (@${info.username}). This message holds the bot's key: keep it private, and delete it to disconnect the bot everywhere.\n${NOTE_TAG} ${JSON.stringify({ t: info.token, id: info.id, u: info.username, n: info.name })}`;
}

/** Connect the bot from its token: check it, make it an admin of the channel, save it, start answering. */
export async function connectUploadBot(input: string): Promise<BotInfo> {
  const token = input.trim().replace(/^bot/i, "");
  if (!TOKEN_RE.test(token)) throw new Error("That doesn't look like a bot token. In BotFather: /mybots → your bot → API Token, then copy the whole line.");
  const backend = useLibrary.getState().backend;
  if (!backend?.setNote || !backend.pin) throw new Error("Upload links work with your Telegram account, not the demo.");
  if (!backend.channelId()) throw new Error("Upload links need the private channel as storage (Settings → Storage destination).");
  let me: any;
  try {
    me = await botApi(token, "getMe");
  } catch (e: any) {
    if (e?.code === 401 || e?.code === 404) throw new Error("Telegram didn't accept that token. Copy it again from BotFather (/mybots → your bot → API Token).");
    throw e;
  }
  if (!me?.is_bot || !me.username) throw new Error("That token isn't a bot's.");
  // A webhook would take the bot's messages away from the apps.
  const hook: any = await botApi(token, "getWebhookInfo").catch(() => null);
  if (hook?.url) await botApi(token, "deleteWebhook", { drop_pending_updates: false });
  await backend.addBotAdmin(me.username, "Upload links");
  const info: BotInfo = { token, id: me.id, username: me.username, name: me.first_name || me.username };
  markAdmin(info, backend.channelId()!);
  // What people see in the bot before they start it. Not essential: skip if Telegram refuses.
  await botApi(token, "setMyShortDescription", { short_description: "Collects files for Nimbus upload links." }).catch(() => {});
  await botApi(token, "setMyDescription", { description: "This bot collects files for Nimbus upload links. Open the link you were given, then send your photos, videos and files here." }).catch(() => {});
  await backend.setNote(NOTE_TAG, noteText(info));
  saveLocal(info);
  useUploadBot.setState({ info });
  startUploadBot();
  return info;
}

/** Stop and forget the bot on every device and in both apps (its links stop working). */
export async function disconnectUploadBot() {
  stopUploadBot();
  const backend = useLibrary.getState().backend;
  await backend?.setNote?.(NOTE_TAG, null);
  saveLocal(null);
  useUploadBot.setState({ info: null, status: "off" });
}

/** Another device or the other app connected the bot: pick it up from Saved Messages. */
export async function findUploadBot(): Promise<BotInfo | null> {
  const backend = useLibrary.getState().backend;
  if (!backend?.note) return S().info;
  let text: string | null = null;
  try {
    text = await backend.note(NOTE_TAG);
  } catch {
    return S().info;
  }
  if (!text) {
    // Disconnected elsewhere.
    if (S().info) {
      stopUploadBot();
      saveLocal(null);
      useUploadBot.setState({ info: null, status: "off" });
    }
    return null;
  }
  try {
    const j = JSON.parse(text);
    if (typeof j.t !== "string" || !TOKEN_RE.test(j.t) || !j.u) return S().info;
    const info: BotInfo = { token: j.t, id: Number(j.id) || 0, username: String(j.u), name: String(j.n || j.u) };
    if (S().info?.token !== info.token) {
      stopUploadBot();
      saveLocal(info);
      useUploadBot.setState({ info });
    }
    return info;
  } catch {
    return S().info;
  }
}

const ADMIN_KEY = `${NS}-upload-bot-admin`;

/** Remember that this bot is an admin of this channel, so making a link doesn't ask Telegram again. */
function markAdmin(info: BotInfo, channel: string) {
  try {
    localStorage.setItem(ADMIN_KEY, `${info.id}:${channel}`);
  } catch {
    /* asked again next time */
  }
}

/** Before a link is made in this app: the bot must be an admin of this app's channel too. */
export async function ensureBotAdmin() {
  const info = S().info;
  const backend = useLibrary.getState().backend;
  if (!info) throw new Error("Connect your upload bot first (Settings → Upload links).");
  const channel = backend?.channelId();
  if (!channel) throw new Error("Upload links need the private channel as storage (Settings → Storage destination).");
  let known: string | null = null;
  try {
    known = localStorage.getItem(ADMIN_KEY);
  } catch {
    /* storage blocked */
  }
  if (known === `${info.id}:${channel}`) return;
  await backend.addBotAdmin(info.username, "Upload links");
  markAdmin(info, channel);
}

export interface CheckLine {
  ok: boolean;
  text: string;
}

/** "Check setup": the same path a guest's file takes, end to end, without sending anything. */
export async function checkUploadBot(): Promise<CheckLine[]> {
  const out: CheckLine[] = [];
  const info = S().info;
  const backend = useLibrary.getState().backend;
  if (!info) return [{ ok: false, text: "No bot connected." }];
  try {
    const me: any = await botApi(info.token, "getMe");
    out.push({ ok: true, text: `Telegram accepts the key for @${me.username}.` });
  } catch (e: any) {
    out.push({ ok: false, text: e?.code === 401 ? "Telegram no longer accepts the bot's key. Was it changed in BotFather? Connect the bot again with the new token." : e.message });
    return out;
  }
  const channel = backend?.channelId();
  if (!channel) {
    out.push({ ok: false, text: "This app stores files in Saved Messages. Upload links need the private channel." });
    return out;
  }
  try {
    const m: any = await botApi(info.token, "getChatMember", { chat_id: channel, user_id: info.id });
    const ok = m?.status === "administrator" && m.can_post_messages !== false;
    out.push(ok ? { ok, text: "The bot can post into your channel." } : { ok, text: "The bot isn't an admin of your channel. Make a new link to add it again." });
    if (!ok) return out;
  } catch (e: any) {
    out.push({ ok: false, text: `The bot can't see your channel (${e.message}). Make a new link to add it again.` });
    return out;
  }
  try {
    if (!linkList().current) await saveLinks([]);
    const want = linkList().current?.meta?.at;
    const read = await readList(info.token, channel, true);
    const ok = !!read && read.at === want;
    out.push(ok ? { ok, text: "The bot reads your list of links." }
      : { ok, text: read ? "The bot reads an old list of links. Change any link to write it again." : "The bot can't find your list of links. Change any link to write it again." });
  } catch (e: any) {
    out.push({ ok: false, text: `The bot can't read your list of links: ${e.message}` });
  }
  const st = S().status;
  out.push(
    st === "running" ? { ok: true, text: "This device is answering the bot right now." }
      : st === "elsewhere" ? { ok: true, text: "Another device or tab is answering the bot right now." }
        : { ok: false, text: "No app is answering the bot on this device yet. It starts by itself while the app is open." },
  );
  return out;
}

// ---- Answering the bot ---------------------------------------------------------------------------

let ctl: AbortController | null = null;
let onSaved: ((n: number, folder: string, from: string) => void) | null = null;

/** The app is told when files arrive in its own channel (to show them and say so). */
export function onUploadSaved(fn: typeof onSaved) {
  onSaved = fn;
}

export function startUploadBot() {
  const info = S().info;
  if (!info || ctl) return;
  ctl = new AbortController();
  const signal = ctl.signal;
  useUploadBot.setState({ status: "starting" });
  runLocked(info, signal).finally(() => {
    if (ctl?.signal === signal) ctl = null;
    if (S().status !== "rejected") useUploadBot.setState({ status: "off" });
  });
}

export function stopUploadBot() {
  ctl?.abort();
  ctl = null;
  if (S().status !== "rejected") useUploadBot.setState({ status: "off" });
}

/** One answering loop per bot across this browser's tabs (and both apps, when on one site). */
async function runLocked(info: BotInfo, signal: AbortSignal) {
  const locks: any = (navigator as any).locks;
  if (!locks?.request) return run(info, signal);
  while (!signal.aborted) {
    let got = false;
    await locks.request(`nimbus-upload-bot-${info.id}`, { ifAvailable: true }, async (lock: any) => {
      if (!lock) return;
      got = true;
      await run(info, signal);
    });
    if (got || signal.aborted) return;
    useUploadBot.setState({ status: "elsewhere" });
    await sleep(30000, signal);
  }
}

async function run(info: BotInfo, signal: AbortSignal) {
  const { token } = info;
  let offset = 0;
  let fails = 0;
  while (!signal.aborted) {
    let updates: any[];
    try {
      updates = await botApi<any[]>(token, "getUpdates", { offset: offset || undefined, timeout: 25, allowed_updates: ["message"] }, signal);
      fails = 0;
      if (S().status !== "running") useUploadBot.setState({ status: "running" });
    } catch (e: any) {
      if (signal.aborted) return;
      if (e?.code === 409) {
        // Another device is answering (its request ended ours). Let it; look again in a while.
        useUploadBot.setState({ status: "elsewhere" });
        await sleep(40000 + Math.random() * 20000, signal);
        continue;
      }
      if (e?.code === 401 || e?.code === 404) {
        useUploadBot.setState({ status: "rejected" });
        return;
      }
      useUploadBot.setState({ status: "retrying" });
      await sleep(e?.code === 429 ? (e.retryAfter || 5) * 1000 : Math.min(60000, 3000 * 2 ** fails++), signal);
      continue;
    }
    for (const u of updates) {
      try {
        await handle(info, u, signal);
      } catch (e) {
        if (e instanceof TryLater) break; // not confirmed: Telegram hands it over again
        console.warn("Upload bot:", e instanceof BotApiError ? e.message : (e as any)?.message || "error");
      }
      offset = u.update_id + 1;
    }
    if (updates.length && offset <= updates[updates.length - 1].update_id) {
      // Stopped part-way (network or Telegram down): the rest comes again on the next call.
      useUploadBot.setState({ status: "retrying" });
      await sleep(10000, signal);
    }
  }
}

// ---- One message from a guest ---------------------------------------------------------------------

/** Which link each guest chat is using: from memory, or the welcome message pinned in their chat. */
const guestLinks = new Map<number, string>();
const lists = new Map<string, { at: number; value: Promise<ListValue | null> }>();
const hinted = new Map<number, number>();

interface ListValue {
  links: UploadLink[];
  owner: string;
  at: number;
}

/** The pinned list of a channel, as the bot sees it. Kept for 20 seconds. */
async function readList(token: string, chatId: string, fresh = false): Promise<ListValue | null> {
  const hit = lists.get(chatId);
  if (!fresh && hit && Date.now() - hit.at < 20000) return hit.value;
  const value = botApi(token, "getChat", { chat_id: chatId }).then((c: any) => {
    const meta = parseCaption(c?.pinned_message?.text);
    if (meta?.k !== "links") return null;
    return { links: meta.lk || [], owner: meta.o || "", at: meta.at || 0 };
  });
  lists.set(chatId, { at: Date.now(), value });
  value.catch(() => lists.delete(chatId));
  return value;
}

type Found = { ok: true; link: UploadLink; owner: string; chatId: string; app: "nimbus" | "tv" } | { ok: false; why: string };

async function findLink(token: string, code: string): Promise<Found> {
  const where = parseCode(code);
  if (!where) return { ok: false, why: "That isn't an upload link. Open the link you were given again." };
  let list: ListValue | null;
  try {
    list = await readList(token, where.chatId);
  } catch (e: any) {
    if (e instanceof BotApiError && (e.code === 0 || e.code >= 500 || e.code === 429)) throw new TryLater();
    // Fail closed: if the list can't be read, nothing is accepted.
    return { ok: false, why: "This upload link isn't working right now. Ask the person who sent it." };
  }
  const link = list?.links.find((l) => l.c === code);
  if (!list || !link) return { ok: false, why: "This upload link doesn't work any more. Ask the person who sent it for a new one." };
  const st = linkState(link);
  if (st === "off") return { ok: false, why: "This upload link has been turned off." };
  if (st === "expired") return { ok: false, why: "This upload link has expired. Ask the person who sent it for a new one." };
  return { ok: true, link, owner: list.owner, chatId: where.chatId, app: where.app };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Text from guests goes into captions: one line, no metadata tag, limited length. */
const clean = (s: string | undefined, max: number) => (s || "").replace(/[\r\n\t]+/g, " ").split(META_TAG).join("nimbus ").trim().slice(0, max);
const senderName = (f: any) => clean([f?.first_name, f?.last_name].filter(Boolean).join(" ") || (f?.username ? "@" + f.username : ""), 64) || "Someone";

async function say(token: string, chat: number, text: string, signal: AbortSignal, html = false) {
  return withRetry(() => botApi(token, "sendMessage", { chat_id: chat, text, parse_mode: html ? "HTML" : undefined, link_preview_options: { is_disabled: true } }), signal);
}

async function welcome(info: BotInfo, chat: number, code: string | undefined, signal: AbortSignal) {
  const { token } = info;
  if (!code) {
    await say(token, chat, "This bot collects files for Nimbus upload links. Open the upload link you were given, then send your photos, videos and files here.", signal);
    return;
  }
  const f = await findLink(token, code);
  if ("why" in f) {
    guestLinks.delete(chat);
    await botApi(token, "unpinAllChatMessages", { chat_id: chat }).catch(() => {});
    await say(token, chat, f.why, signal);
    return;
  }
  const app = f.app === "tv" ? "Nimbus TV" : "Nimbus";
  const who = f.owner ? `${esc(f.owner)}'s` : "the";
  const text = [
    `📥 <b>Send files for “${esc(linkLabel(f.link))}”</b>`,
    `They go straight into ${who} ${app}. Photos, videos and documents, up to 2 GB each.`,
    "",
    "Each file gets a 👍 once it's saved. No 👍 after a day? Send it again.",
    "",
    `<a href="${linkUrl(info.username, code)}">Upload link</a>`,
  ].join("\n");
  const sent: any = await say(token, chat, text, signal, true);
  guestLinks.set(chat, code);
  // The pinned welcome is how any of your apps knows which link this chat uses, later.
  await botApi(token, "unpinAllChatMessages", { chat_id: chat }).catch(() => {});
  await botApi(token, "pinChatMessage", { chat_id: chat, message_id: sent.message_id, disable_notification: true }).catch(() => {});
}

async function guestCode(token: string, chat: number): Promise<string | null> {
  const known = guestLinks.get(chat);
  if (known) return known;
  let c: any;
  try {
    c = await botApi(token, "getChat", { chat_id: chat });
  } catch (e) {
    if (e instanceof BotApiError && (e.code === 0 || e.code >= 500 || e.code === 429)) throw new TryLater();
    return null;
  }
  const pin = c?.pinned_message;
  const urls = [...(pin?.entities || []).map((e: any) => e.url).filter(Boolean), pin?.text || ""];
  for (const u of urls) {
    const m = /[?&]start=([A-Za-z0-9_-]{1,64})/.exec(String(u));
    if (m) {
      guestLinks.set(chat, m[1]);
      return m[1];
    }
  }
  return null;
}

const stamp = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 19).replace("T", "_").replace(/:/g, "-");

/** The file in a message and the name it gets (Telegram has no name for photos and voice notes). */
function fileOf(m: any): { name: string } | null {
  const t = stamp(m.date || Date.now() / 1000);
  if (m.animation) return { name: m.animation.file_name || `animation_${t}.mp4` };
  if (m.document) return { name: m.document.file_name || `file_${t}` };
  if (m.video) return { name: m.video.file_name || `video_${t}.mp4` };
  if (m.audio) return { name: m.audio.file_name || `${[m.audio.performer, m.audio.title].filter(Boolean).join(" - ") || `audio_${t}`}.mp3` };
  if (m.voice) return { name: `voice_${t}.ogg` };
  if (m.photo) return { name: `photo_${t}.jpg` };
  return null;
}

async function handle(info: BotInfo, u: any, signal: AbortSignal) {
  const m = u.message;
  if (!m || m.chat?.type !== "private" || m.from?.is_bot) return;
  const { token } = info;
  const chat: number = m.chat.id;
  const text: string = m.text || "";
  if (/^\/start(\s|$|@)/.test(text)) return welcome(info, chat, text.split(/\s+/)[1], signal);
  const file = fileOf(m);
  if (m.video_note) {
    // A round video can't carry a caption, so it would arrive without its folder.
    await say(token, chat, "Round video messages can't be saved. Send it as a normal video instead.", signal);
    return;
  }
  if (!file) {
    if (Date.now() - (hinted.get(chat) || 0) > 600000) {
      hinted.set(chat, Date.now());
      await say(token, chat, "Send photos, videos or files here. Text messages aren't saved.", signal);
    }
    return;
  }
  const code = await guestCode(token, chat);
  if (!code) {
    await say(token, chat, "Open the upload link you were given first, then send your files here.", signal);
    return;
  }
  const f = await findLink(token, code);
  if ("why" in f) {
    await say(token, chat, f.why, signal);
    return;
  }
  const name = clean(file.name, 200) || "file";
  const from = senderName(m.from);
  const meta: FileMeta = { v: 1, p: f.link.p, n: name, ul: { c: code, g: chat, m: m.message_id, b: from } };
  const note = clean(m.caption, 300);
  if (note) {
    meta.nt = note;
    while (!metaFits(meta) && meta.nt && meta.nt.length > 20) meta.nt = meta.nt.slice(0, Math.floor(meta.nt.length * 0.7));
    if (!metaFits(meta)) delete meta.nt;
  }
  try {
    await withRetry(() => botApi(token, "copyMessage", {
      chat_id: f.chatId, from_chat_id: chat, message_id: m.message_id, caption: buildCaption(name, meta), disable_notification: true,
    }), signal);
  } catch (e) {
    if (e instanceof TryLater) throw e;
    const why = e instanceof BotApiError ? e.message : "something went wrong";
    if (e instanceof BotApiError && /not enough rights|chat not found|bot is not a member|kicked/i.test(why)) lists.delete(f.chatId);
    await say(token, chat, `Couldn't save “${name}”: ${why}`, signal).catch(() => {});
    return;
  }
  await botApi(token, "setMessageReaction", { chat_id: chat, message_id: m.message_id, reaction: [{ type: "emoji", emoji: "👍" }] }).catch(() => {});
  useUploadBot.setState({ saved: S().saved + 1 });
  if (f.chatId === useLibrary.getState().backend?.channelId()) arrived(linkLabel(f.link), from);
}

// ---- Telling the app ------------------------------------------------------------------------------

const pending = new Map<string, { n: number; from: Set<string> }>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastSync = 0;

/** Files arrive one by one; say so once per burst, and refresh the list so they show. */
function arrived(folder: string, from: string) {
  const p = pending.get(folder) || { n: 0, from: new Set<string>() };
  p.n++;
  p.from.add(from);
  pending.set(folder, p);
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    for (const [folder, p] of pending) onSaved?.(p.n, folder, [...p.from].join(", "));
    pending.clear();
    const wait = Math.max(0, 15000 - (Date.now() - lastSync));
    setTimeout(() => {
      lastSync = Date.now();
      sync();
    }, wait);
  }, 4000);
}


// ---- When to answer -------------------------------------------------------------------------------

let watching = false;

/** Answer the bot while signed in with Telegram and online. Called once when the app starts. */
export function watchUploadBot() {
  if (watching) return;
  watching = true;
  let seen: unknown = null;
  const check = async () => {
    const { backend, offline } = useLibrary.getState();
    if (!backend?.note || offline) {
      seen = null;
      stopUploadBot();
      return;
    }
    if (backend !== seen) {
      seen = backend;
      stopUploadBot();
      await findUploadBot();
    }
    if (S().info && S().status !== "rejected") startUploadBot();
  };
  useLibrary.subscribe((s, p) => {
    if (s.backend !== p.backend || s.offline !== p.offline) check();
  });
  window.addEventListener("online", () => check());
  check();
}
