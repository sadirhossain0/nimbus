/**
 * Telegram chats: browse the media and files in any group, channel or chat of this account, open
 * and download them where they are, and copy them into Nimbus. A copy is a Telegram forward, so
 * nothing is uploaded again; the original stays in the chat.
 */
import { addItem, requireOnline, useLibrary } from "./library";
import { assemble, normPath } from "./meta";
import { registerTempFile } from "./stream";
import { rememberNames } from "./problems";
import type { ChatMediaKind, ChatRef, ChatTopic, CloudFile, FileMeta, RawItem } from "./types";

export const chatsAvailable = () => !!useLibrary.getState().backend?.browseChats;

export async function telegramChats(): Promise<ChatRef[]> {
  const b = useLibrary.getState().backend;
  if (!b?.browseChats) return [];
  const list = await b.browseChats();
  rememberNames(list.map((c) => c.title)); // for "Report a problem": chat titles never go in a report
  return list;
}

export interface ChatFile extends CloudFile {
  /** The message's text, if it had any besides the file. */
  text?: string;
}

/** One page of a chat's media, newest first. `next` loads the page after it. */
export async function chatFiles(chatId: string, kind: ChatMediaKind, query = "", before?: number, topic?: number): Promise<{ files: ChatFile[]; next?: number; count?: number }> {
  const b = useLibrary.getState().backend;
  if (!b?.chatMedia) return { files: [] };
  const { items, next, count } = await b.chatMedia(chatId, { kind, query, before, topic });
  const text = new Map(items.map((i) => [`${i.src}:${i.id}`, i.text]));
  const files: ChatFile[] = assemble(items).files.map((f) => ({ ...f, text: text.get(`${f.parts[0].src}:${f.parts[0].id}`) }));
  // Newest first, like the chat; and openable/streamable like any library file.
  files.sort((a, b) => b.parts[0].id - a.parts[0].id);
  for (const f of files) registerTempFile(f);
  return { files, next, count };
}

/** A group's topics (General first), or none when it doesn't use topics. */
export async function chatTopics(chatId: string): Promise<ChatTopic[]> {
  const b = useLibrary.getState().backend;
  if (!b?.chatTopics) return [];
  const list = await b.chatTopics(chatId);
  rememberNames(list.map((t) => t.title));
  return list;
}

/** Copy chat files into a Nimbus folder. Returns how many were copied. */
export async function copyToNimbus(files: CloudFile[], folder: string): Promise<number> {
  requireOnline();
  const b = useLibrary.getState().backend;
  if (!b?.copyFromChat) throw new Error("Copying from chats isn't available here.");
  const parts: RawItem[] = files.map((f) => f.parts[0]);
  const copies = await b.copyFromChat(parts);
  let done = 0;
  for (const [i, raw] of copies.entries()) {
    if (!raw) continue;
    const name = files[i].name;
    const meta: FileMeta = { v: 1, p: normPath(folder) };
    if (raw.name !== name) meta.n = name;
    await b.updateMeta(raw, meta, name);
    addItem({ ...raw, meta });
    done++;
  }
  return done;
}
