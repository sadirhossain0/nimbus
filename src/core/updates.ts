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
}));

interface DesktopUpdate {
  can(): Promise<boolean>;
  install(): Promise<{ ok: boolean; version?: string; restarting?: boolean; error?: string }>;
  onProgress(cb: (p: number) => void): void;
}
const desktop: { platform: string; arch: string; appImage?: boolean; openExternal(url: string): void; update?: DesktopUpdate } | undefined = (window as any).NimbusDesktop;
desktop?.update?.onProgress((p) => useUpdates.setState({ progress: p }));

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
    const available = !!latest && compareVersions(latest.version, APP_VERSION) > 0;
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

/** Automatic check on start, at most every 12 hours. */
export function autoCheck() {
  if (!settings().autoUpdate) return;
  if (Date.now() - useUpdates.getState().lastCheck < 12 * 60 * 60 * 1000) return;
  checkForUpdates();
}

export function dismissUpdate(version: string) {
  localStorage.setItem(`${NS}-update-dismissed`, version);
  useUpdates.setState({ dismissed: version });
}

/** The Update button's text: "Downloading 42%" while an update downloads itself. */
export const updateLabel = (progress: number | null) => (progress === null ? "Update" : `Downloading ${Math.round(progress * 100)}%`);

/** Get the new version onto this device. Returns a message for the user. */
export async function installUpdate(r: Release): Promise<string> {
  if (native) {
    if (!r.apk) return "This release has no Android APK yet.";
    if (!native.installUpdate) return "Download the new APK from the release page.";
    native.installUpdate(r.apk, r.version);
    return "Downloading the update… Android will ask you to confirm the install.";
  }
  if (desktop) {
    let failed = "";
    // Windows and the Linux AppImage: the app downloads, checks and installs the update itself.
    if (desktop.update && (await desktop.update.can().catch(() => false))) {
      if (useUpdates.getState().progress !== null) return "The update is already downloading.";
      useUpdates.setState({ progress: 0 });
      const res = await desktop.update.install().catch((e) => ({ ok: false, error: String(e?.message || e) }) as const);
      useUpdates.setState({ progress: null });
      if (res.ok) return res.restarting ? "" : desktop.platform === "win32" ? `${APP_NAME} ${res.version} will be installed when you close the app.` : `${APP_NAME} ${res.version} will open next time you start the app.`;
      if (res.error === "busy") return "The update is already downloading.";
      // Couldn't do it here: fall back to downloading the installer in the browser.
      if (res.error !== "unsupported") failed = res.error || "";
    }
    const url = desktop.platform === "darwin" ? (desktop.arch === "arm64" ? r.macArm || r.macIntel : r.macIntel || r.macArm) : desktop.platform === "win32" ? r.windows : desktop.platform === "linux" ? (desktop.appImage ? r.linux : r.linuxDeb || r.linux) : undefined;
    desktop.openExternal(url || r.page);
    const why = failed ? `Couldn't update here (${failed}). ` : "";
    return why + (url ? "Downloading the installer in your browser. Run it to update." : "Opened the release page.");
  }
  // Web app: the hosted copy is already updated; reload to pick it up.
  const reg = await navigator.serviceWorker?.getRegistration();
  await reg?.update().catch(() => {});
  location.reload();
  return "";
}
