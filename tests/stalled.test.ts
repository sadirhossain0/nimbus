import { STALL_MS, stalledFor, untilAborted } from "../src/core/transfers";

let failed = 0;
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "ok  " : "FAIL"} ${m}`);
  if (!c) failed++;
};
const now = 1_000_000;
ok(stalledFor({ status: "running", started: now - 5000, moved: now - 1000 }, now) === 0, "moving: not stalled");
ok(stalledFor({ status: "running", started: now - 60_000, moved: now - STALL_MS }, now) === STALL_MS, "no bytes for 30 s: stalled");
ok(stalledFor({ status: "running", started: now - 45_000 }, now) === 45_000, "never moved: counts from the start");
ok(stalledFor({ status: "paused", started: now - 600_000, moved: now - 600_000 }, now) === 0, "paused is not stalled");
ok(stalledFor({ status: "queued", started: now - 600_000 }, now) === 0, "waiting in line is not stalled");

(async () => {
  // A request that never answers: pausing must still end the wait (that's what Restart relies on).
  const ctl = new AbortController();
  const hung = new Promise<void>(() => {});
  const waiting = untilAborted(hung, ctl.signal).then(() => "finished", (e) => String(e.message));
  setTimeout(() => ctl.abort("pause"), 10);
  ok((await waiting) === "aborted", "a hung upload part stops waiting once paused");
  ok((await untilAborted(Promise.resolve(7), new AbortController().signal)) === 7, "…and a normal one passes its result through");

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
})();
