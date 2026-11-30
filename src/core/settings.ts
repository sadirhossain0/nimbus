import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ChannelRef } from "./telegramBackend";
import { NS } from "../config";

export type SortKey = "date" | "name" | "size" | "type";

export interface Settings {
  theme: "system" | "light" | "dark";
  accent: string;
  view: "list" | "grid";
  homeView: "list" | "grid";
  sort: SortKey;
  sortDesc: boolean;
  /** Main storage: a private channel (recommended) or Saved Messages. */
  dest: "channel" | "saved";
  channel?: ChannelRef;
  splitMB: number;
  parallelUploads: number;
  workers: number;
  verifyHash: boolean;
  makeThumbs: boolean;
  confirmDelete: boolean;
  autoplayNext: boolean;
  rememberPosition: boolean;
  cacheMB: number;
  autoUpdate: boolean;
  /** Look on computers and other wide screens: Studio (files first) or Lightbox (photos first). */
  layout: "studio" | "lightbox";
  /** Desktop layouts: files as a grid of cards or a list. */
  deskView: "grid" | "list";
  /** Studio: the details pane on the right. */
  detailsPane: boolean;
  /** Lightbox: row height of the photo grid, in pixels. */
  lbZoom: number;
  set: (patch: Partial<Settings>) => void;
}

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      theme: "dark",
      accent: "#9ecaff",
      view: "list",
      homeView: "grid",
      sort: "date",
      sortDesc: true,
      dest: "channel",
      splitMB: 1990,
      parallelUploads: 2,
      workers: 4,
      verifyHash: true,
      makeThumbs: true,
      confirmDelete: true,
      autoplayNext: true,
      rememberPosition: true,
      cacheMB: 64,
      autoUpdate: true,
      layout: "studio",
      deskView: "grid",
      detailsPane: true,
      lbZoom: 220,
      set: (patch) => set(patch),
    }),
    { name: `${NS}-settings` },
  ),
);

export const settings = () => useSettings.getState();
