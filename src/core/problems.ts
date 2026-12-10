/**
 * "Report a problem": keeps the last few errors (with anything personal taken out) and turns them
 * into a GitHub issue the person reviews and submits themselves. Nothing is ever sent by the app.
 *
 * What's kept: the error's message and where in the app's code it happened, the app version and
 * the platform. What's removed: file, folder, chat and person names, numbers that could be ids or
 * phone numbers, email addresses, web addresses and paths on the device.
 */
import { create } from "zustand";
import { APP_NAME, APP_VERSION, NS, UPDATE_REPO } from "../config";
import { native } from "./android";
import { onLogout } from "./session";
import { useLibrary } from "./library";

export type Problem = { at: number; message: string; stack: string; where: string };

const KEY = `${NS}-problems`;
const KEEP = 5;

function load(): Problem[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.slice(0, KEEP) : [];
  } catch {
    return [];
  }
}

export const useProblems = create<{ list: Problem[]; toast: Problem | null; open: boolean; seed: Problem | null }>(() => ({
  list: load(),
  toast: null,
  open: false,
  seed: null,
}));

function save(list: Problem[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage full or blocked: keep it in memory */
  }
}

// ---------- taking out anything personal ----------

// The names this app knows (files, folders, the vault, the account) are taken out wherever they
// appear, quoted or not. Other screens can add theirs (chat titles, a TV library's names).
const nameSources: (() => string[])[] = [
  () => {
    const { files, vaultFiles, folders, account } = useLibrary.getState();
    const out: string[] = [];
    for (const f of [...files, ...vaultFiles]) {
      out.push(f.name);
      const dot = f.name.lastIndexOf(".");
      if (dot > 2) out.push(f.name.slice(0, dot));
    }
    for (const d of folders) out.push(...d.split("/"));
    if (account) out.push(account.name, ...account.name.split(/\s+/), account.username || "", account.phone || "");
    return out;
  },
];
export const addNameSource = (f: () => string[]) => void nameSources.push(f);

function knownNames(): string[] {
  const set = new Set<string>();
  for (const src of nameSources) {
    try {
      for (const n of src()) if (n && n.trim().length >= 3) set.add(n.trim().toLowerCase());
    } catch {
      /* a source that isn't ready yet */
    }
  }
  return [...set].sort((a, b) => b.length - a.length).slice(0, 20000);
}

function scrubKnown(text: string): string {
  let lower = text.toLowerCase();
  for (const n of knownNames()) {
    let i = lower.indexOf(n);
    while (i >= 0) {
      const before = lower[i - 1], after = lower[i + n.length];
      const word = (c?: string) => !!c && /[\p{L}\p{N}_]/u.test(c);
      if (!word(before) && !word(after)) {
        text = text.slice(0, i) + "[name]" + text.slice(i + n.length);
        lower = lower.slice(0, i) + "[name]" + lower.slice(i + n.length);
        i = lower.indexOf(n, i + 6);
      } else i = lower.indexOf(n, i + 1);
    }
  }
  return text;
}

