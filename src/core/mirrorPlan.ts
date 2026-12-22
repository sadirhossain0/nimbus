/**
 * Copy of your library: what to copy, and where it goes (pure, see tests/mirror.test.ts). Your own
 * files as in Files: not the trash, earlier versions or the vault.
 *
 * Nothing is ever deleted: a file trashed in Nimbus stays in the copy. A new version of a file takes
 * the older one's place, and a rename or move is followed, but only for files that are still as
 * Nimbus wrote them. Anything else in the folder (yours, or a copy you changed) is left alone, and
 * the file from Nimbus goes next to it with " (2)" in its name.
 */
import { normPath } from "./meta";
import type { CloudFile } from "./types";

/** What was written for a file: path in the copy, size, the time on disk, version lineage. */
export type Copied = [rel: string, size: number, mtime: number, lineage?: string];
export type CopyIndex = Record<string, Copied>;
/** A file in the folder: path, size, time. */
export type OnDisk = [rel: string, size: number, mtime: number];

export interface Plan {
  copy: { f: CloudFile; rel: string; replace?: { key: string; was: [size: number, mtime: number] } }[];
  move: { key: string; from: string; to: string }[];
  /** Already there (from an earlier copy), only to be noted. */
  adopt: CopyIndex;
  done: number;
  /** Files with parts missing in Telegram. */
  broken: number;
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
/** A name every system accepts (the drive may be read on Windows later). */
export function safeName(s: string): string {
  let n = s.normalize("NFC").replace(/[\0-\x1f<>:"/\\|?*]/g, "_").replace(/[. ]+$/, "").trimStart();
  if (!n) return "_";
  if (RESERVED.test(n) || n.toLowerCase() === ".nimbus-copy") n = `_${n}`;
  const size = (x: string) => new TextEncoder().encode(x).length;
  if (size(n) > 200) {
    const dot = n.lastIndexOf(".");
    const ext = dot > 0 && n.length - dot <= 12 ? n.slice(dot) : "";
    const stem = [...n.slice(0, n.length - ext.length)];
    while (size(stem.join("") + ext) > 200) stem.pop();
    n = stem.join("").trimEnd() + ext;
  }
  return n;
}
const id = (rel: string) => rel.normalize("NFC").toLowerCase();
const split = (name: string): [string, string] => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
};
const dirOf = (rel: string) => rel.slice(0, rel.lastIndexOf("/") + 1);

/** The same time on disk: some drives keep 2-second steps, and FAT ones shift by whole hours with summer time. */
export function sameTime(a: number, b: number) {
  const d = Math.abs(a - b);
  const off = d % 3_600_000;
  return d < 26 * 3_600_000 && Math.min(off, 3_600_000 - off) <= 2000;
}

export function plan(files: CloudFile[], versions: CloudFile[], index: CopyIndex, disk: OnDisk[]): Plan {
  const own = files.filter((f) => !f.trashed && !f.vault && !f.old && (f.src === "main" || f.src === "saved"));
  const want = own.filter((f) => !f.missing.length).sort((a, b) => a.date - b.date || a.key.localeCompare(b.key));
  const out: Plan = { copy: [], move: [], adopt: {}, done: 0, broken: own.length - want.length };
  const onDisk = new Map(disk.map((d) => [id(d[0]), d]));
  const isAt = (c: Copied | undefined) => {
    const d = c && onDisk.get(id(c[0]));
    return !!d && d[1] === c![1] && sameTime(d[2], c![2]);
  };
  const wanted = new Set(want.map((f) => f.key));
  // (A file gets its lineage only when a second version arrives, so the list knows it better than the note.)
  const lineage = new Map(versions.map((v) => [v.key, v.lineage]));
  /** Copies whose file is no longer in the list as it was (replaced or trashed), by path. */
  const former = new Map<string, string>();
  for (const [key, c] of Object.entries(index)) if (!wanted.has(key)) former.set(id(c[0]), key);

  const place = new Map(want.map((f) => {
    const dir = normPath(f.folder).split("/").filter(Boolean).map((s) => safeName(s) + "/").join("");
    return [f.key, { dir, name: safeName(f.name) }];
  }));
  const taken = new Set<string>();
  for (const { dir } of place.values()) for (let d = dir; d; d = dirOf(d.slice(0, -1))) taken.add(id(d.slice(0, -1)));
  const fits = (rel: string, p: { dir: string; name: string }) => {
    if (dirOf(rel) !== p.dir) return false;
    const n = rel.slice(p.dir.length);
    if (n === p.name) return true;
    const [stem, ext] = split(p.name);
    return n.startsWith(`${stem} (`) && n.endsWith(`)${ext}`) && /^\d+$/.test(n.slice(stem.length + 2, n.length - ext.length - 1));
  };
  const free = (p: { dir: string; name: string }) => {
    const [stem, ext] = split(p.name);
    for (let i = 1; ; i++) {
      const rel = p.dir + (i === 1 ? p.name : `${stem} (${i})${ext}`);
      if (!taken.has(id(rel)) && !onDisk.has(id(rel))) return rel;
    }
  };

  // Those in their place keep it, before anything new gets a name.
  const rest: CloudFile[] = [];
  for (const f of want) {
    const c = index[f.key];
    if (c && c[1] === f.size && isAt(c) && fits(c[0], place.get(f.key)!)) {
      taken.add(id(c[0]));
      out.done++;
    } else rest.push(f);
  }
  for (const f of rest) {
    const p = place.get(f.key)!;
    const c = index[f.key];
    const best = p.dir + p.name;
    if (c && c[1] === f.size && isAt(c) && !taken.has(id(c[0]))) {
      // Only its capitals changed: the same place. Else the first free name.
      const to = id(c[0]) === id(best) ? best : free(p);
      taken.add(id(to));
      taken.add(id(c[0]));
      out.move.push({ key: f.key, from: c[0], to });
      continue;
    }
    const d = onDisk.get(id(best));
    if (d && !taken.has(id(best))) {
      if (d[1] === f.size && sameTime(d[2], f.date)) {
        taken.add(id(best));
        out.adopt[f.key] = [d[0], d[1], d[2], f.lineage];
        out.done++;
        continue;
      }
      const old = former.get(id(best));
      if (old && f.lineage && (lineage.get(old) ?? index[old][3]) === f.lineage && isAt(index[old])) {
        taken.add(id(best));
        out.copy.push({ f, rel: d[0], replace: { key: old, was: [d[1], d[2]] } });
        continue;
      }
    }
    const rel = free(p);
    taken.add(id(rel));
    out.copy.push({ f, rel });
  }
  return out;
}
