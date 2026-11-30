# Nimbus — your Telegram as a personal cloud drive

Nimbus turns your own Telegram account into cloud storage. Upload, organise, stream and
download your files from one app. Your files are stored in a **private channel** on your
Telegram account (or in Saved Messages), so Telegram's free, unlimited cloud does the storing.

It's an installable web app (PWA): open it in Chrome on Android, tap **Install**, and it
behaves like a normal app with its own icon. It also works on a computer.

| Home | Files | Media | Video player | Settings |
|---|---|---|---|---|
| ![](docs/2-home.png) | ![](docs/3-files.png) | ![](docs/4-media.png) | ![](docs/5-video.png) | ![](docs/6-settings.png) |

## Features

**Uploading**
- Any file type: photos, videos, audio, documents, archives…
- Many files at once, or a whole folder (folder structure kept)
- Transfer manager with progress, speed, time left, pause / resume / cancel
- **Resume interrupted uploads**: if the app closes mid-upload, pick the same file again
  and it continues; parts already in Telegram are skipped
- **Quick Save** to Saved Messages, also from Android's **Share** menu
- Thumbnails made on your phone for photos and videos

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
  **continue watching**, next video
- Audio player: background playback with lock-screen controls, queue, play all, shuffle,
  repeat, speed
- Photo viewer: full screen, original quality, pinch to zoom, double-tap zoom, swipe,
  download, share

**File manager**
- All / Photos / Videos / Audio / Documents / Archives / Other
- Search, sort (date, name, size, type), grid and list views
- Favorites, Recent, Trash (restore or delete forever)
- Multi-select (long-press): move, copy, cut/paste clipboard, download, delete, zip
- Duplicate finder, file info, PDF reader, text viewer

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
- Your Telegram downloader bot can post its downloads into Nimbus: Settings → Downloader bot
  makes the bot an admin of your channel and shows the two lines to put in the bot's `.env`.
  Downloads appear under **Downloads**; files the bot had to split show as one file again

