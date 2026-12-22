/**
 * Copy on a second Telegram account: which messages to copy, and which copies need new details (pure,
 * see tests/accountCopy.test.ts). Works on stored messages, so split files, earlier versions, empty
 * folders and the (encrypted) vault come out the same. Nothing is ever deleted there, and trashing a
 * file here doesn't touch its copy.
 */
import type { RawItem } from "./types";

/** For each stored message ("main:12"): its copy's message there, and a mark of the details it was given. */
export type CopyNotes = Record<string, [id: number, mark: string]>;
/** A message in the copy: the Telegram file it holds ("" for a text message). */
export interface CopiedItem {
  id: number;
  doc: string;
  item: Pick<RawItem, "meta" | "folderMarker">;
}

export const noteKey = (i: Pick<RawItem, "src" | "id">) => `${i.src}:${i.id}`;

/** A short mark of a message's details, whatever order they're written in. */
export function markOf({ meta }: Pick<RawItem, "meta">): string {
  if (!meta) return "";
  const sorted = (v: any): any => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => [k, sorted(v[k])])) : v);
  const s = JSON.stringify(sorted(meta));
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 2654435761);
    b = Math.imul(b ^ s.charCodeAt(i), 1597334677);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** Files, empty folders and the vault's key; not the settings backup or upload links, which are this account's own. */
const kept = (i: RawItem) => !i.folderMarker || !i.meta?.k || i.meta.k === "folder" || i.meta.k === "vault";

export interface CopyPlan {
  add: RawItem[];
  edit: { item: RawItem; id: number }[];
  /** Files (not messages) that are in the copy, and that will be added. */
  done: number;
  left: number;
}
const count = (items: RawItem[]) => new Set(items.filter((i) => !i.folderMarker).map((i) => (i.meta?.g ? `g:${i.meta.g}` : noteKey(i)))).size;

export function copyPlan(items: RawItem[], notes: CopyNotes): CopyPlan {
  const want = items.filter((i) => kept(i) && !i.meta?.x).sort((a, b) => a.date - b.date || a.id - b.id);
  const add: RawItem[] = [];
  const edit: CopyPlan["edit"] = [];
  const have: RawItem[] = [];
  for (const i of want) {
    const n = notes[noteKey(i)];
    if (!n) add.push(i);
    else {
      have.push(i);
      if (n[1] !== markOf(i)) edit.push({ item: i, id: n[0] });
    }
  }
  return { add, edit, done: count(have), left: count(add) };
}

/** What a message is, for finding its copy again: its Telegram file, or which folder or key it stands for. */
const what = (doc: string, i: Pick<RawItem, "meta" | "folderMarker">) => (i.folderMarker ? `${i.meta?.k || "folder"}:${i.meta?.p || "/"}` : doc);

/** Finds which copies belong to which messages, from what's in the copy (on a new device, or when another device added some). */
export function matchCopies(items: RawItem[], docs: string[], there: CopiedItem[]): CopyNotes {
  const out: CopyNotes = {};
  const free = new Map<string, { id: number; mark: string }[]>();
  for (const c of [...there].sort((a, b) => a.id - b.id)) {
    const w = what(c.doc, c.item);
    if (w) free.set(w, [...(free.get(w) || []), { id: c.id, mark: markOf(c.item) }]);
  }
  // The same file can be there more than once (copied inside Nimbus): the one with the same details first.
  for (const exact of [true, false]) {
    items.forEach((i, n) => {
      if (out[noteKey(i)]) return;
      const list = free.get(what(docs[n], i));
      const at = list ? (exact ? list.findIndex((c) => c.mark === markOf(i)) : 0) : -1;
      if (!list || at < 0 || !list[at]) return;
      const [c] = list.splice(at, 1);
      out[noteKey(i)] = [c.id, c.mark];
    });
  }
  return out;
}
