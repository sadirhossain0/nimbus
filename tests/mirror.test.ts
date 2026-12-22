import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, renameSync, symlinkSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plan, safeName, sameTime, type CopyIndex, type OnDisk } from "../src/core/mirrorPlan";
import type { CloudFile } from "../src/core/types";

let failed = 0;
const eq = (a: unknown, b: unknown, m: string) => {
  const good = JSON.stringify(a) === JSON.stringify(b);
  console.log(`${good ? "ok  " : "FAIL"} ${m}${good ? "" : `\n     got  ${JSON.stringify(a)}\n     want ${JSON.stringify(b)}`}`);
  if (!good) failed++;
};
const T = 1_700_000_000_000;
const f = (key: string, path: string, more: Partial<CloudFile> = {}) => {
  const i = path.lastIndexOf("/");
  return { key, src: "main", name: path.slice(i + 1), folder: path.slice(0, i) || "/", size: 10, date: T, missing: [], tags: [], parts: [], fav: false, ...more } as unknown as CloudFile;
};
const at = (rel: string, size = 10, t = T): OnDisk => [rel, size, t];
const show = (files: CloudFile[], index: CopyIndex = {}, disk: OnDisk[] = [], versions: CloudFile[] = []) => {
  const p = plan(files, versions, index, disk);
  return { copy: p.copy.map((c) => (c.replace ? `${c.rel} over ${c.replace.key}` : c.rel)), move: p.move.map((m) => `${m.from} > ${m.to}`), adopt: Object.keys(p.adopt), done: p.done };
};
const nothing = { copy: [], move: [], adopt: [], done: 0 };

eq(show([f("1", "/Docs/a.txt"), f("2", "/b.txt"), f("3", "/c.txt", { trashed: 1 }), f("4", "/d.txt", { vault: true }), f("5", "/e.txt", { missing: [1] })]), { ...nothing, copy: ["Docs/a.txt", "b.txt"] }, "files in their folders; not the trash, vault or broken ones");
eq(show([f("1", "/a.txt"), f("2", "/A.TXT", { date: T + 1 }), f("3", "/a.txt", { date: T + 2 })]).copy, ["a.txt", "A (2).TXT", "a (3).txt"], "same names get a number");
eq(show([f("1", "/a.txt")], { 1: ["a.txt", 10, T] }, [at("a.txt")]), { ...nothing, done: 1 }, "already copied");
eq(show([f("1", "/a.txt")], { 1: ["a.txt", 10, T] }, []).copy, ["a.txt"], "deleted from the copy by hand: copied again");
eq(show([f("1", "/a.txt")], { 1: ["a.txt", 10, T] }, [at("a.txt", 12, T + 9e6)]).copy, ["a (2).txt"], "changed in the copy: left alone, the file goes next to it");
eq(show([f("1", "/a.txt")], {}, [at("a.txt")]), { ...nothing, adopt: ["1"], done: 1 }, "an earlier copy without its notes is recognised");
eq(show([f("1", "/a.txt")], {}, [at("a.txt", 99)]).copy, ["a (2).txt"], "someone else's file isn't touched");
eq(show([f("1", "/New/b.txt")], { 1: ["Old/a.txt", 10, T] }, [at("Old/a.txt")]), { ...nothing, move: ["Old/a.txt > New/b.txt"] }, "renamed and moved in Nimbus");
eq(show([f("1", "/A.txt")], { 1: ["a.txt", 10, T] }, [at("a.txt")]).move.length + show([f("1", "/A.txt")], { 1: ["a.txt", 10, T] }, [at("a.txt")]).copy.length, 1, "only the capitals changed: one move");
eq(show([f("2", "/a.txt", { lineage: "L", size: 20 })], { 1: ["a.txt", 10, T] }, [at("a.txt")], [f("1", "/a.txt", { lineage: "L", old: 5 })]).copy, ["a.txt over 1"], "a new version takes the old one's place");
eq(show([f("2", "/a.txt", { lineage: "L", size: 20 })], { 1: ["a.txt", 10, T] }, [at("a.txt", 11)], [f("1", "/a.txt", { lineage: "L", old: 5 })]).copy, ["a (2).txt"], "…but not over a copy you changed");
eq(show([f("2", "/a.txt", { size: 20 })], { 1: ["a.txt", 10, T] }, [at("a.txt")]).copy, ["a (2).txt"], "trashed, and another file took its name: both stay");
eq(show([f("1", "/x.txt"), f("2", "/x.txt", { date: T + 1 })], { 2: ["x (2).txt", 10, T] }, [at("x (2).txt")]), { ...nothing, copy: ["x.txt"], done: 1 }, "a numbered one keeps its number");
eq(show([f("1", "/y.txt"), f("2", "/x.txt")], { 1: ["x.txt", 10, T], 2: ["y.txt", 10, T] }, [at("x.txt"), at("y.txt")]).copy, [], "two that swapped names: moved, not copied again");
eq(show([f("1", "/music"), f("2", "/music/a.mp3")]).copy, ["music (2)", "music/a.mp3"], "a file named like a folder");
eq([safeName('a:b?"c'), safeName("con.txt"), safeName("x. "), safeName(".."), safeName(".nimbus-copy"), new TextEncoder().encode(safeName("é".repeat(300) + ".jpg")).length <= 200], ["a_b__c", "_con.txt", "x", "_", "_.nimbus-copy", true], "names every system accepts");
eq([sameTime(T, T + 2000), sameTime(T, T + 3_600_000 - 1000), sameTime(T, T + 60_000)], [true, true, false], "times: 2-second steps and summer time");

