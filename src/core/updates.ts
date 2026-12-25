/**
 * Update checks against GitHub Releases (https://github.com/<UPDATE_REPO>/releases).
 * A release is "newer" when its tag (v1.2.0) is above the version this build was made from.
 */
import { create } from "zustand";
import { APP_NAME, APP_VERSION, FLAVOR, UPDATE_REPO, NS } from "../config";
import { native } from "./android";
import { releaseText } from "./releaseNotes";
import { settings } from "./settings";

/** One version's notes, from its GitHub release. */
export interface Change {
  version: string;
  date: string;
  notes: string;
}

export interface Release {
  version: string;
  name: string;
  /** What's new in this version. */
  notes: string;
  /** What's new in every version after the one running here, newest first (when it's an update). */
  changes?: Change[];
  page: string;
  published: string;
  apk?: string;
  windows?: string;
  macArm?: string;
  macIntel?: string;
  linux?: string;
  linuxDeb?: string;
  /** The oldest systems it runs on, if it says so. */
  needs?: Needs;
}

/** "<!-- needs: glibc 2.39, macos 13 -->" in a release's text. What isn't named has no limit. */
export type Needs = Partial<Record<"glibc" | "macos", string>>;
export function readNeeds(body: string): Needs {
  const all = /<!--\s*needs:([^>]*?)-->/i.exec(body)?.[1] ?? "";
  return Object.fromEntries([...all.matchAll(/(glibc|macos)\s+(\d+(?:\.\d+)*)/gi)].map((m) => [m[1].toLowerCase(), m[2]]));
}
/**
 * Whether this computer's system is new enough for it. "?": an app too old to say what it runs on. Then it isn't installed
 * by itself, because one that can't start would take the place of one that does.
 */
export async function fits(needs: Needs = {}): Promise<boolean | "?"> {
  const least = desktop?.platform === "linux" ? needs.glibc : desktop?.platform === "darwin" ? needs.macos : undefined;
  if (!least) return true;
  const here = await desktop!.system?.().catch(() => "");
  return here ? compareVersions(here, least) >= 0 : "?";
}

interface UpdateState {
  checking: boolean;
  latest: Release | null;
  available: boolean;
  lastCheck: number;
  error: string;
  dismissed: string;
  /** Downloading an update that installs itself: how far along (0–1), else null. */
  progress: number | null;
  /** A version that's downloaded and checked: a restart starts using it. */
  ready: string | null;
}

const LAST = `${NS}-update-check`;
export const useUpdates = create<UpdateState>(() => ({
  checking: false,
  latest: null,
  available: false,
  lastCheck: Number(localStorage.getItem(LAST) || 0),
  error: "",
  dismissed: localStorage.getItem(`${NS}-update-dismissed`) || "",
  progress: null,
  ready: null,
}));

interface DesktopUpdate {
  can(): Promise<boolean>;
  install(): Promise<{ ok: boolean; version?: string; restarting?: boolean; error?: string }>;
  onProgress(cb: (p: number) => void): void;
  restart?(): Promise<void>;
}
/** "ready": the new screens are in place for the next start. "full": that version needs a new app. */
type OtaResult = { ok: boolean; status?: "ready" | "none" | "full"; version?: string; error?: string };
interface DesktopOta {
  state(): Promise<{ level: number; version: string; pending: string | null }>;
  fetch(): Promise<OtaResult>;
  booted(): void;
  onProgress(cb: (p: number) => void): void;
}
const desktop: { platform: string; arch: string; appImage?: boolean; /** The Mac's version, or the C library's on Linux. */ system?(): Promise<string>; openExternal(url: string): void; update?: DesktopUpdate; ota?: DesktopOta } | undefined = (window as any).NimbusDesktop;
desktop?.update?.onProgress((p) => useUpdates.setState({ progress: p }));
desktop?.ota?.onProgress((p) => useUpdates.setState({ progress: p }));

/** Over-the-air updates of the screens, where the app around them can do it (desktop, Android). */
const ota: { fetch(): Promise<OtaResult>; booted(): void } | null = desktop?.ota
  ? desktop.ota
  : native?.otaFetch
    ? {
        fetch: () => new Promise<OtaResult>((resolve) => {
          const w = window as any;
          w.__nimbusOtaProgress = (p: number) => useUpdates.setState({ progress: Number(p) || 0 });
          w.__nimbusOta = (json: string) => { try { resolve(JSON.parse(json)); } catch { resolve({ ok: false, error: "Bad answer" }); } };
          native!.otaFetch!();
        }),
        booted: () => native!.otaBooted?.(),
      }
    : null;

