import { FinishWatch, Job, Pace, finishedText, fmtLeft, fraction, summarize, worthNotifying, worthNotifyingAll } from "../src/core/activity";

let failed = 0;
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "ok  " : "FAIL"} ${m}`);
  if (!c) failed++;
};
const job = (o: Partial<Job>): Job => ({ id: "a", label: "Uploading a.mp4", doneLabel: "a.mp4 uploaded", done: 0, total: 100, startedAt: 0, unit: "bytes", ...o });

// Time left: nothing until there's enough to go on, then steady.
const p = new Pace();
for (let t = 0; t <= 2000; t += 1000) p.add(t, t / 10);
ok(p.secondsLeft({ done: 200, total: 1000 }, 2000) === null, "no estimate in the first seconds");
for (let t = 3000; t <= 8000; t += 1000) p.add(t, t / 10);
const s = p.secondsLeft({ done: 800, total: 20_800 }, 8000);
ok(s !== null && Math.abs(s - 200) < 1, `steady 100/s, 200 left: 200 s (got ${s})`);
p.add(9000, 900); // one fast second barely moves it
const s2 = p.secondsLeft({ done: 900, total: 20_900 }, 9000)!;
ok(Math.abs(p.perSecond() - 100) < 1 && s2 > 190 && s2 < 210, "smoothed rate");
p.add(10000, 0); // restarted from zero
ok(p.secondsLeft({ done: 0, total: 1000 }, 10000) === null, "restart forgets the old pace");
ok(new Pace().secondsLeft({ done: 1, total: undefined }, 99999) === null, "unknown total: no estimate");

ok(fmtLeft(null) === "", "no estimate: nothing shown");
ok(fmtLeft(20) === "less than a minute left", "seconds");
ok(fmtLeft(70) === "about a minute left", "a minute");
ok(fmtLeft(600) === "about 10 min left", "minutes");
ok(fmtLeft(5400) === "about 1.5 h left", "hours");
ok(fmtLeft(7200) === "about 2 h left", "whole hours");

ok(fraction([job({ done: 50 }), job({ id: "b", done: 0, total: 300 })]) === 0.125, "bytes add up");
ok(fraction([job({ done: 50 }), job({ id: "b", total: undefined })]) === null, "one unknown total: unknown");
ok(fraction([job({ done: 50 }), job({ id: "b", unit: "items", done: 1, total: 2 })]) === 0.5, "mixed units: average of fractions");

ok(summarize([], 0) === null, "nothing running: no line");
ok(summarize([job({ done: 40 })], 0, () => 120)!.text === "Uploading a.mp4 · 40% · about 2 min left", "one job");
ok(summarize([job({ done: 40 }), job({ id: "b", done: 10 })], 0, () => null)!.text === "2 jobs · 25%", "two jobs, no estimate yet");
ok(summarize([job({ done: 40 }), job({ id: "b", done: 10 })], 0, (j) => (j.id === "a" ? 60 : 600))!.text.endsWith("about 10 min left"), "slowest job sets the time left");
const w = summarize([job({ waitUntil: 65_000 })], 1000)!;
ok(w.waitSeconds === 64 && w.text === "Uploading a.mp4", "waiting for Telegram: countdown instead of a time left");
ok(summarize([job({ waitUntil: 65_000 }), job({ id: "b" })], 1000)!.waitSeconds === undefined, "one still moving: no countdown");
ok(summarize([job({ paused: true })], 0)!.text === "Uploading a.mp4 · 0% · paused", "paused");

ok(!worthNotifying({ startedAt: 0 }, 10_000, false), "short job on screen: no notification");
ok(worthNotifying({ startedAt: 0 }, 10_000, true), "app hidden: notify");
ok(worthNotifying({ startedAt: 0 }, 31_000, false), "long job: notify");

const fw = new FinishWatch();
const a = job({}), b = job({ id: "b", doneLabel: "b.mp4 uploaded" });
ok(fw.update([a, b], () => "running").length === 0, "first look: nothing finished");
const ended = fw.update([b], (id) => (id === "a" ? "done" : "running"));
ok(ended.length === 1 && ended[0].id === "a", "a left the list as done");
ok(fw.update([], () => "stopped").length === 0, "stopped or failed: not reported");
ok(finishedText([a]) === "a.mp4 uploaded" && finishedText([a, b]) === "2 jobs finished", "finished text");

// A batch of uploads is announced once, when the last one is done.
const up = (id: string, startedAt = 0): Job => job({ id, startedAt, doneLabel: `${id} uploaded`, batch: "upload", batchLabel: (n) => `${n} files uploaded` });
const bw = new FinishWatch();
bw.update([up("p1"), up("p2"), up("p3")], () => "running");
ok(bw.update([up("p2"), up("p3")], () => "done").length === 0, "first of a batch done: held");
ok(bw.update([up("p3")], () => "done").length === 0, "second done: still held");
const all = bw.update([], () => "done");
ok(all.length === 3 && finishedText(all) === "3 files uploaded", "last done: one notice for the batch");
const bw2 = new FinishWatch();
bw2.update([up("q1"), up("q2")], () => "running");
const mixed = bw2.update([], (id) => (id === "q1" ? "done" : "failed"));
ok(mixed.length === 1 && finishedText(mixed) === "q1 uploaded", "one failed: only the finished one is told");
ok(worthNotifyingAll([up("a", 0), up("b", 50_000)], 55_000, false), "batch counts from its first start");
ok(!worthNotifyingAll([], 99_000, true), "nothing finished: nothing to tell");

if (failed) process.exit(1);