**Home screen (folders first)**
- Slim storage line with where your files live
- Suggested files: what you were watching, what you opened, what's new
- Colour-coded folder cards (the colour follows what's mostly inside), with grid/list view
- Quick Save inbox with a "new files" count, recent files, and a **New** button

**Design**
- Material design, dark and light mode, 5 accent colours, Android system font

---

## Easiest: install the APK (Android)

`Nimbus.apk` has the whole app inside, so there's nothing to host.

1. Copy `Nimbus.apk` to your phone (or download it there) and tap it.
2. If Android asks, allow **Install unknown apps** for your file manager or browser.
   Play Protect may warn that it's an unknown app: tap **More details → Install anyway**.
   (It's unknown because it's your own build, not from the Play Store.)
3. Open **Nimbus**, enter your API ID and API hash (step 1 below), then your phone number,
   the code Telegram sends you, and your two-step verification password if you have one.

Needs Android 7.0 or newer. Downloads are saved to **Downloads/Nimbus**. To Quick Save
from another app, use **Share → Nimbus**.

Good to know about the APK:
- **Keep the app open during big uploads/downloads.** The screen stays on while files are
  moving; if you switch away for long, Android may pause the app.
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

---

## Windows and Mac

Download the installer from the [latest release](https://github.com/sadirhossain0/nimbus/releases/latest):

- **Windows:** `Nimbus-Setup-<version>.exe`. Windows SmartScreen may say "Windows protected your PC"
  because the app isn't signed with a paid certificate: click **More info → Run anyway**.
- **Mac:** `Nimbus-<version>-mac-arm64.dmg` for Apple Silicon (M1/M2/M3/M4) or `…-mac-x64.dmg` for
  Intel Macs. Drag Nimbus to Applications. The first time, **right-click Nimbus → Open → Open**
  (it isn't notarized by Apple), or allow it under System Settings → Privacy & Security.

The desktop app is the same Nimbus in its own window: same login, library, streaming and features.
Fingerprint unlock is phone-only; use the PIN on desktop.

---

## Nimbus TV: your movies and shows

**Nimbus TV** is a separate app for watching: a streaming-style library of your movies, TV series
and anime, stored in its own private Telegram channel (“Nimbus TV”). It works on Android phones,
**Android TV**, Windows, Mac and in the browser.

| Home | Seek preview | Audio & subtitles |
|---|---|---|
| ![](docs/tv-home.png) | ![](docs/tv-preview.png) | ![](docs/tv-tracks.png) |

- **Library:** Movies, TV Series and Anime. Episodes are grouped into seasons from names like
  `Show.S01E02`, `1x02` or `[Group] Anime - 05`, and from “Season 2” folders.
- **Posters and seek previews** are made from frames of the video when you add it, and in the
  background for videos that arrive another way (the downloader bot, Nimbus, another device).
- **Continue watching:** resumes where you stopped, on any of your devices, and offers the next episode.
- **Player:** ±10 s, preview pictures while seeking, next-episode countdown, subtitles (separate
  `.srt`/`.vtt` files, and text subtitles inside MKV files), audio-track choice.
- **Remote control:** everything works with a TV remote's arrows, OK and Back.

**Signing in** (no typing on a TV remote):
- **Continue as …** uses the Nimbus login on the same device or website to approve a separate login
  for Nimbus TV.
- **QR code:** scan it with Telegram on your phone (Settings → Devices → Link Desktop Device).
  The QR code needs your Telegram API ID and hash: they come from Nimbus when it's on the device,
  from the installer (see below), or you type them once.
- Phone number, like Nimbus.

**Adding videos:** Add → pick Movies / TV Series / Anime → choose the files (subtitle files with the
same name come along). Videos posted by the downloader bot appear under **Unsorted**; open one and
move it to a category. In Settings → Downloader bot, Nimbus TV shows the channel ID for the bot's
`LEECH_CHAT_ID` (with `NIMBUS_FOLDER=Movies`, `TV Series` or `Anime`).

**What plays where:**

| | MP4 / WebM (H.264, VP9) | MKV (H.264) | HEVC / x265 | Switch audio track |
|---|---|---|---|---|
| Windows / Mac app | ✓ | ✓ | depends on the computer | ✓ |
| Android / Android TV | ✓ | ✓ | if the device decodes HEVC | ✓ (new, being tested) |
| Browser | ✓ | ✓ (Chrome) | rarely | no |

On Android and Android TV, Nimbus TV plays videos with the device's own player (ExoPlayer), which
handles HEVC and MKV files the device can decode and switches audio tracks. Audio tracks the device
can't decode (often AC3, E-AC3 or DTS in movie files) are marked in the menu. If videos misbehave on a
device, Settings → Video player switches back to the web player.

**Install:** from the [latest release](https://github.com/sadirhossain0/nimbus/releases/latest):
`Nimbus-TV-<version>.apk` (Android and Android TV), `Nimbus-TV-Setup-<version>.exe` (Windows),
`Nimbus-TV-<version>-mac-arm64.dmg` / `…-mac-x64.dmg` (Mac). On the web it's at `<your site>/tv/`.
On Android TV, install the APK with a file manager or “Send files to TV”, then find Nimbus TV in the
apps row.

**Optional:** add repository secrets `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` and the Nimbus TV
installers come with them built in, so a TV goes straight to the QR code. Anyone with the installer
can read them out, so only do this if that's fine for you.

---

## Updates

Every Nimbus checks [GitHub Releases](https://github.com/sadirhossain0/nimbus/releases) when it
starts (at most every 12 hours; turn it off in Settings → App updates), and Settings has a
**Check for updates** button.

- **Android:** tap **Update**: the new APK downloads and Android's installer opens. The first time,
  Android asks you to allow Nimbus to install apps. You always confirm the install yourself.
- **Windows / Mac:** **Update** downloads the new installer; run it.
- **Web app:** reloads into the newest version.

**Publishing a new version** (for whoever maintains the repo):
1. Raise `"version"` in `package.json` (e.g. `1.3.0`), write what's new in `RELEASE_NOTES.md`
   (the app shows it in the update prompt) and commit.
2. Push the commit (or merge it into `main`).
3. The **Release** workflow notices the new version, builds Windows and Mac installers and, if the Android signing secrets
   are set, the APK, then publishes them as release `v1.3.0`. All installed apps then see it.

For the APK, add two repository secrets once (Settings → Secrets and variables → Actions):
`ANDROID_KEYSTORE_BASE64` (output of `base64 -w0 android/nimbus-release.jks`) and
`ANDROID_KEYSTORE_PASSWORD` (the `storePassword` in `android/keystore.properties`). They must be
from the same key as your installed APK, or Android refuses the update.

---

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


---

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
- **Video formats:** MP4 and WebM stream everywhere. MKV, AVI and HEVC files often can't
  play in a browser; the player offers a download instead.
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

## For developers
```bash
npm install
npm run dev      # local dev server
npm run build    # production build in dist/
npm run dev:tv   # Nimbus TV dev server
npx vite build --config vite.tv.config.ts   # Nimbus TV build in dist-tv/
android/build-apk.sh tv                     # Nimbus TV APK
```
To rename the app, edit `src/config.ts`, `public/manifest.webmanifest` and the `<title>` in `index.html`
(and `android:label` in `android/AndroidManifest.xml` for the APK).

**Building the APK** needs a JDK (17+) and the Android SDK with `platforms;android-34` and
`build-tools;35.0.0` (install them with Android Studio's SDK Manager or `sdkmanager`). Then:
```bash
ANDROID_HOME=/path/to/Android/Sdk android/build-apk.sh
```
It builds the web app, packs it into `android/nimbus.apk` with the small native shell in
`android/src/` (file picker, Downloads, Share menu, fingerprint, full-screen video) and
signs it. The first run creates the signing key; the version comes from `package.json`.

```
src/
  core/            storage engine (no UI)
    telegramBackend.ts   Telegram: chunked upload with resume, range downloads, captions
    demoBackend.ts       demo storage in the browser
    transfers.ts         upload queue, splitting, SHA-256, resume, history
    reader.ts            byte-range reads across split parts, with a cache
    stream.ts            service-worker bridge for streaming and downloads
    library.ts           sync, folders, move/copy/rename/trash
    archive.ts           ZIP/RAR reading and ZIP creation
    security.ts          PIN and fingerprint lock
  ui/              screens, viewers, players
public/sw.js       service worker: streaming, downloads, offline shell, share target
```
