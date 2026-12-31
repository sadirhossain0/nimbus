/**
 * Opens the built app (dist/) in demo mode and walks through its screens at each size, in the
 * situations that tend to break: an empty library, a huge one, no internet, a failed sync and an
 * ended sign-in. Fails on a page error, a blank screen, a page wider than the window, a spinner
 * that never stops, or a missing notice. Screenshots go to screens/.
 *
 * Usage: npm run build && node scripts/check-screens.mjs [phone] [offline]   (needs playwright;
 * with names, only those sizes or situations)
 */
import { createReadStream, existsSync, mkdirSync, statSync } from "fs";
import { createServer } from "http";
import { extname, join, normalize } from "path";
import { chromium } from "playwright";

// ---- This app ------------------------------------------------------------------------------
const NS = "nimbus";
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const COMPUTER = ["home", "chats", "spaces", "recent", "starred", "files", "photos", "videos", "people", "music", "documents", "offline", "transfers", "trash", "settings"];
const SIZES = {
  phone: { ctx: PHONE, screens: ["home", "files", "media", "transfers", "settings"] },
  computer: { ctx: { viewport: { width: 1440, height: 900 } }, screens: COMPUTER },
  // Half of a small laptop's screen.
  half: { ctx: { viewport: { width: 640, height: 800 } }, screens: COMPUTER },
};
/** Where a huge library must show its files. */
const FULL = { screen: "files", things: "[data-testid=file-card], [data-testid=file-row], [data-testid=folder-card], [data-testid=folder-row]" };
/** 5,000 files in 50 folders. */
const seed = () => {
  const kinds = [["jpg", "image/jpeg"], ["mp4", "video/mp4"], ["mp3", "audio/mpeg"], ["pdf", "application/pdf"], ["txt", "text/plain"]];
  return Array.from({ length: 5000 }, (_, i) => {
    const [ext, mime] = kinds[i % kinds.length];
    const name = `File ${i} with quite a long name to see how it fits.${ext}`;
    return { src: "main", id: i + 1, date: Date.now() - i * 3.6e6, name, size: 1000 + i, mime, caption: `${name}\nnimbus:` + JSON.stringify({ v: 1, p: i % 10 ? `/Folder ${i % 50}` : "/" }), hasThumb: false };
  });
};
const SITUATIONS = {
  empty: {},
  huge: { seed: true },
  offline: { offline: true },
  "sync-failed": { flag: "demo-list-fail", expect: { screen: "files", text: "Try again" } },
  "signed-out": { flag: "demo-signed-out", expect: { screen: "files", text: "Sign in again" } },
};

