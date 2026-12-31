import { haptic } from "../core/haptics";
import { plainText } from "../core/plainError";
import { dropLinks, linkList, moveLinks } from "../core/uploadLinks";
import { moveAlbumLinks } from "../core/albumLinks";
import { createSHA256 } from "hash-wasm";
import { createZip } from "../core/archive";
import {
  copyFiles, deleteFolder, deleteForever, emptyTrash, moveFiles, renameFile, renameFolder, restoreFiles, rotateFiles, toggleFavorite,
  trashFiles, useLibrary,
} from "../core/library";
import { baseName, isUnder, joinPath, parentPath } from "../core/meta";
import { readAll, readRange } from "../core/reader";
import { requireAuth } from "../core/security";
import { settings } from "../core/settings";
import { NOT_OFFLINE, isNetworkOff, isOffline, makeOffline, removeOffline } from "../core/offline";
import { downloadFile, saveBlob, shareFile } from "../core/stream";
import { enqueueUploads, finishDownload, progressDownload, startDownload } from "../core/transfers";
import type { CloudFile } from "../core/types";
import { fmtSize } from "./common";
import { busy, busyOk, choose, confirm, notify, notifyError, pickFolder, prompt, setUI, ui } from "./store";
import { addToSpace, loadSpaces, useSpaces } from "../core/spaces";
import { NS } from "../config";

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Copy files into one of your shared spaces (the top folder; move them there afterwards). */
export async function actAddToSpace(files: CloudFile[]) {
  if (files.some((f) => f.vault)) return notify("Files in your vault can't be shared.");
  await loadSpaces();
  const list = (useSpaces.getState().list || []).filter((s) => s.open || s.mine);
  if (!list.length) {
    if (await confirm("No shared spaces yet", "Make a space first (or join one), then add files to it.", "Open Shared spaces")) setUI({ page: "spaces" });
    return;
  }
  const id = await choose(`Add ${plural(files.length, "file")} to a space`, "They're copied into the space. Your own files stay as they are, and their tags and notes aren't shared.",
    list.map((s) => ({ label: s.title, value: s.id })));
  if (!id) return;
  const n = await busy("Adding…", () => addToSpace(id, files, "/"));
  if (n === undefined) return;
  setUI({ selected: [] });
  const title = list.find((s) => s.id === id)?.title;
  notify(n === files.length ? `Added to “${title}”` : `Added ${n} of ${files.length} to “${title}”`, { label: "Open", run: () => setUI({ page: "spaces", spaceTarget: id }) });
}

export async function actDelete(files: CloudFile[]) {
  if (!files.length) return;
  if (settings().confirmDelete && !(await confirm("Move to trash?", `${plural(files.length, "file")} will move to Trash. You can restore them from there.`, "Move to trash", true))) return;
  if (!(await requireAuth(`Delete ${plural(files.length, "file")}`))) return;
  if (!(await busyOk("Moving to trash…", () => trashFiles(files)))) return;
  setUI({ selected: [] });
  haptic("done");
  notify(`${plural(files.length, "file")} moved to trash`, { label: "Undo", run: () => busy("Restoring…", () => restoreFiles(files)) });
}

export async function actDeleteForever(files: CloudFile[]) {
  if (!(await confirm("Delete forever?", `${plural(files.length, "file")} will be deleted from Telegram. This can't be undone.`, "Delete forever", true))) return;
  if (!(await requireAuth("Delete forever"))) return;
  if (!(await busyOk("Deleting…", () => deleteForever(files)))) return;
  haptic("done");
  setUI({ selected: [] });
}

export async function actEmptyTrash() {
  const n = useLibrary.getState().files.filter((f) => f.trashed).length;
  if (!n) return;
  if (!(await confirm("Empty trash?", `${plural(n, "file")} will be deleted from Telegram for good.`, "Empty trash", true))) return;
  if (!(await requireAuth("Empty trash"))) return;
  await busy("Emptying trash…", () => emptyTrash());
}

export async function actRestore(files: CloudFile[]) {
  if (!(await busyOk("Restoring…", () => restoreFiles(files)))) return;
  setUI({ selected: [] });
  haptic("done");
  notify(`${plural(files.length, "file")} restored`);
}

export async function actMove(files: CloudFile[]) {
  const dest = await pickFolder(`Move ${plural(files.length, "file")}`);
  if (dest == null) return;
  if (!(await busyOk("Moving…", () => moveFiles(files, dest)))) return;
  setUI({ selected: [] });
  haptic("done");
  notify(`Moved to ${dest === "/" ? "Home" : dest}`);
}

