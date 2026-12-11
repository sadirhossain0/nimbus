import { backupsLine, filesLine, telegramLine } from "../src/core/libraryHealth";
import type { Verdict } from "../src/core/backupHealth";

let failed = 0;
const ok = (c: boolean, m: string) => { console.log(`${c ? "ok  " : "FAIL"} ${m}`); if (!c) failed++; };
const NOW = Date.UTC(2026, 5, 1, 12);
const base = { demo: false, offline: false, syncing: false, error: "", lastSync: NOW - 5 * 60_000 };

ok(telegramLine({ ...base, demo: true }, NOW).title === "Demo library", "demo says so");
ok(telegramLine({ ...base, offline: true }, NOW).tone === "warn", "offline: a warning");
const err = telegramLine({ ...base, error: "Sync failed: FLOOD_WAIT_30" }, NOW);
ok(err.tone === "bad" && err.detail === "FLOOD_WAIT_30", "sync error: bad, with the reason (no 'Sync failed:' prefix)");
ok(telegramLine({ ...base, syncing: true }, NOW).detail === "Last checked 5 minutes ago.", "syncing: when it was last checked");
const good = telegramLine(base, NOW);
ok(good.tone === "ok" && good.detail === "File list checked 5 minutes ago.", "connected: when it was checked");
ok(telegramLine({ ...base, lastSync: 0 }, NOW).tone === "busy", "never synced yet: connecting");
ok(telegramLine({ ...base, offline: true, error: "x" }, NOW).tone === "warn", "offline wins over a sync error");

const v = (level: Verdict["level"], title: string, fix?: string): Verdict => ({ level, title, detail: `${title} detail`, fix });
ok(backupsLine([]) === null, "no backups: no line");
const one = backupsLine([{ name: "Camera backup", v: v("ok", "Up to date") }])!;
ok(one.tone === "ok" && one.title === "Camera backup is up to date", "one backup, fine");
ok(backupsLine([{ name: "A", v: v("ok", "Up to date") }, { name: "B", v: v("ok", "Up to date") }])!.title === "All 2 backups are up to date", "two backups, fine");
const stopped = backupsLine([{ name: "A", v: v("ok", "Up to date") }, { name: "Camera backup", v: v("stopped", "Backup has stopped", "Open Nimbus now and then.") }])!;
ok(stopped.tone === "bad" && stopped.title === "Camera backup: Backup has stopped" && stopped.detail === "Open Nimbus now and then.", "a stopped one is shown first, with what to do");
const two = backupsLine([{ name: "A", v: v("problem", "Backup can't run") }, { name: "B", v: v("stopped", "Backup has stopped") }])!;
ok(two.title === "A: Backup can't run (and 1 other)", "two in trouble: the first and a count");
ok(backupsLine([{ name: "A", v: v("paused", "Paused") }])!.tone === "warn", "paused: a warning");
ok(backupsLine([{ name: "A", v: v("busy", "Uploading 3 files") }, { name: "B", v: v("ok", "Up to date") }])!.tone === "busy", "uploading: busy");
ok(backupsLine([{ name: "A", v: v("busy", "Uploading") }, { name: "B", v: v("behind", "Waiting for Wi-Fi") }])!.tone === "warn", "behind beats busy");

ok(filesLine({ missing: 0, dupCount: 0, dupSize: "0 B" }).tone === "ok", "all whole: ok");
ok(filesLine({ missing: 0, dupCount: 3, dupSize: "12 MB" }).title === "3 duplicates using 12 MB", "duplicates: count and size");
const miss = filesLine({ missing: 1, dupCount: 2, dupSize: "4 MB" });
ok(miss.tone === "bad" && miss.title === "1 file is missing parts" && /2 duplicates \(4 MB\)/.test(miss.detail), "missing parts first; duplicates still mentioned");

if (failed) throw new Error(`${failed} libraryHealth check(s) failed`);
