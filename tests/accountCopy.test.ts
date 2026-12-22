import { copyPlan, markOf, matchCopies, noteKey, type CopiedItem, type CopyNotes } from "../src/core/accountCopyPlan";
import type { RawItem } from "../src/core/types";

let failed = 0;
const ok = (c: boolean, m: string) => { console.log(`${c ? "ok  " : "FAIL"} ${m}`); if (!c) failed++; };
const it = (id: number, meta: any = {}, o: Partial<RawItem> = {}): RawItem => ({ src: "main", id, date: id * 1000, name: `f${id}`, size: 5, mime: "", hasThumb: false, meta: { v: 1, p: "/", ...meta }, ...o });
const mark = (k: any, p = "/") => it(0, { k, p }, { folderMarker: true });
const items = [
  it(3, { p: "/B" }), it(1), it(2, { g: "s", i: 0, c: 2 }), it(4, { g: "s", i: 1, c: 2 }), it(5, { x: 99 }),
  { ...mark("folder", "/Empty"), id: 6, date: 6000 }, { ...mark("vault"), id: 7, date: 7000 }, { ...mark("prefs"), id: 8, date: 8000 }, { ...mark("links"), id: 9, date: 9000 },
];
const p = copyPlan(items, {});
ok(p.add.map((i) => i.id).join() === "1,2,3,4,6,7", "oldest first; no trash, settings or links");
ok(p.left === 3 && p.done === 0, "a split file counts once");
const notes: CopyNotes = {};
p.add.forEach((i, n) => (notes[noteKey(i)] = [100 + n, markOf(i)]));
const q = copyPlan(items, notes);
ok(!q.add.length && !q.edit.length && q.done === 3, "all there: nothing to do");
const moved = items.map((i) => (i.id === 1 ? it(1, { p: "/New", n: "x" }) : i.id === 3 ? it(3, { p: "/B", x: 5 }) : i));
const r = copyPlan(moved, notes);
ok(r.edit.length === 1 && r.edit[0].id === 100 && !r.add.length, "moved: its copy is changed; trashed: its copy stays as it was");
ok(!copyPlan(items.slice(1), notes).add.length, "deleted here: nothing happens there");
ok(markOf({ meta: { v: 1, p: "/", n: "a" } as any }) === markOf({ meta: { n: "a", p: "/", v: 1, f: undefined } as any }), "the order of the details doesn't matter");

// Found again from what's in the copy
const docs = ["d3", "d1", "d2", "d4", "d5", "", "", "", ""];
const there: CopiedItem[] = [
  { id: 50, doc: "d3", item: items[0] }, { id: 51, doc: "d1", item: it(0, { p: "/Old" }) }, { id: 52, doc: "", item: mark("folder", "/Empty") },
  { id: 53, doc: "", item: { ...mark("vault"), meta: { v: 1, k: "vault", p: "/", w: "older" } as any } }, { id: 54, doc: "zzz", item: it(0) },
];
const m = matchCopies(items, docs, there);
ok(m["main:3"][0] === 50 && m["main:1"][0] === 51 && m["main:6"][0] === 52 && m["main:7"][0] === 53 && Object.keys(m).length === 4, "copies found by their file; folders and the vault by what they are");
const s = copyPlan(items, m);
ok(s.edit.map((e) => e.id).sort().join() === "51,53" && s.add.map((i) => i.id).join() === "2,4", "then only what's missing or different");
const twins = matchCopies([it(1, { p: "/A" }), it(2, { p: "/B" })], ["d", "d"], [{ id: 9, doc: "d", item: it(0, { p: "/B" }) }, { id: 8, doc: "d", item: it(0, { p: "/A" }) }]);
ok(twins["main:1"][0] === 8 && twins["main:2"][0] === 9, "the same file twice: each finds its own copy");
const big = Array.from({ length: 30000 }, (_, i) => it(i + 1));
const t = Date.now();
matchCopies(big, big.map((i) => `d${i.id}`), big.map((i) => ({ id: i.id, doc: `d${i.id}`, item: i })));
ok(Date.now() - t < 3000, `30,000 files in ${Date.now() - t} ms`);
process.exit(failed ? 1 : 0);