/** Tells the app the screens started fine, so a new version isn't rolled back. Call once the UI shows. */
export function confirmStarted() {
  try { ota?.booted(); } catch { /* older app */ }
  // Something downloaded earlier and waiting for a restart (desktop: until the app is closed).
  desktop?.ota?.state().then((s) => s.pending && useUpdates.setState({ ready: s.pending })).catch(() => {});
}

export function platformName() {
  if (native) return "Android app";
  if (desktop) return desktop.platform === "darwin" ? "Mac app" : desktop.platform === "win32" ? "Windows app" : desktop.platform === "linux" ? "Linux app" : "Desktop app";
  return "Web app";
}

/** 1 if a > b, -1 if a < b, 0 if equal ("v1.2.10" > "1.2.9"). */
export function compareVersions(a: string, b: string) {
  const pa = a.replace(/^v/, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

export async function fetchLatest(): Promise<Release | null> {
  const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-store",
  });
  if (res.status === 404) return null; // no releases yet
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const r = await res.json();
  // One release carries both apps: Nimbus-… files and Nimbus-TV-… files. Each app takes its own.
  const tvFile = (n: string) => /(^|[-_ .])tv([-_ .]|$)/i.test(n);
  const assets: { name: string; browser_download_url: string }[] = (r.assets || []).filter((a: any) => tvFile(a.name) === (FLAVOR === "tv"));
  const find = (re: RegExp) => assets.find((a) => re.test(a.name))?.browser_download_url;
  const version = String(r.tag_name || "").replace(/^v/, "");
  return {
    version,
    name: r.name || r.tag_name,
    notes: releaseText(r.body || "", APP_NAME, version),
    page: r.html_url,
    published: r.published_at,
    apk: find(/\.apk$/i),
    windows: find(/setup.*\.exe$/i) || find(/\.exe$/i),
    macArm: find(/arm64.*\.dmg$/i),
    macIntel: find(/x64.*\.dmg$/i) || find(/\.dmg$/i),
    linux: find(/\.AppImage$/i),
    linuxDeb: find(/\.deb$/i),
    needs: readNeeds(r.body || ""),
  };
}

/** The notes of every release after `since`, newest first. */
export async function fetchChanges(since: string): Promise<Change[]> {
  const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases?per_page=30`, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const list: any[] = await res.json();
  return list
    .filter((r) => !r.draft && !r.prerelease)
    .map((r) => {
      const version = String(r.tag_name || "").replace(/^v/, "");
      return { version, date: r.published_at || "", notes: releaseText(r.body || "", APP_NAME, version) };
    })
    .filter((c) => compareVersions(c.version, since) > 0)
    .sort((a, b) => compareVersions(b.version, a.version));
}

export async function checkForUpdates(): Promise<Release | null> {
  useUpdates.setState({ checking: true, error: "" });
  try {
    const latest = await fetchLatest();
    const newer = !!latest && compareVersions(latest.version, APP_VERSION) > 0;
    const available = newer && (await fits(latest.needs)) !== false;
    if (newer && !available) useUpdates.setState({ error: `${APP_NAME} ${latest.version} needs a newer ${desktop!.platform === "darwin" ? "macOS" : "Linux system"} than this one. The version you have keeps working.` });
    // Skipped a version or two? Show what's new in all of them, so it's clear what updating brings.
    if (latest && available) {
      const changes = await fetchChanges(APP_VERSION).catch(() => [] as Change[]);
      latest.changes = changes.length ? changes : [{ version: latest.version, date: latest.published, notes: latest.notes }];
    }
    localStorage.setItem(LAST, String(Date.now()));
    useUpdates.setState({ latest, available, lastCheck: Date.now() });
    return available ? latest : null;
  } catch (e: any) {
    useUpdates.setState({ error: `Couldn't check for updates: ${e?.message || e}` });
    return null;
  } finally {
    useUpdates.setState({ checking: false });
  }
}

/** Automatic check on start, at most every 12 hours. A new version is fetched quietly in the background. */
export function autoCheck() {
  if (!settings().autoUpdate) return;
  if (Date.now() - useUpdates.getState().lastCheck < 12 * 60 * 60 * 1000) return;
  checkForUpdates().then((r) => {
    // Not a version the person skipped, and not on a connection they asked to go easy on.
    if (r && settings().autoUpdate && useUpdates.getState().dismissed !== r.version && !(navigator as any).connection?.saveData) prepareUpdate(r, true).catch(() => {});
  });
}

