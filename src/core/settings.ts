import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ChannelRef } from "./telegramBackend";
import { NS } from "../config";
import { asLayout, type HomeLayout } from "./homeData";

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
  /** The home screen: Drive, Dashboard, Browse by type or Search first (phones and computers). */
  layout: HomeLayout;
  /** Desktop layouts: files as a grid of cards or a list. */
  deskView: "grid" | "list";
  /** Computers: the details pane on the right of a folder. */
  detailsPane: boolean;
  /** Photos on computers: row height of the picture grid, in pixels. */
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
      layout: "drive",
      deskView: "grid",
      detailsPane: true,
      lbZoom: 220,
      set: (patch) => set(patch),
    }),
    {
      name: `${NS}-settings`,
      // The old desktop layouts (Studio, Lightbox) became Drive.
      merge: (saved, cur) => ({ ...cur, ...(saved as object), layout: asLayout((saved as any)?.layout) }),
    },
  ),
);

export const settings = () => useSettings.getState();
