import { STALL_MS, stalledFor } from "../src/core/transfers";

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

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
