// Settings backups with an extra part of an app's own (Nimbus TV's watch time).
const kept = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
(globalThis as any).addEventListener = () => {};
(globalThis as any).document = { addEventListener: () => {} };
(globalThis as any).window = globalThis;
(globalThis as any).indexedDB = { open: () => ({}) };
const { applyPrefs, backupToTelegram, collectPrefs, differences, registerBackupPart } = await import("../src/core/prefsBackup");
const { useLibrary } = await import("../src/core/library");

let failed = 0;
const ok = (c: boolean, m: string) => { console.log(`${c ? "ok  " : "FAIL"} ${m}`); if (!c) failed++; };

let sent: any;
useLibrary.setState({ offline: false, items: [], backend: { addMarker: async (meta: any) => { sent = JSON.parse(JSON.stringify(meta)); return { src: "main", id: 1, date: 1, name: "", size: 0, mime: "", hasThumb: false, folderMarker: true, meta }; }, remove: async () => {} } as any });

let room = 0;
let restored = "";
const part = { collect: (r: number) => { room = r; return "x".repeat(r - 2); }, changes: (v: string) => v !== restored, restore: (v: string) => void (restored = v) };
registerBackupPart("extra", part);
await backupToTelegram();
ok(room > 1500 && JSON.stringify(sent).length === 3900, `fills exactly what's free (${room})`);
const pf = sent.pf;
ok(differences(pf) === 1, "counted as one change");
applyPrefs(pf);
ok(restored === pf.l.extra && differences(pf) === 0, "restored, whole");
ok(!("extra" in collectPrefs().l), "not among the settings");

registerBackupPart("extra", { ...part, collect: () => '"'.repeat(3000) });
await backupToTelegram();
ok(!sent.pf.l.extra && !!sent.pf.s.theme, "too long for the room: the settings are backed up without it");
registerBackupPart("extra", { ...part, collect: () => { throw new Error("no"); } });
await backupToTelegram();
ok(!!sent.pf.s.theme, "it fails: the settings are backed up");
kept.set("nimbus-rate", "9".repeat(5000));
ok(/too long/.test(await backupToTelegram().then(() => "", (e) => e.message)), "settings too long by themselves: still said");
process.exit(failed ? 1 : 0);
