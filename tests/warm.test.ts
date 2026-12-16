// Fetching ahead of a play: small runs, cancellable, budgeted, quiet after Telegram struggles.
// Plus the network rule for when that's allowed. Run with: npm test
import { CHUNK, MiB } from "../src/config";
import { clearChunkCache, isWarm, readRange, resetWarm, setReaderBackend, warm } from "../src/core/reader";
import { canPreload, isMetered } from "../src/core/network";
import type { CloudFile, RawItem } from "../src/core/types";

let failed = 0;
const ok = (c: unknown, m: string) => {
  if (c) console.log("ok  ", m);
  else { failed++; console.log("FAIL", m); }
};

// A clock the tests can move (the back-off is minutes long).
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;

// ---- a pretend Telegram that logs every request ----------------------------------------------
let calls: { id: number; first: number; count: number }[] = [];
let fail: string | null = null;
let slow = 0;
let onCall: (() => void) | null = null;
setReaderBackend({
  async readChunks(item: RawItem, first: number, count: number) {
    calls.push({ id: item.id, first, count });
    onCall?.();
    if (fail) throw new Error(fail);
    skew += slow;
    const out: Uint8Array[] = [];
    for (let i = first; i < first + count && i * CHUNK < item.size; i++) out.push(new Uint8Array(Math.min(CHUNK, item.size - i * CHUNK)).fill(i % 251));
    return out;
  },
} as any);

let nextId = 1;
function file(chunks: number[], vault = false): CloudFile {
  const parts = chunks.map((n) => ({ src: "main", id: nextId++, size: n * CHUNK, meta: {} }) as unknown as RawItem);
  return { parts, size: parts.reduce((s, p) => s + p.size, 0), missing: [], vault, partCount: parts.length } as unknown as CloudFile;
}
const fresh = () => { clearChunkCache(); resetWarm(); calls = []; fail = null; slow = 0; onCall = null; };

(async () => {
  // Head and tail of one 20-chunk file.
  fresh();
  const f = file([20]);
  const done = await warm(f, [[0, 3 * CHUNK], [f.size - CHUNK, f.size]]);
  ok(done, "warm covers the head and the tail");
  ok(calls.every((c) => c.count <= 2), `never more than two chunks per request (${JSON.stringify(calls)})`);
  ok(calls.map((c) => c.first).join() === "0,2,19", "in the order asked: head first, then the tail");
  ok(isWarm(f, 0, 3 * CHUNK) && isWarm(f, f.size - 100, f.size) && !isWarm(f, 5 * CHUNK, 6 * CHUNK), "isWarm tells what's on hand");
  calls = [];
  await readRange(f, 0, 3 * CHUNK);
  await readRange(f, f.size - 1000, f.size);
  ok(calls.length === 0, "the play that follows reads nothing from Telegram");
  calls = [];
  ok(await warm(f, [[0, 3 * CHUNK]]) && calls.length === 0, "warming again costs nothing");

  // Ranges inside a chunk are rounded out to whole chunks.
  fresh();
  const g = file([20]);
  await warm(g, [[CHUNK + 10, CHUNK + 20]]);
  ok(calls.length === 1 && calls[0].first === 1 && calls[0].count === 1, "a small range fetches just its chunk");

  // Cancelling stops between requests.
  fresh();
  const h = file([20]);
  const ac = new AbortController();
  onCall = () => ac.abort();
  ok(!(await warm(h, [[0, 10 * CHUNK]], { signal: ac.signal })), "cancelled → false");
  ok(calls.length === 1, "stops after the request in flight");

  // Budget per call.
  fresh();
  ok(!(await warm(file([20]), [[0, 8 * CHUNK]], { budget: 3 * CHUNK })), "over budget → false");
  ok(calls.reduce((s, c) => s + c.count, 0) === 2, "fetched only what the budget allowed");

  // Rolling budget per minute: guesses stop at 24 chunks, leaving the rest for what was picked.
  fresh();
  const a1 = await warm(file([40]), [[0, 16 * MiB]]);
  const got = calls.reduce((s, c) => s + c.count, 0);
  ok(!a1 && got === 24, `background: one minute's worth is 24 chunks (${got})`);
  calls = [];
  ok(!(await warm(file([20]), [[0, CHUNK]])) && calls.length === 0, "no more guesses this minute");
  const picked = await warm(file([40]), [[0, 12 * CHUNK]], { urgent: true });
  ok(picked && calls.reduce((s, c) => s + c.count, 0) === 12, "a picked title still gets its 12 chunks");
  calls = [];
  ok(!(await warm(file([40]), [[0, 14 * CHUNK]], { urgent: true })) && calls.reduce((s, c) => s + c.count, 0) === 12, "and picked titles stop at 48 in all");
  skew += 61_000;
  ok(await warm(file([20]), [[0, CHUNK]]), "allowed again a minute later");

  // Telegram says wait: stay quiet for at least the back-off (and longer if asked).
  fresh();
  fail = "A wait of 600 seconds is required (caused by upload.GetFile) FLOOD_WAIT_600";
  ok(!(await warm(file([20]), [[0, 4 * CHUNK]])), "flood → false");
  fail = null;
  calls = [];
  ok(!(await warm(file([20]), [[0, CHUNK]])) && calls.length === 0, "quiet right after");
  skew += 6 * 60_000;
  ok(!(await warm(file([20]), [[0, CHUNK]])) && calls.length === 0, "still quiet after 6 minutes (Telegram asked for 10)");
  skew += 5 * 60_000;
  ok(await warm(file([20]), [[0, CHUNK]]), "back after Telegram's wait");

  // A slow request backs off too.
  fresh();
  slow = 9000;
  ok(!(await warm(file([20]), [[0, 6 * CHUNK]])), "slow → false");
  ok(calls.length === 1, "stopped after the slow request");
  slow = 0;
  calls = [];
  ok(!(await warm(file([20]), [[0, CHUNK]])) && calls.length === 0, "quiet after a slow request");

  // Split files: the tail is read from the last part.
  fresh();
  const split = file([6, 6, 3]);
  await warm(split, [[0, CHUNK], [split.size - CHUNK, split.size]]);
  ok(calls.length === 2 && calls[0].id === split.parts[0].id && calls[1].id === split.parts[2].id && calls[1].first === 2, "split file: head from part 1, tail from part 3");

  // Never for private files.
  fresh();
  ok(!(await warm(file([20], true), [[0, CHUNK]])) && calls.length === 0, "vault file → nothing fetched");

  // ---- network rule -------------------------------------------------------------------------
  const cases: [Parameters<typeof canPreload>[0], boolean][] = [
    [{ type: "wifi" }, true],
    [{ type: "ethernet" }, true],
    [{ type: "cellular" }, false],
    [{ type: "wifi", saveData: true }, false],
    [{ unmetered: true }, true],
    [{ unmetered: false, type: "wifi" }, false],
    [{ unmetered: true, phone: true }, true],
    [{}, true], // a computer or TV that doesn't say
    [{ phone: true }, false], // a phone that doesn't say
    [{ type: "unknown", phone: true }, false],
    [{ type: "none" }, false],
  ];
  for (const [n, want] of cases) ok(canPreload(n) === want, `canPreload(${JSON.stringify(n)}) = ${want}`);
  ok(isMetered({ type: "cellular" }) && isMetered({ saveData: true }) && isMetered({ unmetered: false }) && !isMetered({}) && !isMetered({ type: "wifi" }), "isMetered");

  Date.now = realNow;
  console.log(failed ? `\n${failed} failed` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
