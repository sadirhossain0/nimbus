/**
 * Computers: drag files onto a folder to move them there (a folder card, a folder in the side bar,
 * or a folder in the path at the top). Dragging a selected file moves the whole selection. The
 * folder lights up while files are over it, and the move can be undone.
 */
import { moveFiles, useLibrary } from "../../core/library";
import { baseName, normPath } from "../../core/meta";
import type { CloudFile } from "../../core/types";
import { busyOk, notify, setUI, ui } from "../store";

const TYPE = "application/x-nimbus-files";
/** The CSS class a folder gets while files are dragged over it (styled in DeskShell). */
export const DROP_CLASS = "nb-drop";

const plural = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
const folderName = (p: string) => (normPath(p) === "/" ? "All files" : baseName(p));
const movable = (f: CloudFile) => !f.vault && !f.trashed;

/** Makes a file draggable (files in the vault or the trash stay put). */
export function fileDrag(f: CloudFile) {
  if (!movable(f)) return {};
  return {
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      const sel = ui().selected;
      // A file outside the selection is dragged on its own (and becomes the selection).
      const keys = sel.includes(f.key) ? sel : [f.key];
      if (!sel.includes(f.key)) setUI({ selected: [f.key] });
      e.dataTransfer.setData(TYPE, JSON.stringify(keys));
      e.dataTransfer.effectAllowed = "move";
      if (keys.length > 1) {
        // A small "3 files" tag under the pointer instead of a picture of one file.
        const tag = document.createElement("div");
        tag.textContent = plural(keys.length);
        Object.assign(tag.style, { position: "fixed", top: "-100px", left: "0", padding: "6px 12px", borderRadius: "999px", background: "#3b7bf6", color: "#fff", font: "600 13px system-ui, sans-serif" });
        document.body.appendChild(tag);
        e.dataTransfer.setDragImage(tag, -12, -12);
        setTimeout(() => tag.remove(), 0);
      }
    },
  };
}

const ours = (e: React.DragEvent) => e.dataTransfer.types.includes(TYPE);

/** Lets files be dropped on the folder at `path`. */
export function folderDrop(path: string) {
  const to = normPath(path);
  return {
    onDragEnter: (e: React.DragEvent<HTMLElement>) => {
      if (!ours(e)) return;
      e.preventDefault();
      const el = e.currentTarget;
      el.dataset.dragDepth = String(Number(el.dataset.dragDepth || 0) + 1);
      el.classList.add(DROP_CLASS);
    },
    onDragOver: (e: React.DragEvent) => {
      if (!ours(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    },
    onDragLeave: (e: React.DragEvent<HTMLElement>) => {
      if (!ours(e)) return;
      const el = e.currentTarget;
      const depth = Number(el.dataset.dragDepth || 1) - 1;
      el.dataset.dragDepth = String(depth);
      if (depth <= 0) el.classList.remove(DROP_CLASS);
    },
    onDrop: (e: React.DragEvent<HTMLElement>) => {
      if (!ours(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.classList.remove(DROP_CLASS);
      e.currentTarget.dataset.dragDepth = "0";
      let keys: string[] = [];
      try {
        keys = JSON.parse(e.dataTransfer.getData(TYPE));
      } catch {
        return;
      }
      moveTo(keys, to);
    },
  };
}

/** Moves the files with these keys into `to`, with Undo. Files already there are left alone. */
export async function moveTo(keys: string[], to: string) {
  const files = useLibrary.getState().files.filter((f) => keys.includes(f.key) && movable(f) && normPath(f.folder) !== to);
  if (!files.length) return;
  const from = new Map(files.map((f) => [f.key, f.folder]));
  if (!(await busyOk("Moving…", () => moveFiles(files, to)))) return;
  setUI({ selected: [] });
  notify(`Moved ${plural(files.length)} to ${folderName(to)}`, {
    label: "Undo",
    run: () => {
      // Back where each one was (they may have come from different folders, in a search).
      const now = useLibrary.getState().files.filter((f) => from.has(f.key));
      const byFolder = new Map<string, CloudFile[]>();
      for (const f of now) byFolder.set(from.get(f.key)!, [...(byFolder.get(from.get(f.key)!) || []), f]);
      busyOk("Moving back…", async () => {
        for (const [folder, list] of byFolder) await moveFiles(list, folder);
      });
    },
  });
}
