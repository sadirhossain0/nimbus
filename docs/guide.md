# Nimbus guide

Everything about installing and using Nimbus. For a short overview, see the [README](../README.md).

- [Features](#features)
- [Android](#easiest-install-the-apk-android)
- [Windows, Mac and Linux](#windows-mac-and-linux)
- [Web app](#or-use-it-as-a-web-app-any-phone-or-computer)
- [Updates](#updates)
- [Good to know](#good-to-know)

## Features

**Uploading**
- Any file type: photos, videos, audio, documents, archives…
- Many files at once, or a whole folder (folder structure kept)
- Transfer manager with progress, speed, time left, pause / resume / cancel
- **Resume interrupted uploads**: if the app closes mid-upload, pick the same file again
  and it continues; parts already in Telegram are skipped
- **Quick Save** to Saved Messages, also from Android's **Share** menu
- Thumbnails made on your phone for photos and videos
- **Document scanner:** take or choose photos of pages; the edges are found, straightened and cleaned up,
  and the pages become one PDF. With text search on, scanned PDFs are found by their words too
- **Version history:** upload a file with the same name and choose *Replace*: the old one is
  kept as an earlier version you can open, download, restore or delete (identical content is skipped)
- **Folder backup** (Windows / Mac app): pick folders on your computer; new files are uploaded and
  changed files become a new version, while Nimbus is open. One-way: nothing on the computer is touched
- **Copy of your library** (Windows / Mac / Linux app): keeps a second copy of your files in a folder or
  on an external drive, outside Telegram. New files, versions, renames and moves are followed; what you
  delete in Nimbus stays in the copy. The vault isn't copied
- **Uploads go on in the background** (Android): with another app in front or the screen off, a
  notification shows how far along they are. Swiping Nimbus away from the recent apps stops them
- **Copy on a second Telegram account:** keeps a second copy of your library in a private channel on another
  account of yours, in case you lose this one. Telegram copies the files itself, so it's quick. Set it up in
  Settings → Backups. To use the copy, sign in to Nimbus with the other account and choose Settings →
  Backups → "Open a copy on this account". Files in the copy are dated by when they were copied
- **Runs in the background** (Windows / Mac / Linux app, off until you turn it on): closing the window
  leaves Nimbus in the tray, so backups carry on; it can also start when you log in

**Storage in Telegram**
- Private channel created for you (or Saved Messages, your choice)
- Folders, favorites, trash, all stored in Telegram, so any device sees the same library
- Sync button rebuilds the library from Telegram; transfer history

**Large files**
- Files over Telegram's limit (2 GB, or 4 GB with Premium) are **split automatically** and
  joined again when you download or stream them
- SHA-256 checksum saved at upload, plus a **Check integrity** button
- **Missing parts detection**: lists split files with parts missing in Telegram

**Media**
- Video player: streams without downloading first, seek anywhere, playback speed,
  **subtitles** (.srt / .vtt, picked up automatically when names match), full screen,
  **continue watching**, next video, picture in picture. On computers the controls float over the picture: Space
  plays and pauses, ←/→ go 10 seconds, ↑/↓ change the volume, M mutes, F fills the screen. On phones, tap twice
  on the left or right for 10 seconds
- **Import from Google Photos:** choose the ZIP files of a Google Takeout export; photos and videos come
  in with their dates, places, albums, favorites and descriptions
- Audio player: background playback with lock-screen controls, queue, play all, shuffle,
  repeat, speed
- Photo viewer: full screen, original quality, pinch to zoom, double-tap zoom, swipe,
  download, share, **rotate** (shown turned everywhere; the original file isn't changed)
- **On this day:** photos taken on today's date in earlier years, on Home
- **Places:** a map of where your photos were taken (from the location phones save in photos).
  Map from [OpenFreeMap](https://openfreemap.org), which sees the area you look at, never your photos

**File manager**
- All / Photos / Videos / Audio / Documents / Archives / Other
- Search, sort (date, name, size, type), grid and list views
- On phones, pull down on Home, Files or Media to check Telegram for changes. Android phones give a
  light tap when you pick, move or delete something (it follows the phone's touch feedback setting)
- **One search for everything:** files, folders and #tags, plus settings ("dark mode", "PIN"),
  things to do ("empty trash", "storage insights", "new folder") and your Telegram chats. Settings
  open on their section; arrow keys and Enter pick a result. Small typos are forgiven.
- Favorites, Recent, Trash (restore or delete forever)
- Multi-select (long-press): move, copy, cut/paste clipboard, download, delete, zip
- On a computer: drag files onto a folder to move them, drag a box to select, paste a copied picture or
  file to upload it, and press **?** for the keyboard shortcuts
- **Rename many files at once:** name + number ("Trip 01.jpg", "Trip 02.jpg"…), replace text, or
  add text; extensions are kept and name clashes are caught first
- **Backup & restore settings** (Settings → Backups → Backup & restore): theme, layout, upload and playback
  settings go into your own Telegram (a small hidden message; the newest 10 are kept) or into a
  file, and come back on a new device or after reinstalling. Your files, tags and vault already
  live in Telegram; where files are stored and your login are never part of a backup.
- Duplicate finder (with *Select extra copies*: one of each set stays, the one you starred, tagged
  or wrote a note on, else the oldest), file info, PDF reader, text viewer

**ZIP & RAR**
- Browse archives without downloading them (ZIP), preview files inside
- Extract everything (or selected files) into your cloud, keeping folders
- Password-protected archives
- Create ZIP archives from cloud files, with optional AES-256 password

**Protection**
- PIN, plus fingerprint / face unlock (uses your phone's screen lock)
- Protected Storage Mode: PIN needed to delete, rename, empty trash or log out
- Lock the app on open, delete confirmation, trash for recovery
- Library backup export (JSON)

**Offline files**
- **Keep offline** any file (or many at once): it's saved on the device and opens, plays and
  downloads without internet. Find them under Files → ⋮ → Offline files
- The app starts without internet too: you see your library and can open files kept offline
  (changes wait until you're back online)

**Private vault** (Files → ⋮ → Private vault, or Settings)
- Files are **encrypted on your device before they're uploaded** (AES-256). In Telegram they're
  unreadable: random names, no previews, no folders, tags or notes
- They still stream, seek, open and download normally once the vault is unlocked, on any device
- Password + a **recovery key** shown once at setup. Change the password any time
- Locks itself a minute after you leave the app

**Send to a Telegram chat**
- Send files to any chat, group or your own channel straight from Telegram's cloud (no
  re-upload). They arrive as your own message, without Nimbus's caption

**Downloader bot**
- Your Telegram downloader bot can post its downloads into Nimbus: Settings → Sharing → Downloader bot
  makes the bot an admin of your channel and shows the two lines to put in the bot's `.env`.
  Downloads appear under **Downloads**; files the bot had to split show as one file again

**Home screen (folders first)**
- Slim storage line with where your files live
- Suggested files: what you were watching, what you opened, what's new
- Colour-coded folder cards (the colour follows what's mostly inside), with grid/list view
- Quick Save inbox with a "new files" count, recent files, and a **New** button

**Design**
- Material design, dark and light mode, 5 accent colours, Android system font
- The logo is light in the light theme and dark in the dark one. On Android 13 and newer, *Themed icons*
  gives it your phone's colours

## Easiest: install the APK (Android)

`Nimbus.apk` has the whole app inside, so there's nothing to host.

1. Copy `Nimbus.apk` to your phone (or download it there) and tap it.
2. If Android asks, allow **Install unknown apps** for your file manager or browser.
   Play Protect may warn that it's an unknown app: tap **More details → Install anyway**.
   (It's unknown because it's your own build, not from the Play Store.)
3. Open **Nimbus** and sign in with your phone number, the code Telegram sends you, and your
   two-step verification password if you have one. The release builds have a Telegram API key
   built in; with your own build, you enter an API ID and hash once (see the web app section).

Needs Android 7.0 or newer. Downloads are saved to **Downloads/Nimbus**. To Quick Save
from another app, use **Share → Nimbus**.

Good to know about the APK:
- **Uploads, downloads and backups go on in the background**, with a notification showing how far
  along they are. Swiping Nimbus away from the recent apps stops them.
- On **Android 7–9**, downloads go to the app's own folder
  (`Android/data/app.nimbus.cloud/files/Download`), are removed if you uninstall the app, and
  can't be shared from the app.
- "Upload a folder" isn't available (Android's file picker can't choose folders); pick the files.
- No lock-screen music controls; music keeps playing while the app is in the background.
- The **System** theme follows the phone on Android 10+; older phones stay dark.

**Updating later:** build a new APK with `android/build-apk.sh` (see "For developers").
Android only installs it over the old one if it's signed with the same key,
`android/nimbus-release.jks` plus the password in `android/keystore.properties`.
Back up both somewhere private and never upload them publicly.

## Windows, Mac and Linux

Download the installer from the [latest release](https://github.com/sadirhossain0/nimbus/releases/latest):

- **Windows:** `Nimbus-Setup-<version>.exe`. Windows SmartScreen may say "Windows protected your PC"
  because the app isn't signed with a paid certificate: click **More info → Run anyway**.
- **Mac:** `Nimbus-<version>-mac-arm64.dmg` for Apple Silicon (M1/M2/M3/M4) or `…-mac-x64.dmg` for
  Intel Macs. Drag Nimbus to Applications. The first time, **right-click Nimbus → Open → Open**
  (it isn't notarized by Apple), or allow it under System Settings → Privacy & Security.
- **Linux (64-bit Intel/AMD):** `Nimbus-<version>-linux-amd64.deb` for Ubuntu, Debian, Mint and
  others that install `.deb` files (`sudo apt install ./Nimbus-<version>-linux-amd64.deb`), or
  `Nimbus-<version>-linux-x86_64.AppImage` for any distribution: make it executable
  (`chmod +x`) and run it. On Ubuntu 24.04 and later the AppImage may close at once because Ubuntu
  limits the sandbox it uses; use the `.deb` there (or start the AppImage with `--no-sandbox`).

The desktop app is the same Nimbus in its own window: same login, library, streaming and features,
with a sidebar and top bar made for big screens.

### Home screen

Pick what you see first in **Settings → Appearance → Home screen**. It works the same on phones and
computers, and each device keeps its own choice.

| Drive (default) | Dashboard |
|---|---|
| ![](screenshots/home-drive.webp) | ![](screenshots/home-dashboard.webp) |
| **Browse by type** | **Search first** |
| ![](screenshots/home-types.webp) | ![](screenshots/home-search.webp) |

- **Drive:** suggested folders and a list of files you're likely to open next, with why each one
  is there (what you were watching, what you opened, what's new), its size and its folder.
- **Dashboard:** a greeting with how things stand, quick actions (upload, new folder, vault,
  chats, shared spaces), storage by kind, your latest photos and backups, what's uploading, and
  recent files.
- **Browse by type:** clean-up, offline and vault shortcuts, then Documents, Images, Videos,
  Audio, PDFs, Archives, Apps and Sheets with how many of each you have.
- **Search first:** a big search box (Ctrl/⌘+K), suggestions that only appear when they find
  something, where you left off and your folders.

The older Studio and Lightbox layouts are gone; if you used one, Nimbus opens on Drive. Photos,
People and Places are in the sidebar under Library, and your folders are listed below them.

Click to select, double-click to open, Ctrl/⌘- or Shift-click to select several, right-click for all
actions, Delete to move to trash, Ctrl/⌘+A to select all, Ctrl/⌘+K to search everything, Alt+←/→ or the mouse's
side buttons to go back and forward, and drop files anywhere in the window to upload them. The web
app looks the same on a computer; phones and narrow windows get the phone layout with tabs at the bottom.

Fingerprint unlock is phone-only; use the PIN on desktop.

## Or use it as a web app (any phone or computer)

### 1. Get your Telegram API key
1. Go to <https://my.telegram.org> and log in with your phone number.
2. Open **API development tools** and create an app (any name and short name).
3. Keep the **App api_id** and **App api_hash** handy. You'll type them into the app once.

### 2. Put the app online (free hosting)
The app is a static website: it has no server. Pick one option.

**Option A, GitHub Pages (recommended):**
1. Create a new GitHub repository and upload this folder to it (without `node_modules`).
2. In the repository: **Settings → Pages → Source → GitHub Actions**.
3. Push to the `main` branch. The included workflow (`.github/workflows/deploy.yml`) builds
   and publishes the app. Check the **Actions** tab if the site doesn't appear.
4. Your app is at `https://<your-username>.github.io/<repo-name>/`.

**Option B, Netlify Drop (no building needed):**
1. Unzip `nimbus-web-build.zip` (the ready-built app).
2. Drag the folder onto <https://app.netlify.com/drop>. Netlify may ask you to sign up
   (free) so the site stays online.
3. You get an `https://….netlify.app` link.

Cloudflare Pages and Vercel also work: build command `npm run build`, output folder `dist`.

> The app must be served over **https** (all the options above are). Install, streaming
> and fingerprint unlock don't work over plain http.

### 3. Install it on your phone
1. Open your app's link in **Chrome on Android**.
2. Tap ⋮ → **Install app** (or **Add to Home screen**).
3. Open it from the home screen, enter your API ID and API hash, then your phone number,
   the code Telegram sends you, and your two-step verification password if you have one.

The first login creates a private channel called **Nimbus Cloud** in your Telegram.

## Updates

Every Nimbus checks [GitHub Releases](https://github.com/sadirhossain0/nimbus/releases) when it
starts (at most every 12 hours; turn it off in Settings → Updates & about), and Settings has a
**Check for updates** button. Before you update, it shows what's new in every version since
yours (update now, later, or skip that version); after updating, *What's new* shows once, and
Settings → Updates & about → *What's new in …* shows it again any time. The notes come from `RELEASE_NOTES.md`.

- **Android:** tap **Update**: the new APK downloads and Android's installer opens. The first time,
  Android asks you to allow Nimbus to install apps. You always confirm the install yourself.
- **Windows, Mac and the Linux AppImage:** the new version downloads in the background and is checked. Restart
  when Nimbus says it's ready, or it's there the next time you open it. A Mac app that can't be replaced where
  it is (it was opened from the disk image, or an administrator installed it) opens the download in your
  browser: drag the new one over the old one.
- **Linux .deb:** **Update** opens the download in your browser; install it.
- **Web app:** reloads into the newest version.

## Good to know

- **Your login lives on your phone.** The app talks to Telegram directly. There is no
  server in between and nobody else receives your data. But anyone who can open this
  browser profile can use your Telegram session, so only install it on your own device.
  You can end the session any time in Telegram → Settings → Devices.
- **The PIN protects the app, not Telegram.** Files are still visible in the
  "Nimbus Cloud" channel inside the Telegram app.
- **Don't edit the captions** of files in the channel by hand. The last line holds the app's
  metadata (folder, parts, checksum). Files you forward into the channel yourself also show
  up in the app (in Home).
- **Video formats:** MP4 and WebM stream everywhere. The Android and desktop apps also play MKV,
  AVI and HEVC with their built-in video engine; in a browser, those may only offer a download.
- **RAR** files up to 1 GB can be opened on the phone. 7z and tar aren't supported.
- **Resume** works for about 20 hours after an upload was interrupted. Telegram discards
  unfinished uploads after that.
- **Downloads and streaming** run through the app, so keep it open until a download finishes.
- **Private vault:** if you forget the vault password *and* lose the recovery key, nobody can open
  those files, not even you. Vault files can't be sent to chats, zipped or moved out of the vault,
  and their notes are shorter (150 characters) because encrypted details take more room.
- **Offline copies** use the device's storage (Files → ⋮ → Offline files lists them). Logging out
  removes all offline copies from the device.
- Use your own account normally. Very heavy automated use can get rate-limited by Telegram.
  Only store files you have the right to store.

## Try it without Telegram
On the login screen, tap **Try the demo**. Everything works, but files stay in that browser.
