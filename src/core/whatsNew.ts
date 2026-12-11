/**
 * "What's new": the notes of the version you're running (built into the app from RELEASE_NOTES.md),
 * shown once after an update, and any time from Settings.
 */
import { readSecret } from "./secureStore";
import notesMd from "virtual:release-notes";
import { create } from "zustand";
import { APP_NAME, APP_VERSION, NS } from "../config";
import { splitNotes, type NoteSection } from "./releaseNotes";
import { compareVersions } from "./updates";

const SEEN = `${NS}-seen-version`;

/** The notes built into this app, newest version first. */
export const bundledNotes = (): NoteSection[] => splitNotes(notesMd, APP_NAME);

/** This version's notes (a build that isn't released yet shows the newest section). */
export function currentNotes(): NoteSection | undefined {
  const all = bundledNotes();
  return all.find((s) => s.version === APP_VERSION) || all[0];
}

/** True once after the app was updated, not after a new install. Records the version as seen. */
export function takeWhatsNew(): boolean {
  let seen: string | null = null;
  try {
    seen = localStorage.getItem(SEEN);
    localStorage.setItem(SEEN, APP_VERSION);
  } catch {
    return false;
  }
  if (seen) return compareVersions(APP_VERSION, seen) > 0;
  // Versions before 1.5 didn't record it: someone signed in already, or whose app already checked
  // for updates, has just updated.
  // (The login may now be in the system's protected storage rather than localStorage.)
  return !!(readSecret(`${NS}-telegram`) || localStorage.getItem(`${NS}-update-check`));
}

/** The "What's new" window: after an update ("updated"), or opened from Settings ("this"). */
export const useWhatsNew = create<{ open: false | "updated" | "this" | "update" }>(() => ({ open: false }));
export const showWhatsNew = (open: "updated" | "this" | "update") => useWhatsNew.setState({ open });
export const closeWhatsNew = () => useWhatsNew.setState({ open: false });
