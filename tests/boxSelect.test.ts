import { boxed, boxOf } from "../src/ui/desk/boxSelect";
let failed = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  console.log(g === w ? `ok   ${m}` : `FAIL ${m}\n  want ${w}\n  got  ${g}`);
  if (g !== w) failed++;
};
const cell = (x: number, y: number) => ({ left: x * 100, top: y * 100, right: x * 100 + 80, bottom: y * 100 + 80 });
const places = new Map([["a", cell(0, 0)], ["b", cell(1, 0)], ["c", cell(0, 1)], ["d", cell(1, 1)]]);
eq(boxOf(150, 90, 10, 20), { left: 10, top: 20, right: 150, bottom: 90 }, "dragging up and left gives the same box");
eq(boxed(boxOf(90, 10, 150, 150), places), ["b", "d"], "a column");
eq(boxed(boxOf(82, 82, 98, 98), places), [], "the gap between files selects nothing");
eq(boxed(boxOf(70, 70, 110, 110), places), ["a", "b", "c", "d"], "touching a corner is enough");
eq(boxed(boxOf(0, 0, 50, 50), places, ["d"]), ["d", "a"], "added to what was selected");
eq(boxed(boxOf(0, 0, 50, 50), places, ["a"]), ["a"], "never twice");
if (failed) process.exit(1);