export async function actCopy(files: CloudFile[]) {
  const dest = await pickFolder(`Copy ${plural(files.length, "file")}`, "Copy here");
  if (dest == null) return;
  if (!(await busyOk("Copying…", () => copyFiles(files, dest)))) return;
  setUI({ selected: [] });
  notify(`Copied to ${dest === "/" ? "Home" : dest}`);
}

export function actClipboard(files: CloudFile[], mode: "cut" | "copy") {
  setUI({ clipboard: { mode, keys: files.map((f) => f.key) }, selected: [] });
  notify(`${plural(files.length, "file")} ${mode === "cut" ? "cut" : "copied"}. Open a folder and tap Paste.`);
}

export async function actPaste(folder: string) {
  const clip = ui().clipboard;
  if (!clip) return;
  const files = useLibrary.getState().files.filter((f) => clip.keys.includes(f.key));
  const ok = clip.mode === "cut" ? await busyOk("Moving…", () => moveFiles(files, folder)) : await busyOk("Copying…", () => copyFiles(files, folder));
  if (!ok) return;
  setUI({ clipboard: null });
  notify(`Pasted ${plural(files.length, "file")}`);
}

export async function actRename(file: CloudFile) {
  const name = await prompt("Rename", "Name", file.name, { ok: "Rename" });
  if (!name?.trim() || name === file.name) return;
  if (!(await requireAuth("Rename file"))) return;
  await busy("Renaming…", () => renameFile(file, name));
}

export async function actRotate(files: CloudFile[], by: 90 | -90 = 90) {
  const photos = files.filter((f) => f.category === "photo");
  if (!photos.length) return;
  if (!(await busyOk(photos.length > 1 ? "Rotating photos…" : "Rotating…", () => rotateFiles(photos, by)))) return;
  if (!localStorage.getItem(`${NS}-rotate-told`)) {
    localStorage.setItem(`${NS}-rotate-told`, "1");
    notify("Rotated. Downloads and shares keep the original file as it was taken.");
  }
}

export async function actFavorite(file: CloudFile) {
  await busy(file.fav ? "Removing from favorites…" : "Adding to favorites…", () => toggleFavorite(file));
}

export async function actFavoriteMany(files: CloudFile[]) {
  const makeFav = files.some((f) => !f.fav);
  await busy("Updating favorites…", async () => {
    for (const f of files) if (f.fav !== makeFav) await toggleFavorite(f);
  });
  setUI({ selected: [] });
}

export async function actDownload(files: CloudFile[]) {
  if (isNetworkOff()) {
    const kept = files.filter((f) => isOffline(f.key));
    if (!kept.length) return notify(files.length > 1 ? "You're offline, and none of these files are kept on this device." : NOT_OFFLINE);
    files = kept;
  }
  notify(`Downloading ${plural(files.length, "file")} — see Transfers`);
  setUI({ selected: [] });
  for (const f of files) await downloadFile(f);
}

/** Save files on this device so they open without internet. Progress shows in Transfers. */
export async function actKeepOffline(files: CloudFile[]) {
  setUI({ selected: [] });
  const todo = files.filter((f) => !isOffline(f.key));
  if (!todo.length) return notify(files.length > 1 ? "Already available offline" : "This file is already available offline");
  const total = todo.reduce((s, f) => s + f.size, 0);
  const free = await navigator.storage?.estimate?.().then((e) => (e.quota || 0) - (e.usage || 0)).catch(() => 0);
  if (free && total > free) return notify(`Not enough space: needs ${fmtSize(total)}, ${fmtSize(free)} free for the app.`);
  if (total > 2 * 1024 * 1024 * 1024 && !(await confirm("Keep offline?", `${fmtSize(total)} will be stored on this device.`, "Keep offline"))) return;
  notify(`Saving ${plural(todo.length, "file")} for offline use — see Transfers`);
  const backend = useLibrary.getState().backend!;
  let ok = 0;
  for (const f of todo) {
    const id = startDownload(f.name, f.size, "Keeping offline", f.vault);
    try {
      await makeOffline(backend, f, (done) => progressDownload(id, Math.min(done, f.size - 1)));
      progressDownload(id, f.size);
      ok++;
    } catch (e: any) {
      finishDownload(id, plainText(e));
      notifyError(e);
      break;
    }
  }
  if (ok) notify(ok === 1 ? `“${todo[0].name}” is available offline` : `${ok} files are available offline`);
}

export async function actRemoveOffline(files: CloudFile[]) {
  setUI({ selected: [] });
  const list = files.filter((f) => isOffline(f.key));
  for (const f of list) await removeOffline(f.key);
  if (list.length) notify(list.length === 1 ? "Offline copy removed" : `${list.length} offline copies removed`);
}

export async function actShare(file: CloudFile) {
  if (file.size > 200 * 1024 * 1024 && !(await confirm("Share a large file?", `${fmtSize(file.size)} has to be downloaded into memory first.`, "Share"))) return;
  await busy("Preparing to share…", () => shareFile(file));
}

