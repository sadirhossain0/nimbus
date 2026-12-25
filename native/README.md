# Native apps

Nimbus and Nimbus TV written for each system in its own language. **Work in progress: nothing here is
in a release yet.** The apps people use are still the ones in `src/`, `desktop/` and `android/`.

| Part | Language | State |
| --- | --- | --- |
| `core/` | Rust | file format, vault, sign-in, storing and reading files in Telegram, and everything else that isn't a screen |
| `android/` | Kotlin (Compose) | the parts ticked below |
| `mac/` | Swift (SwiftUI) | the same |
| `windows/` | C# (WPF) | the same |
| `linux/` | Rust (GTK 4) | the same |

LG TVs and the website only run web apps, so the TypeScript app stays and both must read the same files.

## The engine (`core/`)
Everything that isn't a screen belongs here, so it is written and tested once. Apps call it with JSON
text through two C functions (`core/include/nimbus_core.h`; Kotlin goes through `jni_bridge.rs`).
`smoke/` calls it from Kotlin, Swift and C# on the systems they're for.

```bash
cd native/core
cargo test --features demo   # demo: a made-up account that works without Telegram
```

The expected answers in `core/tests/vectors` come from the TypeScript app. When its format changes,
`npm test` fails until they're made again and the engine follows:

```bash
UPDATE_VECTORS=1 npm test
```

## The apps
Each is only screens: calls wait for their answer, so apps make them on another thread and ask for
`progress` meanwhile. They're called "Nimbus Preview", install beside the real Nimbus and keep their own
sign-in, but **they work on your real files in Telegram**.

`.github/workflows/native-apps.yml` builds all four, runs them on a made-up account (`--features demo`)
with a picture of each screen, and leaves test versions to install under the run's Artifacts.

## Everything the current app does
The new apps have to do all of it, on every system it's on now, before they replace anything.
Ticked: in all four.

**Everyday**
- [x] Sign in with a phone number, code and two-step password; stay signed in; sign out
- [x] Home, Recent, Favorites, All files, Photos, Videos, Music, Documents, folders in their colours
- [x] Small pictures, tiles or a list, sorting, search by name and tag, light and dark
- [x] The list from last time at once, also without internet
- [x] Upload several files, open, save a copy, progress and cancel
- [x] New folder, rename, move, copy, trash with undo, restore, empty the trash
- [x] Favorites, tags and notes; choosing many files at once; renaming many
- [x] Upload folders and pasted pictures, files over Telegram's limit in parts, picking up after an interruption
- [x] Small pictures for files these apps upload; filters; what's in a file (details); earlier versions
- [x] Sign in with a QR code; appearance and other settings; new-version check; what's new; report a problem
- [x] More settings: files kept in Saved Messages, several uploads at once, how the first page looks
- [x] New versions that install themselves: only builds made with `NIMBUS_RELEASE=1` do it, and it's tested against a stand-in for GitHub. The Windows setup, Mac disk image, .deb and AppImage are made and tried in the checks (see Installers)

**Looking and playing**
- [x] Photo viewer with rotate and edit; slideshow; memories
- [x] Places on a map
- [x] Video and music player that streams, with speed, subtitles and picking up where you stopped
- [x] Play keys and what's playing outside the window, and a small window for videos, on Windows and Linux too
- [x] Videos a system can't play by itself (converted, as the current desktop app does)
- [x] PDF, text and archive viewing; unpacking and making ZIPs, with a password too; checking that a file is intact
- [x] Scanner: photos of pages, edges found and straightened, one PDF

**Safe keeping**
- [x] Vault with recovery key; app lock
- [x] Files kept offline
- [x] Folder backup and its health; a copy of the library on another drive (Mac, Windows and Linux)
- [x] Camera backup and freeing space on the phone (Android)
- [x] Nimbus as a drive; running with the window closed (Mac, Windows and Linux); a widget (Android)
- [x] A copy on a second account; Google Photos import; settings backup

**Finding**
- [x] Search by what's in a photo; people; text in photos and PDFs. Not there yet: Bangla in photos (the current apps read it; here Bangla is only found in PDFs that carry their text)

**With others**
- [x] Telegram chats: opening, saving and copying what's in them into Nimbus, whole groups too (by topic), and sending files to a chat
- [x] Upload links through your own bot, album links (private or public), downloader bot
- [x] Shared spaces
- [x] Storage: what takes the room and how to free it, missing parts, files stored twice, and whether everything is backed up
- [x] Activity: how long is left, and a notice when something long is finished

