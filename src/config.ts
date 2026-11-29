// Rename the app here.
export const APP_NAME = "Nimbus";
export const APP_TAGLINE = "Telegram Storage";
export const APP_VERSION = __APP_VERSION__;

// Where "Check for updates" looks for new releases (github.com/<owner>/<repo>/releases).
export const UPDATE_REPO = "sadirhossain0/nimbus";

// Marker that starts the metadata line in every file caption. Don't change it after
// you've uploaded files, or the app won't recognise them any more.
export const META_TAG = "nimbus:";
export const CHANNEL_TITLE = "Nimbus Cloud";

export const MiB = 1024 * 1024;
/** Size of one upload/download request (Telegram's maximum part size). */
export const CHUNK = 512 * 1024;
/** Telegram allows 4000 parts of 512 KB per file (8000 with Premium). */
export const MAX_PART_MB = 1990;
export const MAX_PART_MB_PREMIUM = 3990;
