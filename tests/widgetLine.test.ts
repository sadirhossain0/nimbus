import { widgetLine, type WidgetBackup } from "../src/core/widgetLine";

let failed = 0;
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "ok  " : "FAIL"} ${m}`);
  if (!c) failed++;
};
const now = new Date(2026, 11, 11, 15, 0).getTime();
const v = (level: any, title = "x") => ({ level, title, detail: "" });
const cam = (level: any, title?: string, lastOk?: number): WidgetBackup => ({ name: "Camera", camera: true, v: v(level, title), lastOk });
const dir = (level: any, title?: string, lastOk?: number): WidgetBackup => ({ name: "Documents", camera: false, v: v(level, title), lastOk });

ok(widgetLine([], 0, now) === "", "nothing at all: empty (the widget keeps its default line)");
ok(widgetLine([], 1234, now) === `${(1234).toLocaleString()} files on Telegram`, "no backups: how many files");
ok(widgetLine([], 1, now) === "1 file on Telegram", "…one file");
ok(widgetLine([cam("ok", "Up to date", now - 3600_000)], 9, now).startsWith("Backed up today"), "up to date: a clock time today, not “an hour ago”");
ok(widgetLine([cam("ok", "Up to date", now - 26 * 3600_000)], 9, now).startsWith("Backed up yesterday"), "…yesterday");
ok(/^Backed up \S/.test(widgetLine([cam("ok", "Up to date", now - 5 * 86_400_000)], 9, now)) && !/today|yesterday/.test(widgetLine([cam("ok", "Up to date", now - 5 * 86_400_000)], 9, now)), "…older: a date");
ok(widgetLine([cam("ok", "Up to date", now - 86_400_000 * 3), dir("ok", "Up to date", now - 60_000)], 0, now).includes("today"), "two backups: the latest one counts");
ok(widgetLine([cam("ok", "Up to date", now), dir("stopped", "Backup has stopped")], 0, now) === "Documents: Backup has stopped", "a stopped backup wins");
ok(widgetLine([cam("problem", "Backup can't run")], 0, now) === "Camera backup: Backup can't run", "a problem names the camera backup");
ok(widgetLine([cam("busy", "Uploading 12 files")], 0, now) === "Camera backup: Uploading 12 files", "busy says what it's doing");
ok(widgetLine([cam("waiting", "Waiting")], 0, now) === "Backup hasn't finished yet", "never finished");

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
