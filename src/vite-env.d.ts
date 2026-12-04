/// <reference types="vite/client" />

/** package.json version, baked in at build time. */
declare const __APP_VERSION__: string;

declare const __APP_FLAVOR__: "nimbus" | "tv";

/** RELEASE_NOTES.md of the app being built (see releaseNotes() in vite.shared.ts). */
declare module "virtual:release-notes" {
  const notes: string;
  export default notes;
}