Linux needs GStreamer with its "good" plugins and libav for playing, and libshumate for the map. On Android, Mac and Windows it's what the system or the app itself brings.

## Before a native app may replace a current one
- Sign-in, vault, settings, saved library, watch progress and downloads carry over on update.
- Same Android package name and signing key, and the file names the update check looks for.
- The Telegram API ID and hash come from repository secrets, as now.
- Android TV and the TV app work fully with a remote.
- Everything in the list above.

## Taking over from the current app

The current app writes a note beside its sign-in, in the system's protected store (`src/core/carryOver.ts`): the library it uses, the settings, the PIN's fingerprint, recent files, how far films were watched, camera backup and the drive's address. On the first start without a sign-in of its own, a native app asks the engine whether to look (`carryOver`), reads that store with the system's own key, and starts with the answer. Folder backups, the copy of the library and the tray choice are in files, which the engine reads itself (`core/src/client/carry.rs`).

- It happens once. The settings aren't taken a second time, and after signing in or out the earlier app isn't looked for again.
- Only in builds with `NIMBUS_RELEASE`, which take the current app's place. A test build runs beside it: two apps with one sign-in would sign each other out.
- The earlier app's data is read and left as it is. While that app is open nothing is taken.
- What can't be opened is left out. Without a key store (some Linux computers) the person signs in again.
- On a Mac, macOS asks once whether Nimbus may use "Nimbus Safe Storage".
- A copy on a second account, copies of chats, the photo search's findings and downloaded files are set up again.

Before the switch:

- The version that writes the note has to be out for a while first. Without a note, someone who keeps files in Saved Messages would start in a new, empty channel.
- On a Mac the update is a disk image, as now: the person drags the new Nimbus over the old one. That isn't tried yet. (An AppImage replaces itself with the native one: `linux/try-replace.mjs` has the current app do it with its own updater. Up to 1.12.0 "Restart" then only closes it, because what Electron starts again may not gain the rights an AppImage needs; the person opens it once more. The version after that starts it.)
- On Windows the new app is always for one person. If the current one was installed for everyone, the installer asks for an administrator and removes it. Another person on that computer then installs their own; what they kept is still there.
- On Linux a pinned icon has to be pinned again: the menu entry has another name.
- An Android release needs engines for all four kinds of device (arm64-v8a, armeabi-v7a, x86 and x86_64): the current app runs on those. The in-place build has them.
- The first release with the native apps needs the line `<!-- needs: glibc 2.39, macos 13 -->` in its text. The current app reads it (`src/core/updates.ts`) and doesn't offer that version to an older Linux or Mac, where it couldn't start. The app that reads the line also has to be out for a while first.
- An AppImage of the current app that's left on the disk can still be opened beside the new one, with the same sign-in.

Builds made with `NIMBUS_RELEASE=1` have the current app's name and place. On Windows the installer finds the current app, also in a folder someone chose, has its own uninstaller remove it as an update does, and puts the new one there (`windows/try-in-place.ps1`). The new one keeps the name the taskbar knows the current one by (`windows/Pin.cs`), so a pinned icon goes on working. "Start when I log in" is taken over on the first start on Windows and Linux, where the current app has an entry of its own. The package for Ubuntu has the current one's name, `nimbus-desktop` or `nimbus-tv-desktop`, so it replaces it (`linux/try-in-place.sh`). The Mac app gets the current one's name and identifier (`VERSION=1.13.0 mac/build.sh`). Their own folders are never the ones the current app uses. The checks try Windows and Ubuntu over the newest release.

What the current app downloaded on a computer goes two weeks after the new one took over, or after it was last opened. Its sign-in and lists stay, so going back to it works. An app put in its place on Android can't go back, so there they go on the next start.

On Android, `-PinPlace=1.13.0` builds that version of the current app: the same package name, signing key, name on the home screen and placed widgets, and Android 7 as the oldest. The engine in it needs `NIMBUS_RELEASE=1`. `android/in-place.mjs` installs it over the current app on an emulator in the checks. Once the sign-in works, the next start clears what the earlier app left. Never put such a build in a release before the switch: the current app installs any APK it finds in the newest one.

`smoke/earlier` keeps a made-up sign-in with the Electron the current app uses, and the checks open it with each app's own code. On Linux that's done twice: with GNOME's keyring, and with KWallet of Plasma 5, which the current app asks in a way of its own on KDE. Plasma 6 has the same calls under another name, and isn't tried.