export function dismissUpdate(version: string) {
  localStorage.setItem(`${NS}-update-dismissed`, version);
  useUpdates.setState({ dismissed: version });
}

/** The Update button's text: "Downloading 42%" while an update downloads, "Restart" once it's ready. */
export const updateLabel = (progress: number | null) => (progress !== null ? `Downloading ${Math.round(progress * 100)}%` : useUpdates.getState().ready ? "Restart" : "Update");

/** "Nimbus 1.7.0 is available" / "… is ready". */
export function updateTitle(u: Pick<UpdateState, "latest" | "ready">) {
  return u.ready ? `${APP_NAME} ${u.ready} is ready` : `${APP_NAME} ${u.latest?.version ?? ""} is available`;
}

/**
 * Gets the new version ready without interrupting: new screens over the air where that's enough,
 * else the full update where the app can install it itself (Windows, Linux AppImage).
 * `quiet`: started on its own, so nothing is opened and nothing asks. Returns a message, or "".
 */
export async function prepareUpdate(r: Release, quiet = false): Promise<string> {
  const st = useUpdates.getState();
  if (st.ready || st.progress !== null || (await fits(r.needs)) !== true) return "";
  useUpdates.setState({ progress: 0 });
  let failed = "";
  try {
    if (ota) {
      const res = await ota.fetch().catch((e) => ({ ok: false, error: String(e?.message || e) }) as OtaResult);
      if (res.ok && res.status === "ready") { useUpdates.setState({ ready: res.version || r.version }); return ""; }
      if (res.ok && res.status === "none") return "";
      if (!res.ok) failed = res.error || "";
      // "full", or this version's screens couldn't be fetched: the whole app it is.
    }
    if (desktop?.update && (await desktop.update.can().catch(() => false))) {
      useUpdates.setState({ progress: 0 });
      const res = await desktop.update.install().catch((e) => ({ ok: false, error: String(e?.message || e) }) as const);
      if (res.ok) { useUpdates.setState({ ready: res.version || r.version }); return ""; }
      if (res.error === "busy") return "The update is already downloading.";
      if (res.error !== "unsupported") failed = res.error || failed;
    }
    if (!native && !desktop && !quiet) {
      // Web app: the hosted copy is already updated; a reload picks it up.
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.update().catch(() => {});
      useUpdates.setState({ ready: r.version });
      return "";
    }
    return failed && !quiet ? `Couldn't update here (${failed}).` : "";
  } finally {
    useUpdates.setState({ progress: null });
  }
}

/** Starts again on the version that's ready. */
export async function restartToUpdate() {
  if (desktop?.update?.restart) return desktop.update.restart();
  if (native?.restartApp) return native.restartApp();
  location.reload();
}

/** The Update button: get it ready (or restart, once it is). Returns a message for the user, or "". */
export async function installUpdate(r: Release): Promise<string> {
  if (useUpdates.getState().ready) { await restartToUpdate(); return ""; }
  const m = await prepareUpdate(r);
  if (useUpdates.getState().ready) return "";
  return (m ? m + " " : "") + (await fullUpdate(r));
}

/** The whole app, the way this device installs one: Android asks to install the APK, Mac and the .deb get the file. */
async function fullUpdate(r: Release): Promise<string> {
  if (native) {
    if (!r.apk) return "This release has no Android APK yet.";
    if (!native.installUpdate) return "Download the new APK from the release page.";
    native.installUpdate(r.apk, r.version);
    return "Downloading the update… Android will ask you to confirm the install.";
  }
  if (desktop) {
    if ((await fits(r.needs)) !== true) {
      desktop.openExternal(r.page);
      return desktop.platform === "darwin" ? `Opened the release page. This version needs macOS ${r.needs!.macos} or newer.` : "Opened the release page. This version needs a newer Linux, like Ubuntu 24.04.";
    }
    const url = desktop.platform === "darwin" ? (desktop.arch === "arm64" ? r.macArm || r.macIntel : r.macIntel || r.macArm) : desktop.platform === "win32" ? r.windows : desktop.platform === "linux" ? (desktop.appImage ? r.linux : r.linuxDeb || r.linux) : undefined;
    desktop.openExternal(url || r.page);
    return url ? "Downloading the installer in your browser. Run it to update." : "Opened the release page.";
  }
  location.reload();
  return "";
}
