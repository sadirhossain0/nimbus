// A release can say what it needs to run on. Someone whose computer is older keeps the version that works.
const mem = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};
let here: string | null = "";
let installs = 0;
const opened: string[] = [];
const desktop: any = {
  platform: "linux", arch: "x64", appImage: true,
  openExternal: (u: string) => void opened.push(u),
  update: { can: async () => true, install: async () => (installs++, { ok: true, version: "2.0.0" }), onProgress: () => {} },
};
(globalThis as any).window = Object.assign(globalThis, { NimbusDesktop: desktop, addEventListener: () => {}, location: { href: "" } });
(globalThis as any).document ??= { addEventListener: () => {}, documentElement: { style: {} } };
const NOTE = "<!-- needs: glibc 2.39, macos 13 -->";
let body = `**Nimbus 99.0.0**\n\n- New\n\n${NOTE}`;
(globalThis as any).fetch = async (u: string) => {
  const r = { tag_name: "v99.0.0", body, html_url: "page", published_at: "", assets: [{ name: "Nimbus-99.0.0-linux-x86_64.AppImage", browser_download_url: "file" }, { name: "Nimbus-99.0.0-mac-arm64.dmg", browser_download_url: "dmg" }, { name: "Nimbus-99.0.0-mac-x64.dmg", browser_download_url: "dmg" }] };
  return { ok: true, status: 200, json: async () => (/per_page/.test(u) ? [r] : r) };
};

let failed = 0;
const ok = (c: unknown, m: string) => { if (c) console.log("ok  ", m); else { failed++; console.log("FAIL", m); } };

(async () => {
  const { checkForUpdates, installUpdate, readNeeds, fits, useUpdates } = await import("../src/core/updates");
  const { releaseText } = await import("../src/core/releaseNotes");
  const fresh = () => { installs = 0; opened.length = 0; useUpdates.setState({ ready: null, progress: null, error: "", available: false, latest: null }); };

  ok(JSON.stringify(readNeeds(NOTE)) === '{"glibc":"2.39","macos":"13"}', "reads what a release needs");
  ok(JSON.stringify(readNeeds("needs: glibc 2.39")) === "{}", "only from the hidden line");
  ok(releaseText(body, "Nimbus", "99.0.0") === "- New" && !releaseText(NOTE + "\nHi", "Nimbus", "1.0.0").includes("needs"), "the hidden line isn't shown");

  desktop.system = async () => here;
  here = "2.35"; // Ubuntu 22.04
  ok((await checkForUpdates()) === null && !useUpdates.getState().available, "an older Linux isn't offered it");
  ok(/keeps working/.test(useUpdates.getState().error), "and is told why");
  await installUpdate(useUpdates.getState().latest!);
  ok(installs === 0 && opened[0] === "page", "nor does it install there");

  fresh(); here = "2.39";
  const r = await checkForUpdates();
  ok(r?.version === "99.0.0" && !useUpdates.getState().error, "a system that's new enough is offered it");
  await installUpdate(r!);
  ok(installs === 1 && useUpdates.getState().ready === "2.0.0", "and installs it");
  here = "2.4"; ok((await fits({ glibc: "2.39" })) === false, "2.4 is older than 2.39");

  fresh(); delete desktop.system; // the app around the screens is an earlier one
  const old = await checkForUpdates();
  ok(old, "an app that can't say is offered it");
  await installUpdate(old!);
  ok(installs === 0 && opened[0] === "page", "but gets the page, not an install by itself");

  fresh(); body = "- New"; // no line: as every release until now
  await installUpdate((await checkForUpdates())!);
  ok(installs === 1, "a release that says nothing installs everywhere");

  fresh(); body = NOTE; desktop.platform = "darwin"; desktop.update.can = async () => false; desktop.system = async () => here;
  here = "12.7.6"; ok((await checkForUpdates()) === null, "macOS 12 isn't offered it");
  here = "13.0"; const m = await checkForUpdates();
  ok(m, "macOS 13 is"); await installUpdate(m!); ok(opened[0] === "dmg", "and gets the file");
  desktop.platform = "win32"; ok((await fits({ glibc: "9", macos: "99" })) === true, "Windows isn't asked about others' limits");
  process.exit(failed ? 1 : 0);
})();