/** Removes names, ids, addresses and device paths from one line of text. */
export function scrub(text: string): string {
  return scrubKnown(String(text ?? ""))
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, "[email]")
    // web addresses: keep only the app's own scripts (their file name says where the error is)
    .replace(/\b(?:https?|file|blob|nimbus|capacitor):\/\/[^\s)'"]+/gi, (u) => {
      const own = /\/assets\/[\w.-]+\.js(?::\d+:\d+)?$/.exec(u);
      return own ? own[0].replace(/-[\w]{6,}\.js/, ".js") : "[link]";
    })
    // Windows, Mac and Linux paths
    .replace(/[A-Za-z]:\\[^\s:'"]+/g, "[path]")
    .replace(/(?:^|[\s(])\/(?:Users|home|root|data|storage|private|var|mnt|sdcard)\/[^\s:'")]+/g, (m) => m[0] === "/" ? "[path]" : m[0] + "[path]")
    // anything in quotes is usually a name: "Holiday.jpg", 'Family chat'
    .replace(/"[^"\n]{1,200}"/g, '"…"')
    .replace(/'[^'\n]{1,200}'/g, "'…'")
    .replace(/“[^”\n]{1,200}”/g, "“…”")
    // file names
    .replace(/[^\s/\\:'"()[\]]+\.(?:jpe?g|png|gif|webp|heic|heif|avif|bmp|tiff?|mp4|mkv|mov|avi|webm|m4v|3gp|mp3|m4a|flac|wav|ogg|opus|aac|pdf|docx?|xlsx?|pptx?|txt|zip|rar|7z|tar|gz|apk|exe|dmg|srt|vtt|ass|json|csv)\b/gi, "[file]")
    // long numbers: chat, user and message ids, phone numbers
    .replace(/\+?\d[\d\s-]{6,}\d/g, "[number]")
    .slice(0, 600);
}

function scrubStack(stack: string): string {
  return String(stack || "")
    .split("\n")
    .slice(0, 12)
    .map((l) => scrub(l.trim()))
    .filter((l) => l && !/^\[link\]$/.test(l))
    .join("\n")
    .slice(0, 1800);
}

// ---------- recording ----------

let where = "";
/** The screen the person is on, so a report says where it happened (just its name, like "Photos"). */
export function setWhere(w: string) {
  where = w;
}

const IGNORE = /ResizeObserver loop|AbortError|The (?:operation|user) (?:was )?abort|Failed to fetch|NetworkError|Load failed|network error|Script error\.?$|cancell?ed|play\(\) request was interrupted|NotAllowedError/i;

let lastToast = 0;

/** Keeps an error for "Report a problem". `quiet` keeps it without the "Something went wrong" message. */
export function recordProblem(err: unknown, opts: { quiet?: boolean; where?: string } = {}) {
  const e = err as any;
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : e?.message || (() => { try { return JSON.stringify(e); } catch { return String(e); } })();
  if (!raw || IGNORE.test(raw) || IGNORE.test(e?.name || "")) return;
  const p: Problem = {
    at: Date.now(),
    message: scrub(`${e?.name && e.name !== "Error" ? e.name + ": " : ""}${raw}`),
    stack: scrubStack(e?.stack || ""),
    where: opts.where || where,
  };
  const list = [p, ...useProblems.getState().list.filter((x) => x.message !== p.message)].slice(0, KEEP);
  save(list);
  const showToast = !opts.quiet && Date.now() - lastToast > 60_000;
  if (showToast) lastToast = Date.now();
  useProblems.setState({ list, ...(showToast ? { toast: p } : {}) });
}

// Signing out leaves nothing of the account behind, errors included.
onLogout(async () => clearProblems());

let hooked = false;
/** Catches errors nobody handled. Only the app's own: errors from browser extensions are left alone. */
export function installProblemHooks() {
  if (hooked) return;
  hooked = true;
  addEventListener("error", (ev) => {
    const own = !ev.filename || ev.filename.startsWith(location.origin);
    if (own && ev.error) recordProblem(ev.error);
  });
  addEventListener("unhandledrejection", (ev) => recordProblem(ev.reason));
}

export function clearProblems() {
  save([]);
  useProblems.setState({ list: [], toast: null });
}

export function openReport(seed: Problem | null = null) {
  useProblems.setState({ open: true, seed, toast: null });
}
export function closeReport() {
  useProblems.setState({ open: false, seed: null });
}
export function dismissToast() {
  useProblems.setState({ toast: null });
}

// ---------- the report ----------

const desktop: { platform: string; arch: string; openExternal(url: string): void } | undefined = (window as any).NimbusDesktop;

function platform() {
  if (native) return /\bTV\b|AFT|BRAVIA|GoogleTV|SMART-TV/i.test(navigator.userAgent) ? "Android TV app" : "Android app";
  if (desktop) return `${desktop.platform === "darwin" ? "Mac" : desktop.platform === "win32" ? "Windows" : desktop.platform === "linux" ? "Linux" : "Desktop"} app (${desktop.arch})`;
  if (/Web0S|webOS/i.test(navigator.userAgent)) return "LG TV";
  return `Web app in ${browser()}`;
}

function browser() {
  const ua = navigator.userAgent;
  const m = /(Edg|OPR|Firefox|Chrome|Version)\/(\d+)/.exec(ua);
  const name = !m ? "a browser" : m[1] === "Edg" ? "Edge" : m[1] === "OPR" ? "Opera" : m[1] === "Version" ? "Safari" : m[1];
  return m ? `${name} ${m[2]}` : name;
}

function system() {
  const ua = navigator.userAgent;
  const android = /Android (\d+(?:\.\d+)?)/.exec(ua);
  if (android) return `Android ${android[1]}`;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
    const v = /OS (\d+)[._](\d+)/.exec(ua);
    return v ? `iOS ${v[1]}.${v[2]}` : "iOS";
  }
  if (/Windows NT 10/.test(ua)) return "Windows 10 or 11";
  if (/Windows/.test(ua)) return "Windows";
  if (/Mac OS X/.test(ua)) return "macOS";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Linux/.test(ua)) return "Linux";
  return "unknown";
}

const fmt = (t: number) => new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC";

export type Report = { title: string; body: string; url: string; short: string };

/** What the person will see on GitHub. `note` is their own description, which they typed and can read. */
export function buildReport(note: string, seed: Problem | null, list = useProblems.getState().list): Report {
  const main = seed || list[0] || null;
  const others = list.filter((p) => p !== main).slice(0, 3);
  const firstLine = main ? main.message.split("\n")[0].slice(0, 90) : "";
  const title = `${APP_NAME} ${APP_VERSION}: ${firstLine || note.trim().split("\n")[0].slice(0, 90) || "Problem report"}`;
  const about = [
    `- App: ${APP_NAME} ${APP_VERSION}`,
    `- Platform: ${platform()}`,
    `- System: ${system()}`,
    `- Screen: ${screen.width}×${screen.height}, window ${innerWidth}×${innerHeight}`,
    `- Language: ${navigator.language}`,
  ].join("\n");
  const err = (p: Problem) =>
    [`**${p.message}**`, `${fmt(p.at)}${p.where ? ` · on ${p.where}` : ""}`, p.stack ? "```\n" + p.stack + "\n```" : ""].filter(Boolean).join("\n");
  const body = [
    "### What happened",
    note.trim() || "_(Describe what you were doing and what went wrong.)_",
    "",
    "### Error",
    main ? err(main) : "_No error was recorded._",
    ...(others.length ? ["", "<details><summary>Earlier errors</summary>", "", ...others.map(err), "", "</details>"] : []),
    "",
    "### Device",
    about,
    "",
    "_File, chat and people names are removed by the app before this is written._",
  ].join("\n");
  const base = `https://github.com/${UPDATE_REPO}/issues/new`;
  const enc = (t: string, b: string) => `${base}?labels=bug&title=${encodeURIComponent(t)}&body=${encodeURIComponent(b)}`;
  // GitHub turns very long addresses away: drop the stacks first, then shorten the rest.
  let url = enc(title, body);
  if (url.length > 7500) url = enc(title, body.replace(/```[\s\S]*?```/g, "").replace(/<details>[\s\S]*?<\/details>/, ""));
  if (url.length > 7500) url = enc(title, body.slice(0, 2500) + "\n…");
  // For a QR code on a TV: just the title and the device, short enough to scan easily.
  const short = `${base}?labels=bug&title=${encodeURIComponent(title.slice(0, 90))}&body=${encodeURIComponent(
    `What happened:\n\n${main ? `Error: ${main.message.slice(0, 120)}\n` : ""}${APP_NAME} ${APP_VERSION} · ${platform()} · ${system()}`)}`;
  return { title, body, url, short };
}

/** Opens the GitHub page in the browser (the Android, Windows, Mac and Linux apps hand it to the system). */
export function openExternal(url: string) {
  if (desktop) desktop.openExternal(url);
  else if (native) location.href = url; // the Android app opens outside links in the browser
  else window.open(url, "_blank", "noopener");
}

/** Copies the report as text, for email or a chat. */
export async function copyReport(r: Report) {
  const text = `${r.title}\n\n${r.body}`;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // older WebViews: fall back to a hidden text box
    const t = document.createElement("textarea");
    t.value = text;
    t.style.cssText = "position:fixed;opacity:0;top:0;left:0";
    document.body.appendChild(t);
    t.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      /* not allowed */
    }
    t.remove();
    return ok;
  }
}
