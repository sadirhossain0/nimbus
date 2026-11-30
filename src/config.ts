/** Which app this build is: Nimbus (cloud drive) or Nimbus TV (media app). Set by the Vite config. */
export const FLAVOR: "nimbus" | "tv" = __APP_FLAVOR__;
const TV = FLAVOR === "tv";

// Rename the app here.
export const APP_NAME = TV ? "Nimbus TV" : "Nimbus";
export const APP_TAGLINE = TV ? "Movies & shows from your Telegram" : "Telegram Storage";
export const LOGIN_TAGLINE = TV ? "Your movies and shows, streamed from your own Telegram" : "Turn your Telegram into personal cloud storage";
/** Prefix of everything this app keeps on the device (keys, databases), so the two apps never mix. */
export const NS = TV ? "nimbustv" : "nimbus";
export const APP_VERSION = __APP_VERSION__;

// Where "Check for updates" looks for new releases (github.com/<owner>/<repo>/releases).
export const UPDATE_REPO = TV ? "sadirhossain0/nimbus-tv" : "sadirhossain0/nimbus";

// Marker that starts the metadata line in every file caption. Don't change it after
// you've uploaded files, or the app won't recognise them any more.
export const META_TAG = "nimbus:";
export const CHANNEL_TITLE = TV ? "Nimbus TV" : "Nimbus Cloud";

export const MiB = 1024 * 1024;
/** Size of one upload/download request (Telegram's maximum part size). */
export const CHUNK = 512 * 1024;
/** Telegram allows 4000 parts of 512 KB per file (8000 with Premium). */
export const MAX_PART_MB = 1990;
export const MAX_PART_MB_PREMIUM = 3990;