// The disk side, for real.
const { createMirror, inCopy } = createRequire(join(process.cwd(), "desktop/x.js"))("./mirror.js");
const base = mkdtempSync(join(tmpdir(), "nimbus-copy-"));
const fails = async (p: Promise<unknown>) => p.then(() => "no error", (e: any) => e.kind || "error");
const put = async (m: any, key: string, rel: string, text: string, replace?: [number, number]) => {
  const from = await m.begin(key, text.length);
  await m.write(key, from, Buffer.from(text.slice(from)));
  return m.finish(key, rel, T, replace);
};
try {
  const conf = join(base, "conf.json"), drive = join(base, "drive");
  mkdirSync(drive);
  const m = createMirror(conf);
  eq([await m.get(), await fails(m.load())], [null, "off"], "nothing chosen yet");
  const p = await m.picked(drive);
  await m.start("me");
  const root = p.dir;
  const t = await put(m, "k1", "Docs/a.txt", "hello");
  eq([readFileSync(join(root, "Docs/a.txt"), "utf8"), t], ["hello", T], "written, with its date");
  await m.save({ k1: ["Docs/a.txt", 5, T] });
  const l = await m.load();
  eq([l.account, l.index, l.disk], ["me", { k1: ["Docs/a.txt", 5, T] }, [["Docs/a.txt", 5, T]]], "read back, without its own notes");
  eq([await fails(put(m, "k2", "Docs/a.txt", "other")), readFileSync(join(root, "Docs/a.txt"), "utf8")], ["error", "hello"], "never over a file unless told to");
  await put(m, "k3", "Docs/a.txt", "newer", [5, T]);
  eq(await fails(put(m, "k9", "Docs/a.txt", "newest", [5, T + 5000])), "error", "…unless you changed the copy in the meantime");
  eq(readFileSync(join(root, "Docs/a.txt"), "utf8"), "newer", "…a new version is");
  await m.begin("k4", 9);
  await m.write("k4", 0, Buffer.from("half"));
  eq([await fails(m.finish("k4", "b.txt", T)), existsSync(join(root, "b.txt"))], ["error", false], "half a file never shows up");
  await m.move("Docs/a.txt", "Else/b.txt");
  eq([existsSync(join(root, "Docs")), readFileSync(join(root, "Else/b.txt"), "utf8")], [false, "newer"], "moved, and the empty folder is gone");
  writeFileSync(join(root, "one.txt"), "1");
  writeFileSync(join(root, "ONE.txt"), "2");
  if (readFileSync(join(root, "one.txt"), "utf8") === "1") eq([await fails(m.move("one.txt", "ONE.txt")), readFileSync(join(root, "ONE.txt"), "utf8")], ["error", "2"], "capitals changed, but another file has that name: kept");
  rmSync(join(root, "one.txt"));
  rmSync(join(root, "ONE.txt"), { force: true });
  symlinkSync(base, join(root, "link"));
  eq([await fails(put(m, "k5", "../out.txt", "x")), await fails(put(m, "k6", "link/out.txt", "x")), await fails(put(m, "k7", ".nimbus-copy/about.json", "x", [1, 1])), existsSync(join(base, "out.txt"))], ["error", "error", "error", false], "never outside the folder");
  eq([inCopy(join(root, "Else")), inCopy(drive)], [true, false], "folder backup can tell the copy");
  eq(await createMirror(conf).get(), { dir: root, paused: false }, "remembered");
  renameSync(drive, join(base, "unplugged"));
  eq([await fails(m.load()), await fails(m.begin("k8", 1)), existsSync(drive)], ["away", "away", false], "drive unplugged: nothing is written in its place");
  mkdirSync(root, { recursive: true });
  eq(await fails(m.load()), "away", "another drive in its place isn't used");
  rmSync(drive, { recursive: true });
  renameSync(join(base, "unplugged"), drive);
  eq((await m.load()).disk.length, 2, "plugged in again");
  await m.picked(root);
  eq(await fails(m.start("someone else")), "other", "not mixed with another account's copy");
  await m.stop();
  eq([await m.get(), existsSync(join(root, "Else/b.txt"))], [null, true], "stopped: the files stay");
} finally {
  rmSync(base, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