// ---- The walk ------------------------------------------------------------------------------
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".wasm": "application/wasm", ".webmanifest": "application/manifest+json" };
const server = createServer((q, r) => {
  let p = normalize(join("dist", decodeURIComponent(q.url.split("?")[0])));
  if (!p.startsWith("dist") || !existsSync(p) || statSync(p).isDirectory()) p = join("dist", "index.html");
  r.writeHead(200, { "content-type": TYPES[extname(p)] || "application/octet-stream" });
  createReadStream(p).pipe(r);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const url = `http://localhost:${server.address().port}/`;
mkdirSync("screens", { recursive: true });

/** Presses the visible button for a screen (on a phone it may be under More). */
async function open(page, screen) {
  const press = () => page.evaluate((id) => {
    const e = [...document.querySelectorAll(`[data-testid="${id}"]`)].find((x) => x.getClientRects().length);
    e?.click();
    return !!e;
  }, `nav-${screen}`);
  if (await press()) return true;
  await page.evaluate(() => [...document.querySelectorAll("[data-testid=nav-more]")].find((x) => x.getClientRects().length)?.click());
  await page.waitForTimeout(400);
  return press();
}

/** What's wrong with the screen right now (nothing: it's fine). */
const look = (page, want) => page.evaluate(({ width, text, things, screen }) => {
  const seen = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  // Against the real screen: a phone browser zooms out to fit a page that's too wide.
  const wide = Math.max(document.documentElement.scrollWidth, innerWidth) - width;
  const spin = [...document.querySelectorAll(".MuiCircularProgress-indeterminate")].filter((e) => { const r = e.getBoundingClientRect(); return seen(e) && r.top < innerHeight && r.bottom > 0; }).length;
  return [
    document.body.innerText.trim().length < 20 && "blank screen",
    wide > 1 && `${wide}px wider than the window`,
    [...document.querySelectorAll("[data-testid=chats], [data-testid=spaces]")].some((e) => seen(e) && e.dataset.testid !== screen) && "hidden behind the page opened before it",
    spin && "a spinner that doesn't stop",
    text && !document.body.innerText.includes(text) && `"${text}" isn't shown`,
    things && ![...document.querySelectorAll(things)].some(seen) && "no files or titles shown",
  ].filter(Boolean);
}, want);

async function walk(browser, size, name) {
  const sit = SITUATIONS[name], problems = [];
  const ctx = await browser.newContext(SIZES[size].ctx);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  try {
    await page.goto(url);
    await page.getByTestId("demo-button").click({ timeout: 30000 });
    await page.getByTestId("demo-button").waitFor({ state: "detached", timeout: 30000 });
    await page.waitForTimeout(1000);
    if (sit.seed) {
      await page.evaluate(async ({ ns, recs }) => {
        const db = await new Promise((ok, no) => { const r = indexedDB.open(`${ns}-demo`); r.onsuccess = () => ok(r.result); r.onerror = no; });
        await new Promise((ok, no) => {
          const tx = db.transaction("data", "readwrite");
          tx.objectStore("data").put(recs, "records");
          tx.objectStore("data").put(recs.length + 1, "seq");
          tx.oncomplete = ok;
          tx.onerror = no;
        });
      }, { ns: NS, recs: seed() });
    }
    if (sit.flag) await page.evaluate((k) => localStorage.setItem(k, "1"), `${NS}-${sit.flag}`);
    if (sit.seed || sit.flag) await page.goto(url);
    if (sit.offline) await ctx.setOffline(true);
    await page.waitForFunction(() => [...document.querySelectorAll("[data-testid=nav-home]")].some((e) => e.getClientRects().length), null, { timeout: 30000 });
    for (const screen of SIZES[size].screens) {
      if (!(await open(page, screen))) { problems.push(`${screen}: no button for it`); continue; }
      const want = { screen, width: SIZES[size].ctx.viewport.width, text: sit.expect?.screen === screen ? sit.expect.text : "", things: sit.seed && FULL.screen === screen ? FULL.things : "" };
      // Give it time to settle: a slow computer isn't a bug, a screen that never comes right is.
      let bad = [];
      for (let left = 20; left; left--) {
        await page.waitForTimeout(400);
        bad = await look(page, want);
        if (!bad.length) break;
      }
      problems.push(...bad.map((b) => `${screen}: ${b}`));
      await page.screenshot({ path: `screens/${size}-${name}-${screen}.png` });
    }
  } catch (e) {
    problems.push(`stopped: ${e.message.split("\n")[0]}`);
    await page.screenshot({ path: `screens/${size}-${name}-stopped.png` }).catch(() => {});
  }
  await ctx.close();
  return { where: `${size}, ${name}`, problems: [...new Set(problems)] };
}

const browser = await chromium.launch();
const only = process.argv.slice(2);
const pick = (all) => { const some = Object.keys(all).filter((k) => only.includes(k)); return some.length ? some : Object.keys(all); };
const jobs = pick(SIZES).flatMap((s) => pick(SITUATIONS).map((n) => [s, n]));
let bad = 0;
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let j; (j = jobs.shift());) {
    const { where, problems } = await walk(browser, ...j);
    console.log([`${problems.length ? "FAIL" : "ok  "} ${where}`, ...problems.map((x) => `       ${x}`)].join("\n"));
    bad += problems.length;
  }
}));
await browser.close();
server.close();
process.exit(bad ? 1 : 0);