export async function actRenameFolder(path: string) {
  const name = await prompt("Rename folder", "Folder name", baseName(path), { ok: "Rename" });
  if (!name?.trim() || name === baseName(path)) return;
  if (!(await requireAuth("Rename folder"))) return;
  const to = joinPath(parentPath(path), name.replace(/\//g, "-"));
  if (!(await busyOk("Renaming folder…", () => renameFolder(path, to)))) return;
  // Its upload links follow it, so files people send keep landing in it.
  await moveLinks(path, to).catch((e) => notify(`The folder was renamed, but its upload links still point to the old name: ${e?.message || e}`));
  await moveAlbumLinks(path, to).catch((e) => notify(`The folder was renamed, but its album link still points to the old name: ${e?.message || e}`));
}

export async function actDeleteFolder(path: string) {
  const links = linkList().links.filter((l) => isUnder(l.p, path)).length;
  const more = links ? ` ${links === 1 ? "Its upload link stops" : `Its ${links} upload links stop`} working.` : "";
  if (!(await confirm("Delete folder?", `"${baseName(path)}" and everything in it will move to Trash.${more}`, "Delete", true))) return;
  if (!(await requireAuth("Delete folder"))) return;
  if (!(await busyOk("Deleting folder…", () => deleteFolder(path)))) return;
  setUI({ folder: parentPath(path) });
  if (links) await dropLinks(path).catch((e) => notify(`The folder was deleted, but its upload links still work: ${e?.message || e}`));
}

/** Zip the selected cloud files (optionally with a password), then upload the zip or save it. */
export async function actZip(files: CloudFile[], folder: string) {
  const total = files.reduce((s, f) => s + f.size, 0);
  if (total > 1024 * 1024 * 1024 && !(await confirm("Large archive", `These files total ${fmtSize(total)}. Building the ZIP needs that much free memory on this device.`, "Continue"))) return;
  const name = await prompt("Create ZIP", "Archive name", files.length === 1 ? `${files[0].name}.zip` : "Archive.zip", { ok: "Next" });
  if (!name) return;
  const password = await prompt("Password (optional)", "Password", "", { ok: "Create", password: true, message: "Leave empty for no password. Passwords use AES-256." });
  if (password === null) return;
  const blob = await busy("Building ZIP…", async () => {
    const items = [];
    for (const f of files) {
      setUI({ busy: `Reading ${f.name}…` });
      items.push({ path: f.name, blob: await readAll(f) });
    }
    setUI({ busy: "Compressing…" });
    return createZip(items, password || undefined);
  });
  if (!blob) return;
  const zipName = name.toLowerCase().endsWith(".zip") ? name : `${name}.zip`;
  const upload = await confirm("ZIP ready", `${zipName} (${fmtSize(blob.size)}). Upload it to the cloud, or save it to this device?`, "Upload to cloud");
  if (upload) enqueueUploads([new File([blob], zipName, { type: "application/zip" })], folder);
  else saveBlob(blob, zipName);
  setUI({ selected: [] });
}

/** Re-download every part and compare the SHA-256 recorded at upload. */
export async function actVerify(file: CloudFile, onProgress: (p: number) => void): Promise<string> {
  if (file.missing.length) return `Missing part(s): ${file.missing.map((i) => i + 1).join(", ")} of ${file.partCount}. The file can't be rebuilt until they're re-uploaded.`;
  const h = await createSHA256();
  h.init();
  const step = 4 * 1024 * 1024;
  for (let pos = 0; pos < file.size; pos += step) {
    h.update(await readRange(file, pos, Math.min(file.size, pos + step)));
    onProgress(Math.min(1, (pos + step) / file.size));
  }
  const got = h.digest("hex");
  if (!file.hash) return `All ${file.partCount} part(s) downloaded fine. No checksum was stored for this file, so contents can't be compared.\nSHA-256: ${got}`;
  return got === file.hash ? "✅ Intact — the SHA-256 matches the one recorded at upload." : `❌ Checksum mismatch!\nExpected ${file.hash}\nGot ${got}`;
}

export function exportIndex() {
  const { files, folders, account } = useLibrary.getState();
  const data = {
    app: "nimbus",
    exported: new Date().toISOString(),
    account: account?.username || account?.name,
    folders,
    files: files.map((f) => ({ name: f.name, folder: f.folder, size: f.size, mime: f.mime, hash: f.hash, date: new Date(f.date).toISOString(), parts: f.parts.map((p) => ({ src: p.src, messageId: p.id, size: p.size })), favorite: f.fav, trashed: !!f.trashed })),
  };
  saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), `${NS}-library-${new Date().toISOString().slice(0, 10)}.json`);
}
