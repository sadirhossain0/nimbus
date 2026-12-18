import { countLine, pickFreeable, type PhoneItem } from "../src/core/freeSpace";

let failed = 0;
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "ok  " : "FAIL"} ${m}`);
  if (!c) failed++;
};

const day = 86_400_000;
const now = Date.UTC(2026, 11, 18);
const item = (id: number, o: Partial<PhoneItem> = {}): PhoneItem => ({ id, video: false, name: `IMG_${id}.jpg`, size: 1000 * id, taken: now - 60 * day, dir: "DCIM/Camera/", ...o });
const items = [
  item(1),
  item(2, { video: true, name: "VID_2.mp4" }),
  item(3), // not recorded as uploaded
  item(4), // recorded, but no longer in Nimbus (deleted or trashed there)
  item(5, { taken: now - 5 * day }), // recent: kept
  item(6, { dir: "Pictures/Screenshots/" }), // camera backup doesn't look at it
];
const inNimbus = new Set([1, 2, 3, 5, 6]);
const rules = {
  done: new Set([1, 2, 4, 5, 6]),
  inCloud: (m: PhoneItem) => inNimbus.has(m.id),
  wanted: (m: PhoneItem) => m.dir.startsWith("DCIM/"),
  keepAfter: now - 30 * day,
};
const r = pickFreeable(items, rules);
ok(r.items.map((m) => m.id).join(",") === "1,2", "only items both recorded as uploaded and still in Nimbus, older than 30 days");
ok(r.bytes === 3000, "bytes add up");
ok(r.photos === 1 && r.videos === 1, "photos and videos counted apart");
ok(pickFreeable(items, { ...rules, keepAfter: 0 }).items.map((m) => m.id).join(",") === "1,2,5", "keeping nothing back includes recent ones");
ok(pickFreeable(items, { ...rules, done: new Set() }).items.length === 0, "nothing recorded: nothing to free");
ok(pickFreeable(items, { ...rules, inCloud: () => false }).items.length === 0, "nothing in Nimbus: nothing to free");
ok(countLine(120, 4) === "120 photos and 4 videos", "count line, both");
ok(countLine(1, 0) === "1 photo", "count line, one photo");
ok(countLine(0, 3) === "3 videos", "count line, videos only");

if (failed) {
  console.log(`${failed} failed`);
  process.exit(1);
}
console.log("all passed");
