import { asLayout, badgeFor, chips, duplicateSize, greeting, statusLine, suggestions, toneFor, typeCounts, when } from "../src/core/homeData";
import { parseQuery } from "../src/core/search";

let failed = 0;
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "ok  " : "FAIL"} ${m}`);
  if (!c) failed++;
};

// Old layouts become Drive.
ok(asLayout("studio") === "drive" && asLayout("lightbox") === "drive" && asLayout(undefined) === "drive", "old and missing layouts become drive");
ok(asLayout("search") === "search" && asLayout("types") === "types", "new layouts stay");

const now = new Date(2026, 11, 17, 18, 0).getTime();
const f = (key: string, name: string, category: any, size = 100, date = now, extra: any = {}) => ({ key, name, category, size, date, folder: "/", fav: false, ...extra });
const files = [
  f("a", "Tax return 2025.pdf", "document", 2_000_000, now - 3_600_000, { tags: ["taxes"] }),
  f("b", "Budget 2026.xlsx", "document", 56_000, now - 86_400_000 - 1000),
  f("c", "Thesis.docx", "document"),
  f("d", "Beach.jpg", "photo", 3_000_000, now - 2 * 86_400_000),
  f("e", "Wedding.mp4", "video", 3_800_000_000, now - 40 * 86_400_000),
  f("g", "Song.mp3", "audio"),
  f("h", "assets.zip", "archive"),
  f("i", "app.apk", "other"),
  f("j", "Beach.jpg", "photo", 3_000_000, now - 2 * 86_400_000),
];

const c = typeCounts(files);
ok(c.pdfs === 1 && c.sheets === 1 && c.documents === 1 && c.images === 2 && c.videos === 1 && c.audio === 1 && c.archives === 1 && c.apps === 1, "counts by type, PDFs and sheets apart from documents");
ok(badgeFor(files[0]) === "PDF" && badgeFor(files[1]) === "XLSX" && badgeFor(f("x", "noext", "video")) === "VID", "badges");
ok(toneFor(files[0]) === "red" && toneFor(files[1]) === "green" && toneFor(files[2]) === "blue" && toneFor(files[7]) === "lime", "badge colours");

ok(when(now - 3_600_000, now) === "Today, 17:00", "today with time");
ok(when(now - 86_400_000, now) === "Yesterday", "yesterday");
ok(when(now - 3 * 86_400_000, now).length <= 4, "weekday this week");
ok(/Nov/.test(when(now - 40 * 86_400_000, now)), "date further back");

const s = suggestions(files, { e: { t: 60, d: 660, at: 5 }, zz: { t: 1, d: 2, at: 9 } }, ["b", "e", "gone"], 4, now);
ok(s[0].file.key === "e" && s[0].why === "Continue · 10 min left", "watching comes first, with time left");
ok(s[1].file.key === "b" && s[1].why === "Opened recently", "then opened, without repeats or missing files");
ok(s.length === 4 && s[2].file.key === "c" && s[2].why === "Added Today, 18:00", "then the newest");

ok(greeting(8) === "Good morning" && greeting(13) === "Good afternoon" && greeting(21) === "Good evening" && greeting(2) === "Good evening", "greeting");
ok(statusLine({ uploading: 3, unfinished: 0, backupsBehind: 0, offline: false }) === "Everything is backed up. 3 files are uploading.", "status: uploading");
ok(statusLine({ uploading: 0, unfinished: 1, backupsBehind: 1, offline: false }) === "1 backup needs a look. 1 upload didn't finish.", "status: problems");
ok(statusLine({ uploading: 0, unfinished: 0, backupsBehind: 0, offline: true }).startsWith("You're offline"), "status: offline");

const d = duplicateSize(files);
ok(d.count === 1 && d.size === 3_000_000, "duplicates: copies after the first");
const empty = duplicateSize([{ name: "a.txt", size: 0 }, { name: "a.txt", size: 0 }]);
ok(empty.count === 0 && empty.size === 0, "duplicates: empty files don't count");

// Every chip phrase must be understood by the search parser, and only useful ones show.
for (const q of ["pdf this month", "photos this week", "starred", "videos over 500mb", "documents this year", "#taxes"]) {
  const p = parseQuery(q, new Date(now));
  ok(p.words.length === 0, `"${q}" is read as filters only`);
}
const ch = chips(files as any, new Date(now));
const labels = ch.map((x) => x.label);
ok(labels.includes("PDFs from this month") && labels.includes("Tagged: taxes") && labels.includes("Large videos"), "chips that find files");
ok(!labels.includes("Starred"), "no chip that finds nothing");

if (failed) {
  console.log(`${failed} failed`);
  process.exit(1);
}
