/**
 * Upload links: anyone with a link can send files into one of your folders through your own
 * Telegram bot (the upload bot, see uploadBot.ts). They need Telegram, not Nimbus.
 *
 * The list of links is a small text message in the storage channel, pinned so the bot can read it
 * through Telegram's Bot API (a bot can read a chat's pinned message, not its history). Changing
 * the list writes a new message, pins it and removes the old one, so the bot never reads a stale copy.
 */
import { META_TAG } from "../config";
import { replaceItems, requireOnline, useLibrary } from "./library";
import { baseName, isUnder, normPath } from "./meta";
import { makeCode } from "./linkCode";
import type { FileMeta, RawItem, UploadLink } from "./types";

export { linkLabel, linkState, linkUrl, makeCode, parseCode } from "./linkCode";

/** Telegram text messages hold 4096 characters; leave room for the first line. */
const MAX_LIST_JSON = 3900;
export const NEEDS_CHANNEL = "Upload links need the private channel as storage (Settings → Storage destination).";

/** The newest stored list (an older one left behind by an interrupted change is ignored). */
export function linkList(items: RawItem[] = useLibrary.getState().items) {
  const all = items.filter((i) => i.folderMarker && i.src === "main" && i.meta?.k === "links");
  all.sort((a, b) => (b.meta!.at || 0) - (a.meta!.at || 0) || b.id - a.id);
  return { current: all[0] as RawItem | undefined, all, links: all[0]?.meta?.lk || [] };
}

const firstName = (name?: string) => (name || "").trim().split(/\s+/)[0]?.slice(0, 40) || "";

/** Write the list, pin it where the bot reads it, and remove the previous one. */
export async function saveLinks(links: UploadLink[]) {
  requireOnline();
  const { backend, account } = useLibrary.getState();
  if (!backend?.pin) throw new Error("Upload links work with your Telegram account, not the demo.");
  if (!backend.channelId()) throw new Error(NEEDS_CHANNEL);
  const meta: FileMeta = { v: 1, k: "links", p: "/", lk: links, o: firstName(account?.name), at: Date.now() };
  if (META_TAG.length + JSON.stringify(meta).length > MAX_LIST_JSON) {
    throw new Error("That's more upload links than Nimbus can keep. Delete a few you don't use any more.");
  }
  const { all } = linkList();
  const item = await backend.addMarker(meta);
  await backend.pin(item);
  // An old list that fails to delete is harmless: the newest one wins.
  if (all.length) await backend.remove(all).catch(() => {});
  replaceItems([item], all);
}

export async function createLink(folder: string, opts: { name?: string; days?: number } = {}): Promise<UploadLink> {
  const channel = useLibrary.getState().backend?.channelId();
  if (!channel) throw new Error(NEEDS_CHANNEL);
  const p = normPath(folder);
  const link: UploadLink = { c: makeCode(channel), p, t: Date.now() };
  const name = opts.name?.replace(/\s+/g, " ").trim().slice(0, 60);
  if (name && name !== (p === "/" ? "Home" : baseName(p))) link.n = name;
  if (opts.days) link.x = Date.now() + opts.days * 86400000;
  await saveLinks([...linkList().links, link]);
  return link;
}

/** Change a link (turn off/on, rename, new expiry), or delete it with `null`. */
export async function updateLink(code: string, patch: Partial<UploadLink> | null) {
  const links = linkList().links;
  if (!links.some((l) => l.c === code)) throw new Error("That upload link is gone. It may have been deleted on another device.");
  const next = patch === null ? links.filter((l) => l.c !== code) : links.map((l) => {
    if (l.c !== code) return l;
    const u = { ...l, ...patch };
    for (const k of Object.keys(u) as (keyof UploadLink)[]) if (u[k] === undefined) delete u[k];
    return u;
  });
  await saveLinks(next);
}

/** A folder was renamed: its links (and those of folders inside it) follow it. */
export async function moveLinks(from: string, to: string) {
  const { links } = linkList();
  if (!links.some((l) => isUnder(l.p, from))) return;
  await saveLinks(links.map((l) => (isUnder(l.p, from) ? { ...l, p: normPath(to + l.p.slice(normPath(from).length)) } : l)));
}

/** A folder was deleted: links into it (or folders inside it) go too, so nobody fills it again. */
export async function dropLinks(folder: string) {
  const { links } = linkList();
  if (!links.some((l) => isUnder(l.p, folder))) return;
  await saveLinks(links.filter((l) => !isUnder(l.p, folder)));
}

/** Links for one folder, newest first. */
export const linksFor = (links: UploadLink[], folder: string) => links.filter((l) => l.p === normPath(folder)).sort((a, b) => b.t - a.t);