## New versions

`core/src/update.rs` finds the newest release on GitHub, fetches the file for this kind of app, and keeps it only if it matches the SHA-256 GitHub lists. The apps only say "go". As in the current app, the Windows installer and the Linux AppImage do this on their own and are used from the next start, and Android asks first. On a Mac and with the .deb, Nimbus opens the download page.

Test builds never do it: the newest release is the current app, and it would be installed beside them.

## Installers

Each makes one for both apps, from a name and a folder or program:

- `windows/setup.sh` runs [NSIS](https://nsis.sourceforge.io) on `setup.nsi`: for one person, without an administrator. The app updates itself with it (`--updated /S --force-run`). Uninstalling removes only the files it put there, and keeps the sign-in.
- `mac/dmg.sh` makes a disk image with the app and a link to Applications.
- `linux/deb.sh` makes a package for Debian and Ubuntu, which looks up what it needs from the program itself.
- `linux/appimage.sh` makes one file with GTK, GStreamer and the rest in it, for any desktop with a C library as new as Ubuntu 24.04's. Its FFmpeg is built by `linux/libav.sh` without the GPL parts, because of the RAR reader (see below).

`windows/try-setup.ps1`, `linux/try-deb.sh` and `linux/try-appimage.sh` install, start, update and remove them in the checks. These are test builds with "Preview" in their name: they never replace the current apps, and they don't belong in a release yet, because the current app's update check takes any `.exe` with "setup" in its name.

## What's playing, outside the window

Linux systems ask for it over MPRIS (`linux/src/files/outside.rs`), Windows has its media controls (`windows/Outside.cs`), and Android and Mac do it with their own players. Files in the vault show up there as "Private file", without a picture.

A small video window stays over the others on Windows. On Linux only the person can ask for that (Super and right click, "Always on Top"): GNOME doesn't let an app do it.

## Videos a system can't play

Linux (GStreamer) and Android play nearly everything themselves. Macs open only MP4 and MOV, and Windows has no Dolby or DTS sound and lacks some codecs. There, the engine converts a film while it plays (`core/src/client/convert.rs`), with an [ffmpeg](https://ffmpeg.org) that comes beside the app as a program of its own (GPL, its notice next to it; `desktop/fetch-engine.cjs` gets and checks it).

The player gets a list of pieces a few seconds long (HLS), so it knows the length and can jump anywhere before any of it is converted. If only the box or the sound is the trouble, the picture is taken over as it is, which costs next to nothing. Everything stays in memory. On Windows these play in `windows/Reel.cs` with the system's newer player: WPF's own can't open such a list.

Try it: `NIMBUS_FFMPEG=/usr/bin/ffmpeg cargo test --features demo --test convert -- --ignored`. `odd.sh` makes films for the walks.

## The map

The engine finds where photos were taken and groups them for a zoom level (`core/src/client/place.rs`); each app draws them on its system's own map. That's MapKit on Mac, libshumate on Linux and [MapLibre Native](https://github.com/maplibre/maplibre-native) on Android. WPF has no map, so Windows shows `windows/map/` in WebView2, with a copy of [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) 4.7.1 (its licence is next to it).

Except on Mac, the map comes from [OpenFreeMap](https://openfreemap.org), which needs no key. "© OpenMapTiles © OpenStreetMap contributors" has to stay on it. Photos and their places are never sent anywhere. What was looked at isn't kept on Android and Windows, and goes away on sign-out on Linux.

## Reading PDFs and archives

PDFs are drawn by the system on Android (`PdfRenderer`), Mac (PDFKit) and Windows (`Windows.Data.Pdf`), and by [hayro](https://github.com/LaurenzV/hayro) on Linux. Android can't open PDFs with a password itself, so those go to another app.

RAR archives are read with the UnRAR source by Alexander Roshal, through the `unrar` crate. Its licence asks for this paragraph to be included wherever it's used:

> UnRAR source code may be used in any software to handle RAR archives without limitations free of charge, but cannot be used to develop RAR (WinRAR) compatible archiver and to re-create RAR compression algorithm, which is proprietary. Distribution of modified UnRAR source code in separate form or as a part of other software is permitted, provided that full text of this paragraph, starting from "UnRAR source code" words, is included in license, or in documentation if license is not available, and in source code comments of resulting package.

That doesn't fit together with the GPL, so don't add GPL libraries (like Poppler) to these apps.
